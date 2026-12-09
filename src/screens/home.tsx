import { AnimatePresence, MotionConfig, motion, useScroll, useTransform } from 'motion/react'
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { Link, useLocation, useRoute } from 'wouter'
import { ChevronRight, Plus, Search, Settings, SquarePen } from 'lucide-react'
import { AgentsIcon } from '@/ui/icons'
import { Button, IconButton } from '@/ui/button'
import { Orb } from '@/ui/orb'
import { ByUmbrel, MurmurVersion, MurmurWordmark } from '@/ui/brand'
import { useAgents } from '@/state/agents'
import { useAway } from '@/state/reach'
import { useAwayWords } from '@/features/connection/away-words'
import { useIsWide } from '@/lib/use-media'
import { cn } from '@/lib/cn'
import { useAgentActions } from '@/features/home/actions'
import { NewMenu } from '@/features/home/new-menu'
import { NeedsYou, Roster } from '@/features/home/roster'
import { Suggestion } from '@/features/home/suggestion'
import { SoloChats, useSoloAgent } from '@/features/home/solo'
import { greeting } from '@/features/home/time'
import { SearchField } from '@/features/search/search-field'
import { SearchResults, resultHref, useResultKeys } from '@/features/search/search-results'
import { searchActions, useChatSearch, useSearchStore } from '@/state/search'
import { focusSearch, registerSearch } from '@/features/commands/shortcuts'
import { InstallTip, useInstallTip } from '@/features/home/install-tip'
import { Rail } from '@/ui/rail'
import { WindowControlsGap } from '@/ui/titlebar'
import { AppBanner, PocketCard } from '@/features/get-app/offers'

// Home: everyone you can talk to. Phones get a full screen with a large
// title; wide screens keep the list in the sidebar and show a calm prompt.
//
// One grid line per surface. Phone: 20px. The lockup, the greeting, the search
// field, the cards and every Buddy's body start there, and the bar's glyphs
// (not their 44px buttons) sit on it at both ends. Sidebar: containers (field,
// row highlights) at 8px, content (lockup, Buddies, footer) at 24px.

export function HomeScreen() {
  const wide = useIsWide()
  return <MotionConfig reducedMotion="user">{wide ? <WideEmpty /> : <PhoneHome />}</MotionConfig>
}

function PhoneHome() {
  const [, navigate] = useLocation()
  const actions = useAgentActions()
  const title = useRef<HTMLHeadingElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const { active, text } = useSearchStore()
  const collapsed = useScrolledPast(title, active)
  const search = useChatSearch(active ? text : '')
  const installTip = useInstallTip()
  const solo = useSoloAgent()
  // The roster fades back in after a search, not on every visit.
  const [returning, setReturning] = useState(false)
  // The large title dissolves as it slides under the bar, iOS-style.
  const { scrollY } = useScroll()
  const titleOpacity = useTransform(scrollY, [0, 40], [1, 0])
  const titleScale = useTransform(scrollY, [0, 40], [1, 0.96])

  const startSearch = () => {
    if (active) return
    window.scrollTo({ top: 0 })
    searchActions.open()
  }
  const cancel = () => {
    input.current?.blur()
    setReturning(true)
    searchActions.close()
  }
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') cancel()
    // The keyboard's Search key just tucks the keyboard away to show results.
    if (e.key === 'Enter') input.current?.blur()
  }

  return (
    // Tablets keep a phone-width column rather than stretching rows edge to edge.
    <div className="mx-auto min-h-dvh max-w-[640px] bg-bg pb-[max(24px,env(safe-area-inset-bottom))] safe-x">
      {!active && (
        <header className="sticky top-0 z-20 safe-top">
          {/* The glass is a layer behind the row, not the bar's own: a frosted box holds what's fixed inside it,
              and the bar's buttons are fixed to the side of the screen on an iPhone that folds. */}
          <div
            aria-hidden
            className={cn(
              'absolute inset-0 -z-10 transition-[background-color,box-shadow,backdrop-filter] duration-300',
              collapsed && 'glass hairline-b',
            )}
          />
          {/* Measured: these pads put the gear's and the plus's ink (not their 44px buttons) exactly on the 20px lines. */}
          <div className="relative flex h-13 items-center justify-between pr-[5px] pl-[7px] desktop:h-(--titlebar-h) rail:h-9">
            <div className="flex items-center">
              <WindowControlsGap side="start" column={640} />
              <Rail foot>
                <IconButton size="lg" label="Settings" onClick={() => navigate('/settings')}>
                  <Settings size={20} strokeWidth={1.85} />
                </IconButton>
              </Rail>
            </div>
            <span
              aria-hidden
              className={cn(
                'pointer-events-none absolute inset-x-16 text-center text-body font-semibold tracking-[-0.015em] transition-[opacity,transform] duration-300 ease-[var(--ease-out)]',
                collapsed ? 'translate-y-0 opacity-100' : 'translate-y-1 opacity-0',
              )}
            >
              Murmur
            </span>
            <div className="flex items-center">
              {/* Once the field has scrolled away, search stays one tap off. */}
              <Rail>
                <IconButton
                  size="lg"
                  label="Search"
                  onClick={() => input.current?.focus()}
                  tabIndex={collapsed ? 0 : -1}
                  aria-hidden={!collapsed}
                  className={cn(
                    'transition-[opacity,transform] duration-200 ease-[var(--ease-out)] rail:order-last',
                    collapsed ? 'scale-100 opacity-100' : 'pointer-events-none scale-90 opacity-0',
                  )}
                >
                  <Search size={20} strokeWidth={1.85} />
                </IconButton>
                <NewMenu size="lg" variant="plain" onNewAgent={actions.newAgent} onNewGroup={actions.newGroup} />
                {/* With one agent, Home is its chats, so a new one is a tap away, as in Messages. */}
                {solo && (
                  <IconButton size="lg" label="New chat" onClick={() => navigate(`/chat/${solo.id}/new`)}>
                    <SquarePen size={20} strokeWidth={1.85} />
                  </IconButton>
                )}
              </Rail>
              <WindowControlsGap side="end" column={640} />
            </div>
          </div>
        </header>
      )}

      {/* In a phone's browser: Murmur's own app, one tap from its store (features/get-app). */}
      {!active && <AppBanner />}

      {!active && (
        <motion.div className="origin-bottom-left px-5 pt-1 pb-4" style={{ opacity: titleOpacity, scale: titleScale }}>
          {/* Back from search, the title settles in above the field as it glides down. */}
          <motion.div
            initial={returning ? { opacity: 0, y: -14 } : false}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: 'spring', duration: 0.38, bounce: 0 }}
          >
            {/* The lockup is the large title. */}
            <h1 ref={title} className="flex pt-1">
              <MurmurWordmark size={31} />
            </h1>
            <p className="mt-1.5 text-subhead text-ink-2">{greeting()}</p>
          </motion.div>
        </motion.div>
      )}

      {/* One field throughout: it glides up into the bar while searching, so focus and the keyboard never drop. */}
      <motion.div
        layout="position"
        transition={{ type: 'spring', duration: 0.38, bounce: 0 }}
        className={cn('z-20 flex items-center px-5', active ? 'sticky top-0 glass safe-top hairline-b' : 'pb-3')}
      >
        <div className={cn('flex w-full items-center', active && 'py-2 desktop:h-(--titlebar-h) desktop:py-0')}>
          {active && <WindowControlsGap side="start" column={640} />}
          <SearchField
            ref={input}
            value={text}
            onValueChange={searchActions.set}
            onFocus={startSearch}
            onKeyDown={onKeyDown}
            busy={active && search.searching}
          />
          <AnimatePresence initial={false}>
            {active && (
              <motion.button
                key="cancel"
                type="button"
                onClick={cancel}
                initial={{ opacity: 0, width: 0 }}
                animate={{ opacity: 1, width: 'auto' }}
                exit={{ opacity: 0, width: 0 }}
                transition={{ type: 'spring', duration: 0.32, bounce: 0 }}
                className="h-10 flex-none overflow-hidden text-body whitespace-nowrap text-accent"
              >
                <span className="block pl-4">Cancel</span>
              </motion.button>
            )}
          </AnimatePresence>
          {active && <WindowControlsGap side="end" column={640} />}
        </div>
      </motion.div>

      {active ? (
        <SearchResults search={search} text={text} density="roomy" className="animate-fade pt-3" />
      ) : (
        <div className={cn(returning && 'animate-fade')}>
          <InstallTip kind={installTip} />
          <NeedsYou density="roomy" title={<SectionTitle>Needs you</SectionTitle>} />
          {/* One agent: its chats, right here. More: everyone you can talk to. Either
              settles in when the other gives way (a second agent arriving, say). */}
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div
              key={solo ? 'solo' : 'roster'}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, transition: { duration: 0.14 } }}
              transition={{ type: 'spring', duration: 0.5, bounce: 0, delay: 0.06 }}
            >
              {solo ? (
                <SoloChats agent={solo} title={<SectionTitle>Chats</SectionTitle>} />
              ) : (
                <>
                  {/* Everyone you can talk to, as a gallery, one tap off the list. */}
                  <div className="flex items-baseline justify-between px-5">
                    <SectionTitle>Chats</SectionTitle>
                    <Link
                      href="/agents"
                      className="pressable -mr-2 -mb-1 flex h-9 items-center gap-0.5 rounded-full pr-1 pl-2.5 text-footnote font-medium text-accent hover:bg-fill-1"
                    >
                      All agents
                      <ChevronRight size={16} strokeWidth={2.25} aria-hidden />
                    </Link>
                  </div>
                  <Roster
                    density="roomy"
                    onEdit={actions.edit}
                    onDelete={actions.remove}
                    onRenameGroup={actions.renameGroup}
                    onDeleteGroup={actions.removeGroup}
                    sections={actions.sections}
                  />
                </>
              )}
            </motion.div>
          </AnimatePresence>
          {/* One nudge at a time. */}
          {!installTip && (
            <Suggestion
              density="roomy"
              onNewAgent={actions.newAgent}
              onNewGroup={actions.newGroup}
              onNewSection={() => actions.sections.create()}
            />
          )}
          <footer className="flex justify-center px-5 pt-12 pb-2">
            <ByUmbrel />
          </footer>
        </div>
      )}
      {actions.sheets}
    </div>
  )
}

function WideEmpty() {
  const actions = useAgentActions()
  const { data: agents } = useAgents()
  const [, navigate] = useLocation()
  // With one agent there's no one to pick: the pane is a new chat with it,
  // its other chats folded open beside it in the sidebar.
  const solo = useSoloAgent()
  useEffect(() => {
    if (solo) navigate(`/chat/${solo.id}/new`, { replace: true })
  }, [solo, navigate])
  const hue = agents?.find((a) => a.isDefault)?.hue ?? 278
  // Nobody to pick while they're out of reach: it says so here for as long as it lasts.
  const away = useAway()
  const words = useAwayWords(away)
  if (solo) return null
  return (
    <div
      className="hue-scope flex h-full flex-col items-center justify-center safe-px-8 pb-[8vh] text-center"
      style={{ '--hue': hue } as CSSProperties}
    >
      <div className="relative grid place-items-center">
        <span
          aria-hidden
          className="pointer-events-none absolute -inset-16 rounded-full bg-[radial-gradient(closest-side,var(--accent-soft),transparent)]"
        />
        <span>
          <Orb hue={hue} size={112} seed="home" state={away ? 'offline' : 'idle'} />
        </span>
      </div>
      <h1 className="mt-9 text-title font-semibold tracking-[-0.02em] text-balance">
        {words?.[0] ?? 'Pick an agent to start chatting'}
      </h1>
      <p className="mt-1.5 max-w-80 text-balance text-subhead text-ink-2">
        {words?.[1] ?? 'Or make a new one for something you do often.'}
      </p>
      {!away && (
        <Button variant="secondary" className="mt-7" onClick={actions.newAgent}>
          <Plus size={18} strokeWidth={2} className="-ml-1" />
          New agent
        </Button>
      )}
      {actions.sheets}
    </div>
  )
}

/** The list of agents beside the conversation on wide screens. */
export function Sidebar() {
  const [, navigate] = useLocation()
  const [, chat] = useRoute('/chat/:agent/:chat?')
  const [, agentPage] = useRoute('/agent/:agent')
  const [, chatsPage] = useRoute('/chats/:agent')
  const [, group] = useRoute('/group/:group')
  const [inSettings] = useRoute('/settings/:section?')
  const [inAgents] = useRoute('/agents')
  const actions = useAgentActions()
  const input = useRef<HTMLInputElement>(null)
  const { text } = useSearchStore()
  const search = useChatSearch(text)
  const keys = useResultKeys(search.results, (r) => navigate(resultHref(r)))
  const searching = text.trim().length > 0
  const solo = useSoloAgent()
  const list = useRef<HTMLDivElement>(null)
  useFocusShortcut(input)
  useEdgeFade(list)

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      if (text) searchActions.set('')
      else input.current?.blur()
      return
    }
    keys.onKeyDown(e)
  }

  return (
    <MotionConfig reducedMotion="user">
      {/* As wide as ever, and clear of a side that isn't the page's (a phone on its side, a folded one's buttons),
          and of a tablet's status bar, which the pane's own bars already mind. */}
      <aside data-sidebar="" className="box-content flex h-[calc(100dvh-env(safe-area-inset-top))] w-[308px] flex-none flex-col bg-bg safe-top safe-x">
        {/* Gear before plus, as on the phone, so + is always the trailing control.
            The plus's glyph ends where the rows' times do (8px container + 10px row inset). */}
        {/* On a Mac the traffic lights come first, and the lockup follows them. */}
        <div className="flex h-14 flex-none items-center gap-0.5 pr-2 pl-6 desktop:h-(--titlebar-h) mac:pl-3">
          <WindowControlsGap side="start" flexGap={2} />
          <h1 className="flex flex-1">
            <MurmurWordmark size={24} />
          </h1>
          <IconButton
            size="sm"
            label="Settings"
            onClick={() => navigate('/settings')}
            className={cn(inSettings && 'bg-fill-2 text-ink')}
          >
            <Settings size={18} strokeWidth={1.85} />
          </IconButton>
          <NewMenu size="sm" variant="plain" onNewAgent={actions.newAgent} onNewGroup={actions.newGroup} />
        </div>
        <div className="flex-none px-2 pb-2">
          <SearchField
            ref={input}
            size="sm"
            value={text}
            onValueChange={searchActions.set}
            onKeyDown={onKeyDown}
            busy={search.searching}
          />
        </div>
        {/* With one agent, its chats fill this down to the foot (features/home/nested-chats.tsx). */}
        <motion.div
          ref={list}
          layoutScroll
          data-sidebar-list=""
          className="min-h-0 flex-1 overflow-y-auto pt-1 pb-4"
          style={{ maskImage: EDGE_FADE }}
        >
          {searching ? (
            <SearchResults
              key="results"
              search={search}
              text={text}
              density="compact"
              activeIndex={keys.active}
              selectedChatId={chat?.chat}
              className="animate-fade"
            />
          ) : (
            <div key="roster" className="animate-fade">
              {/* A gallery of one is no way to anywhere. */}
              {!solo && <AllAgentsLink active={inAgents} />}
              <NeedsYou
                density="compact"
                title={
                  <SectionTitle className="px-4" compact>
                    Needs you
                  </SectionTitle>
                }
              />
              <Roster
                density="compact"
                selectedId={group ? `group:${group.group}` : (chat?.agent ?? agentPage?.agent ?? chatsPage?.agent)}
                openChatId={chat?.chat}
                onEdit={actions.edit}
                onDelete={actions.remove}
                onRenameGroup={actions.renameGroup}
                onDeleteGroup={actions.removeGroup}
                sections={actions.sections}
              />
              {/* The empty main pane already offers this; beside a conversation it's the only nudge. */}
              {(chat || group) && (
                <Suggestion
                  density="compact"
                  onNewAgent={actions.newAgent}
                  onNewGroup={actions.newGroup}
                  onNewSection={() => actions.sections.create()}
                />
              )}
            </div>
          )}
        </motion.div>
        {/* Murmur's own app, offered until a device has been added (features/get-app). */}
        <PocketCard />
        {/* Signed, quietly, at the foot of the list, with the version across from it. */}
        <footer className="flex flex-none items-baseline justify-between gap-3 px-6 pt-2 pb-4">
          <ByUmbrel />
          <MurmurVersion />
        </footer>
        {actions.sheets}
      </aside>
    </MotionConfig>
  )
}

/** The sidebar's way to the gallery of agents: a quiet nav row above the list. */
function AllAgentsLink({ active }: { active: boolean }) {
  return (
    <div className="px-2 pb-2">
      <Link
        href="/agents"
        aria-current={active ? 'page' : undefined}
        className={cn(
          'flex h-9 items-center gap-3 rounded-lg px-2.5 text-subhead font-medium select-none',
          'transition-colors duration-150 active:bg-fill-2',
          active ? 'bg-fill-2 text-ink' : 'text-ink-2 hover:bg-fill-1 hover:text-ink',
        )}
      >
        {/* Centred on the Buddies' 40px column. */}
        <span className="grid w-10 flex-none place-items-center">
          <AgentsIcon size={21} />
        </span>
        All agents
      </Link>
    </div>
  )
}

function SectionTitle({ children, className, compact }: { children: string; className?: string; compact?: boolean }) {
  return (
    <h2 className={cn('font-semibold text-ink-2', compact ? 'pb-1.5 text-caption' : 'pb-2 text-footnote', className)}>
      {children}
    </h2>
  )
}

/** ⌘K / Ctrl+K (or "/" when not typing) jumps to search. */
function useFocusShortcut(ref: React.RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    const unregister = registerSearch(() => {
      ref.current?.focus()
      ref.current?.select()
    })
    const onKey = (e: globalThis.KeyboardEvent) => {
      const typing =
        e.target instanceof HTMLElement &&
        (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))
      if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') || (e.key === '/' && !typing)) {
        e.preventDefault()
        focusSearch()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      unregister()
      window.removeEventListener('keydown', onKey)
    }
  }, [ref])
}

// Where the sidebar's list runs on past an edge, that edge fades, as the quotes
// above the message box do (features/chat/quote.tsx): a row or the tip under the
// foot is on its way, not cut off by it. As deep as it's scrolled, up to 24px.
const EDGE_FADE =
  'linear-gradient(to bottom, transparent, #000 var(--fade-top, 0px), #000 calc(100% - var(--fade-bottom, 0px)), transparent)'

function useEdgeFade(ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const fade = () => {
      const below = el.scrollHeight - el.clientHeight - el.scrollTop
      el.style.setProperty('--fade-top', `${Math.min(Math.max(el.scrollTop, 0), 24)}px`)
      el.style.setProperty('--fade-bottom', `${Math.min(Math.max(below, 0), 24)}px`)
    }
    // The list grows and shrinks without scrolling too: chats unfolding, the tip arriving, the window.
    const resize = new ResizeObserver(fade)
    const watch = () => {
      resize.disconnect()
      resize.observe(el)
      for (const child of el.children) resize.observe(child)
    }
    // (The roster and search results take turns in it.)
    const swap = new MutationObserver(watch)
    watch()
    fade()
    el.addEventListener('scroll', fade, { passive: true })
    swap.observe(el, { childList: true })
    return () => {
      el.removeEventListener('scroll', fade)
      resize.disconnect()
      swap.disconnect()
    }
  }, [ref])
}

/** True once `ref` has scrolled up under the sticky header. */
function useScrolledPast(ref: React.RefObject<HTMLElement | null>, remount?: unknown) {
  const [past, setPast] = useState(false)
  // The title unmounts while searching; watch the new one when it's back.
  useEffect(() => {
    const el = ref.current
    if (!el) return setPast(false)
    const io = new IntersectionObserver(([e]) => setPast(!e.isIntersecting), { rootMargin: '-64px 0px 0px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [ref, remount])
  return past
}
