import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Suspense, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Route, Router, Switch, useLocation } from 'wouter'
import { Toasts } from '@/ui/toasts'
import { MotionConfig } from 'motion/react'
import { create } from 'zustand'
import { Splash } from '@/ui/splash'
import { startGateway } from '@/hermes/gateway'
import { findKept, wireChats } from '@/state/chats'
import { wireSessionLists } from '@/state/sync'
import { keepLists } from '@/state/kept'
import { markPlace } from '@/lib/restore'
import { wireProjects } from '@/state/projects'
import { watchSaid } from '@/state/said'
import { wireReach } from '@/state/reach'
import { bringBack } from '@/state/carry'
import { wireChatConnects } from '@/state/hosted-apps-chat'
import { markWelcomed, useReadiness, useWelcomed } from '@/state/readiness'
import { firstOpen, settle } from '@/features/onboarding/first-open'
import { markArrived } from '@/features/onboarding/arrival'
import { mainAgent, useAgents, useAgentsAsTheyAre, useFreshAgents } from '@/state/agents'
import { useCallShortcut } from '@/features/talk/native-call'
import { usePicturesSync } from '@/state/pictures'
import { useUmbrelContextSync } from '@/state/umbrel-context'
import { useDesktopToolsSync } from '@/state/toolsets'
import { useScreenSync } from '@/state/screen'
import { useQuestionWaitSync } from '@/state/questions'
import { ScreenSheets, ScreenViewer } from '@/features/screen'
import { wireNotices } from '@/features/chat/notices'
import { LowSpaceHost } from '@/features/chat/low-space'
import { useUmbrelMcpSync } from '@/state/umbrel-mcp'
import { useSharedServicesSync } from '@/state/shared-services'
import { ensureTimezone } from '@/state/timezone'
import { useGroupSummaries } from '@/state/groups'
import { useChats } from '@/state/chats'
import { shareSeen, useUnreadCount } from '@/state/status'
import { useMaybeNew, useNewestKept } from '@/state/whats-new'
import { markChatSeen, setViewingChat } from '@/state/seen'
import { SIDEBAR_WIDTH, useIsWide } from '@/lib/use-media'
import { handoff, setMainAgent, useTransitionLocation, useUpFrom } from '@/lib/transitions'
import { SwipeBack } from '@/lib/swipe-back'
import { lazyComponent, preloadWhenIdle } from '@/lib/lazy'
import { Markdown } from '@/features/chat/lazy-markdown'
import { Sidebar } from '@/features/home/sidebar'
import { HomeScreen } from '@/screens/home'
import { ChatScreen } from '@/screens/chat'
import { ConnectionBanner } from '@/screens/connection-banner'
import { HermesGate } from '@/features/connection/gate'
import { atAddress, useSeveral, useServersSync } from '@/state/connection'
import { ShortcutsSheet, useShortcuts } from '@/features/commands/shortcuts'
import { retryUnlessMissing } from '@/hermes/compat'
import { setDesktopBadge } from '@/lib/desktop'
import { useHeard } from '@/features/notifications/heard'
import { NotificationOffer, useNotifier } from '@/features/notifications/notify'
import { useNativeWorking } from '@/state/native-working'
import { ShareSheet } from '@/features/share/share-sheet'
import { NewProjectHost } from '@/features/projects/edit-sheet'
import { WhatsNewHost } from '@/features/whats-new/whats-new'
import { GetAppHost } from '@/features/get-app/get-app-sheet'

// Screens most visits never open load on the side, so the first open is quick.
const GroupScreen = lazyComponent(() => import('@/screens/group').then((m) => m.GroupScreen))
const SettingsScreen = lazyComponent(() => import('@/screens/settings').then((m) => m.SettingsScreen))
const OnboardingScreen = lazyComponent(() => import('@/screens/onboarding').then((m) => m.OnboardingScreen))
const AgentScreen = lazyComponent(() => import('@/screens/agent').then((m) => m.AgentScreen))
const ChatsScreen = lazyComponent(() => import('@/screens/chats').then((m) => m.ChatsScreen))
const AgentsScreen = lazyComponent(() => import('@/screens/agents').then((m) => m.AgentsScreen))
const ProjectScreen = lazyComponent(() => import('@/screens/project').then((m) => m.ProjectScreen))
const MadeScreen = lazyComponent(() => import('@/screens/made').then((m) => m.MadeScreen))

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: retryUnlessMissing, refetchOnWindowFocus: true } },
})
// Hear changes in other tabs even while the device's own copies are opening.
wireSessionLists(queryClient)
// The lists this device last saw are there from the start, behind whatever Hermes says now.
const lists = keepLists(queryClient)
// And what's seen to be said in a chat is seen from the start, whichever screen the app opens on (state/said.ts).
watchSaid(queryClient)
wireProjects(queryClient)

/** Only the device's own reads. A blocked database must never hold up opening Murmur. */
export async function firstScreen() {
  const path = location.pathname
  const chat = /^\/chat\/([^/]+)\/([^/]+)$/.exec(path)
  const reading = chat && chat[2] !== 'new' && findKept(decodeURIComponent(chat[2]), decodeURIComponent(chat[1]), true)
  if (chat || path.startsWith('/group/')) void Markdown.preload().catch(() => {})
  if (path.startsWith('/agent/')) void AgentScreen.preload().catch(() => {})
  if (path.startsWith('/project/')) void ProjectScreen.preload().catch(() => {})
  await Promise.race([Promise.all([lists, reading]), new Promise((done) => setTimeout(done, 180))])
}

export function App() {
  useEffect(() => {
    wireReach()
    wireChats()
    wireNotices()
    wireChatConnects(queryClient)
    // Split out of the main bundle and fetched once the first screen is up, so
    // they don't compete with it: markdown first (chats are what people open),
    // then the other screens. Markdown comes at once only when the app opens
    // straight into a chat, where the first messages need it.
    preloadWhenIdle(Markdown, AgentScreen, ProjectScreen, ChatsScreen, AgentsScreen, MadeScreen, GroupScreen, SettingsScreen, OnboardingScreen)
  }, [])

  return (
    <QueryClientProvider client={queryClient}>
      {/* With Reduce Motion on, every motion component keeps its fades and drops its movement. */}
      <MotionConfig reducedMotion="user">
        {/* Every move between screens goes through a view transition. */}
        <Router hook={useTransitionLocation}>
          {/* Standalone installs pick their Hermes first; on Umbrel it's preset. */}
          <HermesGate>
            <Dial />
            <Gate>
              <Background />
              <ShortcutsSheet />
              <ShareSheet />
              {/* Murmur's own app, offered (features/get-app), and what's new after an update, once Home is quiet. */}
              <GetAppHost />
              <WhatsNewHost />
              {/* Hermes running out of room, and what to do about it (features/chat/low-space.tsx). */}
              <LowSpaceHost />
              <NewProjectHost />
              <Shell>
                <Suspense fallback={<Splash />}>
                  <Switch>
                    {/* (A blank chat's third part is the project it'll be in.) */}
                    <Route<{ agent: string; chat?: string; project?: string }> path="/chat/:agent/:chat?/:project?">
                      {(p) => (
                        <Pushed>
                          <ChatScreen agentId={p.agent} chatId={p.chat} projectId={p.project} />
                        </Pushed>
                      )}
                    </Route>
                    <Route path="/project/:project">
                      {(p) => (
                        <Pushed>
                          <ProjectScreen projectId={p.project} />
                        </Pushed>
                      )}
                    </Route>
                    <Route path="/agent/:agent">
                      {(p) => (
                        <Pushed>
                          <AgentScreen agentId={p.agent} />
                        </Pushed>
                      )}
                    </Route>
                    <Route path="/chats/:agent">
                      {(p) => (
                        <Pushed>
                          <ChatsScreen agentId={p.agent} />
                        </Pushed>
                      )}
                    </Route>
                    <Route path="/made/:agent">
                      {(p) => (
                        <Pushed>
                          <MadeScreen agentId={p.agent} />
                        </Pushed>
                      )}
                    </Route>
                    <Route path="/agents">
                      <Pushed>
                        <AgentsScreen />
                      </Pushed>
                    </Route>
                    <Route path="/group/:group">
                      {(p) => (
                        <Pushed>
                          <GroupScreen groupId={p.group} />
                        </Pushed>
                      )}
                    </Route>
                    <Route path="/new">
                      <NewChat />
                    </Route>
                    <Route path="/settings/:section?">{(p) => <SettingsScreen section={p.section} />}</Route>
                    <Route path="/welcome/:step?">{(p) => <OnboardingScreen step={p.step} />}</Route>
                    <Route>
                      <HomeScreen />
                    </Route>
                  </Switch>
                </Suspense>
              </Shell>
            </Gate>
          </HermesGate>
          <Overlays />
        </Router>
      </MotionConfig>
    </QueryClientProvider>
  )
}

/**
 * The socket dials once there's a Hermes to dial: not while "Connect to
 * Hermes" is up, when it could only keep failing against a Hermes that isn't
 * set up (the umbrelOS default, on a desktop).
 */
function Dial() {
  useEffect(() => {
    startGateway(atAddress)
    void bringBack()
  }, [])
  // One more Hermes or one fewer, wherever it was added or removed: the app follows.
  useServersSync()
  return null
}

/** True until the app is first drawn (the connection form or the splash is showing). */
const useBooting = create(() => ({ booting: true }))

/** First run (or no model yet) goes to onboarding; everyone else straight in. */
function Gate({ children }: { children: ReactNode }) {
  const readiness = useReadiness()
  const [location, navigate] = useLocation()
  // Settings → Hermes stays open during setup: it's how you leave a Hermes that has no model yet.
  const onboarding = location.startsWith('/welcome') || location === '/settings/hermes'
  // Hold for the roster too, so the app arrives whole and the splash mark has somewhere to land.
  // Groups are part of it (or they'd push rows down a beat later), but never worth a long wait.
  const agents = useAgents()
  useCallShortcut(mainAgent(agents.data)?.id, navigate)
  // The welcome is for someone new to Murmur. A Hermes already in use (set up
  // on another device, or in Hermes's own apps) goes straight in here too. In
  // Murmur's own app, opened at Home, its agents gather on screen first, once
  // (src/features/onboarding/first-open.ts).
  const inUse = agents.data && (agents.data.length > 1 || agents.data.some((a) => a.lastChat))
  const first = firstOpen(readiness, !!inUse, location)
  // Once the app has drawn, it stays: on a slow connection Hermes can go from "didn't answer in time" back to "still
  // asking" when it opens at last, and that finishes behind what's on screen, never by taking it away again. (Nor do
  // the agents gather over a Home that's already up: the moment for that has gone by.)
  const [arrived, setArrived] = useState(false)
  const gather = first.gather && !arrived
  const [gathering, setGathering] = useState<'no' | 'loading' | 'yes'>('no')
  useEffect(() => {
    if (!first.welcomed) return
    if (gather) {
      // At least this many chats came along (the newest of each agent's): it's how the words know there are any.
      markArrived({ chats: agents.data?.filter((a) => a.lastChat).length })
      // Its screen first, so the splash dissolves straight into the gathering rather than into an empty page.
      setGathering('loading')
      const go = () => {
        setGathering('yes')
        navigate('/welcome/here', { replace: true })
      }
      OnboardingScreen.preload().then(go, go)
    }
    markWelcomed()
  }, [readiness, inUse])
  const welcome = readiness === 'needs-welcome' && agents.data !== undefined && !inUse
  // The steps are for a Murmur with one Hermes. With more, one that has no model yet holds nobody up.
  const several = useSeveral()
  const away = (readiness === 'needs-setup' || welcome) && !onboarding && !several
  useEffect(() => {
    if (away) navigate('/welcome', { replace: true })
  }, [away, navigate])
  const groups = useGroupSummaries()
  const [groupsLate, setGroupsLate] = useState(false)
  useEffect(() => {
    if (agents.isPending) return
    const t = setTimeout(() => setGroupsLate(true), 1500)
    return () => clearTimeout(t)
  }, [agents.isPending])
  // Opened straight into a chat, as a tapped notification is: that's what they came for.
  const [returning] = useState(() => !!agents.data && !agents.dataUpdatedAt)
  const roster = agents.isPending || (!returning && groups.isPending && !groupsLate && !location.startsWith('/chat/'))
  // Someone this browser has welcomed goes in without waiting on the model
  // check, which still runs: a model that's gone since still sends them to set up.
  const welcomed = useWelcomed()
  const checking = readiness === 'loading' && !welcomed
  const waiting = (!arrived && (checking || (roster && readiness !== 'unknown')) && !onboarding) || away || gather || gathering === 'loading'
  // The splash lingers until the app is drawn, and the app dissolves in over it. Onboarding takes
  // over at once, but for the gathering: it dissolves in, as the app it comes before does.
  const [splash, setSplash] = useState(waiting)
  useLayoutEffect(() => {
    if (waiting) setSplash(true)
    else if (splash) onboarding && gathering !== 'yes' ? setSplash(false) : handoff(() => setSplash(false))
  }, [waiting])
  const booting = splash || waiting
  useLayoutEffect(() => {
    useBooting.setState({ booting })
    if (!booting && !onboarding) setArrived(true)
  }, [booting, onboarding])
  // Murmur itself is on screen (not the splash, not a first run or the gathering): Murmur's own app may ask its
  // questions now (src/features/onboarding/first-open.ts).
  useEffect(() => {
    if (arrived) settle({ booting, onboarding })
  }, [arrived, booting, onboarding])
  if (booting) return <Splash />
  return <>{children}</>
}

/** The home-screen shortcut's New chat (public/manifest.webmanifest): a blank chat with the main agent. */
function NewChat() {
  const main = useAgents().data?.find((a) => a.isDefault)
  const [, navigate] = useLocation()
  useEffect(() => {
    if (main) navigate(`/chat/${main.id}/new`, { replace: true })
  }, [main, navigate])
  return null
}

/** Phones: a pushed page can be dragged back from the leading edge to the page beneath. */
function Pushed({ children }: { children: ReactNode }) {
  const wide = useIsWide()
  const [location] = useLocation()
  // Kept current: a page beneath that's since been deleted shows what replaced it.
  const up = useUpFrom(location)
  // Always wrapped, the gesture just off when wide: crossing into the wide layout
  // (an iPad turning) must not remount the page, or its open sheets and edits go with it.
  return (
    <SwipeBack off={wide} under={wide ? null : <Suspense><Beneath path={up} /></Suspense>}>
      {children}
    </SwipeBack>
  )
}

/** The page "back" would land on, as it looks (see upFrom in src/lib/transitions.ts). */
function Beneath({ path }: { path: string }) {
  const [, kind, id, sub, project] = /^\/(chat|chats|agent|made|project)\/([^/]+)(?:\/([^/]+))?(?:\/([^/]+))?/.exec(path) ?? []
  if (kind === 'agent') return <AgentScreen agentId={decodeURIComponent(id)} />
  if (kind === 'made') return <MadeScreen agentId={decodeURIComponent(id)} />
  if (kind === 'chats') return <ChatsScreen agentId={decodeURIComponent(id)} />
  if (kind === 'project') return <ProjectScreen projectId={decodeURIComponent(id)} />
  if (kind === 'chat')
    return <ChatScreen agentId={decodeURIComponent(id)} chatId={sub && decodeURIComponent(sub)} projectId={project && decodeURIComponent(project)} />
  if (path === '/agents') return <AgentsScreen />
  return <HomeScreen />
}

/** Wide screens keep the agent list beside the conversation (not on the welcome). */
function useSidebar() {
  const wide = useIsWide()
  const [location] = useLocation()
  return wide && !location.startsWith('/welcome')
}

// One tree either way, so the screen inside keeps its state (open sheets,
// half-typed edits) as the window crosses into the wide layout: without the sidebar the pane is just
// a block. Welcome has its own main element.
function Shell({ children }: { children: ReactNode }) {
  const sidebar = useSidebar()
  const [path] = useLocation()
  useLayoutEffect(() => markPlace(path, {}), [path])
  return (
    <div className={sidebar ? 'flex h-dvh' : 'contents'}>
      {sidebar && <Sidebar />}
      <div
        role={path.startsWith('/welcome') ? undefined : 'main'}
        className={sidebar ? 'relative min-w-0 flex-1 [view-transition-name:pane]' : undefined}
      >
        {/* The divider rides above the pane's own (opaque, sticky) surfaces, which
            would otherwise paint over it, and below its sheets' scrim. */}
        {sidebar && <div aria-hidden className="pointer-events-none absolute inset-y-0 left-0 z-[35] w-px hairline-l" />}
        {children}
      </div>
    </div>
  )
}

/**
 * The connection pill and toasts float over the conversation, so they centre on its pane:
 * past the sidebar, and between the sides that aren't the page's (styles.css, "The shape of the window").
 */
function Overlays() {
  // Until the app is drawn there's no sidebar, and nothing the pill should talk over.
  const booting = useBooting((s) => s.booting)
  const inset = useSidebar() && !booting ? SIDEBAR_WIDTH : 0
  return (
    <>
      <ConnectionBanner inset={inset} hold={booting} />
      <NotificationOffer inset={inset} />
      <ScreenViewer />
      <ScreenSheets />
      {/* On the page itself, not in #root (its own stacking context): over every dialog, the live browser's included. */}
      {createPortal(<Toasts inset={inset} />, document.body)}
    </>
  )
}

/** Upkeep that runs on every screen once we're in. */
function Background() {
  // Not the roster kept from last time: these write to each agent, and it may name one that's gone.
  const agents = useAgentsAsTheyAre()
  useFreshAgents()
  useNewestKept()
  // New agents (here or from other apps) get "Let agents make pictures" too.
  usePicturesSync(agents?.map((a) => a.id))
  // On an Umbrel, every agent knows it runs there, not just the main one.
  useUmbrelContextSync(agents?.map((a) => a.id))
  useUmbrelMcpSync(agents?.map((a) => a.id))
  // Every agent can think with what Settings › Models has connected, not just the main one.
  useSharedServicesSync(agents?.map((a) => a.id))
  // Hermes Desktop's tips and tours off, reactions on, long chats kept light, and fewer tools to
  // read where a model reads slowly (src/state/toolsets.ts).
  useDesktopToolsSync(agents)
  // Wherever their Hermes has the screen, every agent's browser shows on it (src/state/screen.ts).
  useScreenSync(agents?.map((a) => a.id))
  // Every agent waits an hour for your answer to its question, not Hermes's 90 seconds.
  useQuestionWaitSync(agents?.map((a) => a.id))
  useEffect(() => setMainAgent(agents?.find((a) => a.isDefault)?.id), [agents])
  useSeenTracking()
  useDocumentTitle()
  // Notifications on this device: kept signed up, told where you are, opened where they point.
  useNotifier()
  // Murmur's iPhone app shows an agent at work in its Dynamic Island (src/state/native-working.ts).
  useNativeWorking(agents)
  // ⌘⇧O, ⌥↑/⌥↓, ⌘, and "?", and typing with nothing focused (src/features/commands/shortcuts.tsx); not during the welcome.
  useShortcuts(!useLocation()[0].startsWith('/welcome'))
  // Routines fire on the person's clock, not the server's UTC.
  useEffect(() => {
    if (agents) ensureTimezone().catch(() => {})
  }, [Boolean(agents)])
  return null
}

const visible = () => document.visibilityState === 'visible'

/** The open chat counts as read while you can see it. */
function useSeenTracking() {
  const [location] = useLocation()
  const match = /^\/chat\/([^/]+)\/([^/]+)/.exec(location)
  const profile = match ? decodeURIComponent(match[1]) : undefined
  const chatId = match && match[2] !== 'new' ? decodeURIComponent(match[2]) : undefined
  // Re-mark as the reply comes in, so finishing on screen doesn't read as new.
  const pulse = useChats((s) => (chatId ? `${s.chats[chatId]?.status}:${s.chats[chatId]?.items.length}` : ''))
  // Hermes only has a row once a message is stored: not for a chat born a moment ago, nor a bad link.
  const stored = useChats((s) => !!chatId && !!s.chats[chatId]?.items.some((i) => i.kind === 'user' && i.rowId != null))

  useEffect(() => {
    if (!chatId) return
    const look = () => {
      setViewingChat(visible() ? chatId : undefined, profile)
      if (visible()) markChatSeen(chatId, profile)
    }
    look()
    document.addEventListener('visibilitychange', look)
    return () => {
      document.removeEventListener('visibilitychange', look)
      // The last visible reply was marked as it landed. Leaving mustn't start
      // a new local read after Hermes has acknowledged that one.
      setViewingChat(undefined)
    }
  }, [chatId, profile])

  useEffect(() => {
    if (chatId && visible()) markChatSeen(chatId, profile)
  }, [chatId, profile, pulse])

  // And Hermes, so it reads as read on every device: when it opens, as each reply lands, and on coming back to it.
  useEffect(() => {
    if (!chatId || !profile || !stored) return
    const share = () => visible() && shareSeen(chatId, profile)
    share()
    document.addEventListener('visibilitychange', share)
    return () => document.removeEventListener('visibilitychange', share)
  }, [chatId, profile, stored, pulse])
}

/**
 * "Atlas · Murmur" for the tab and history, with "(2) " in front in a background
 * tab when something new came in. The desktop app shows the count on its dock
 * or taskbar icon, whether or not it's in front, as Mail and Messages do. It's
 * of the agents this device hears from (Settings, Notifications).
 */
function useDocumentTitle() {
  const [location] = useLocation()
  const agents = useAgents().data
  const groups = useGroupSummaries().data
  const { heard, hears } = useHeard()
  const count = useUnreadCount(useMaybeNew(heard)) + (groups?.filter((g) => g.unread && hears(g.memberIds)).length ?? 0)
  const [, kind, id] = /^\/(chats|chat|agents|agent|group|settings)(?:\/([^/]+))?/.exec(location) ?? []
  const key = id && decodeURIComponent(id)
  const place =
    kind === 'chat' || kind === 'chats' || kind === 'agent'
      ? agents?.find((a) => a.id === key)?.name
      : kind === 'group'
        ? groups?.find((g) => g.id === key)?.name
        : kind === 'settings' || kind === 'agents'
          ? kind[0].toUpperCase() + kind.slice(1)
          : undefined
  const title = place ? `${place} · Murmur` : 'Murmur'
  useEffect(() => setDesktopBadge(count), [count])
  useEffect(() => {
    const update = () => {
      document.title = !visible() && count > 0 ? `(${count}) ${title}` : title
    }
    update()
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [count, title])
}
