import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { useLocation } from 'wouter'
import { toast } from 'sonner'
import { create } from 'zustand'
import { Buddy } from '@/ui/buddy'
import { Button } from '@/ui/button'
import { ListGroup, ListRow } from '@/ui/list'
import { Toggle } from '@/ui/toggle'
import { desktop, focusWindow } from '@/lib/desktop'
import { umbrelApp } from '@/lib/device'
import { native } from '@/lib/native'
import { firstHermes, hermesOf, homeOf, hrefOn } from '@/hermes/instance'
import { useAgents } from '@/state/agents'
import { useTalk } from '@/features/talk/talk'
import { seekLatest } from '@/state/seek'
import { onChatMoment, useChatActivity } from '@/state/status'
import { Tile } from '@/features/settings/page'
import { HomeScreenSteps, OpenInSafari } from '@/features/home/install-tip'
import { BellIcon } from '@/ui/icons'
import { chatTag, groupTag } from '@shared/notes.ts'
import { FromRow } from './from'
import { useHeard } from './heard'
import { clearNotices } from './notices'
import { isOn, setNotifications, shouldOffer, support, syncNotifications, useNotifications, type Problem } from './notifications'
import { onOpened } from './opened'
import { setCalling, setReplying, setViewing, startPresence, touch } from './presence'

/**
 * Where notifications are allowed. The desktop app always reads as allowed to
 * the page (the OS decides later, out of its sight), so there it's also
 * where to look when none appear. In Murmur's own app it's the device's
 * Settings, as the app's own page calls them.
 */
const allowIn = desktop
  ? desktop.platform === 'darwin'
    ? 'System Settings › Notifications'
    : desktop.platform === 'win32'
      ? 'Settings › System › Notifications'
      : 'your system’s settings'
  : support === 'app'
    ? 'Settings'
    : 'your browser’s settings for this site'

const brave = typeof navigator !== 'undefined' && 'brave' in navigator

/**
 * The browser Murmur's in on an Android phone. Android holds its notifications
 * while the phone sleeps, whatever Murmur sends, unless its battery use is
 * Unrestricted.
 */
const androidBrowser = (() => {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  if (!/Android/.test(ua)) return undefined
  if (brave) return 'Brave'
  if (/SamsungBrowser\//.test(ua)) return 'Samsung Internet'
  if (/EdgA\//.test(ua)) return 'Edge'
  if (/Firefox\//.test(ua)) return 'Firefox'
  return 'Chrome'
})()

/** What went wrong turning them on, and what to do about it. */
const PROBLEMS: Record<Problem, string> = {
  'no-push': support === 'app'
    ? 'Couldn’t turn on notifications here. Check your connection, then try again.'
    : brave
      ? 'Brave needs Google’s push service to deliver them. Turn on “Use Google services for push messaging” in Brave’s privacy settings, then try again.'
      : 'This browser couldn’t sign up for notifications. In a private window, try a normal one.',
  unreachable: 'Couldn’t reach Murmur to turn them on. Check your connection, then try again.',
}

/** The chat on screen, by its stored id, if it has one yet. */
function chatOnScreen(location: string) {
  const match = /^\/chat\/([^/]+)\/([^/]+)/.exec(location)
  return match && match[2] !== 'new' ? { agent: decodeURIComponent(match[1]), id: decodeURIComponent(match[2]) } : undefined
}

/** The tag of what's on screen (shared/notes.ts) and the Hermes it's from, so a note about it needn't be sent. */
function onScreen(location: string): [tag?: string, hermes?: string | null] {
  const chat = chatOnScreen(location)
  if (chat) return [chatTag(chat.id), hermesOf(chat.agent)]
  const group = /^\/group\/([^/]+)/.exec(location)?.[1]
  if (!group) return []
  const id = decodeURIComponent(group)
  return [groupTag(id), homeOf(id) ?? firstHermes()]
}

/** The offer, once a reply has landed: whose buddy to show beside it. */
const useOffer = create<{ offer: { hue: number; seed: string } | null }>(() => ({ offer: null }))
/** Whether the offer is up, for something that waits its turn (What's new). */
export const useOffering = () => useOffer((s) => !!s.offer)

let offered = false

/** Right after a reply lands is when the offer makes sense: once, and only to someone looking. */
function offerSoon(face: { hue: number; seed: string }) {
  if (offered || !shouldOffer()) return
  offered = true
  setTimeout(() => {
    if (document.visibilityState === 'visible' && shouldOffer()) useOffer.setState({ offer: face })
    else offered = false
  }, 1200)
}

/**
 * Notifications on this device, mounted once in the app. Murmur's server sends
 * them (server/notifications.ts); here the device stays signed up, says where
 * the person is (presence.ts), opens the chat a clicked notification is about,
 * and offers notifications when the first reply lands.
 */
export function useNotifier() {
  const [location, navigate] = useLocation()
  const agents = useAgents().data
  const latest = useRef({ navigate, agents })
  latest.current = { navigate, agents }

  useEffect(() => {
    void syncNotifications()
    startPresence()
    if (support === 'push') clearNotices()
  }, [])

  useEffect(() => setViewing(...onScreen(location)), [location])

  // A reply coming in on screen: someone watching it touches nothing.
  const chat = chatOnScreen(location)
  const replying = useChatActivity(chat?.id, chat?.agent) === 'working'
  useEffect(() => setReplying(replying), [replying])

  // On a call the person's here, though nothing's touched (a call is always in its own chat, so that's on screen too).
  useEffect(() => useTalk.subscribe((talk) => setCalling(talk.open)), [])

  // A notification was clicked (public/sw.js, the desktop app, or the phone's): open what it's about. Its link is as
  // its own Hermes would write it, so it's read as that Hermes's (an agent there has its own id here).
  useEffect(() => {
    const open = (note: unknown) => {
      const { href, hermes } = (note ?? {}) as { href?: unknown; hermes?: unknown }
      if (typeof href !== 'string' || !href.startsWith('/')) return
      touch()
      focusWindow()
      const to = typeof hermes === 'string' && hermes ? hrefOn(href, hermes) : href
      const here = window.location.pathname
      // Back has nothing to come back to: it's what's on screen already, or a new chat over one still empty.
      latest.current.navigate(to, { replace: to === here || (to === '/new' && here.endsWith('/new')) })
      if (to === here) seekLatest()
    }
    const fromWorker = (event: MessageEvent) => event.data?.type === 'murmur:open' && open(event.data)
    const worker = 'serviceWorker' in navigator ? navigator.serviceWorker : undefined
    worker?.addEventListener('message', fromWorker)
    worker?.startMessages()
    const stopDesktop = desktop?.onOpen?.(open)
    const stopApp = onOpened((href) => open({ href }))
    return () => {
      worker?.removeEventListener('message', fromWorker)
      stopDesktop?.()
      stopApp()
    }
  }, [])

  useEffect(
    () =>
      onChatMoment((moment) => {
        if (moment.kind !== 'finished') return
        const agent = latest.current.agents?.find((a) => a.id === moment.chat.profile)
        offerSoon({ hue: agent?.hue ?? 278, seed: agent?.id ?? moment.chat.profile })
      }),
    [],
  )
}

/**
 * "Get notified when an agent finishes?", asked in Murmur's own words before
 * the browser asks in its own: a small card under the top bar, centred on the
 * conversation (`inset` from the left, beside the sidebar).
 */
export function NotificationOffer({ inset = 0 }: { inset?: number }) {
  const offer = useOffer((s) => s.offer)
  const [asking, setAsking] = useState(false)
  const close = () => useOffer.setState({ offer: null })

  const allow = async () => {
    setAsking(true)
    const on = await setNotifications(true)
    setAsking(false)
    close()
    if (on) return
    const { permission, problem } = useNotifications.getState()
    if (permission === 'denied') toast(`Notifications are blocked for Murmur. You can allow them in ${allowIn}.`)
    else if (problem) toast(PROBLEMS[problem])
  }
  const later = () => {
    void setNotifications(false)
    close()
  }

  return (
    <div
      className="pointer-events-none fixed right-(--edge-right) top-[calc(env(safe-area-inset-top)+var(--titlebar-h,3.5rem)+8px)] z-[60] flex justify-center px-4"
      // (Past the sidebar, or past the fold when a folding iPhone is part open: styles.css, "The shape of the window".)
        style={{ left: `calc(max(${inset}px, var(--pane-start, 0px)) + var(--edge-left))` }}
    >
      <AnimatePresence>
        {offer && (
          <motion.div
            key="offer"
            role="dialog"
            aria-label="Notifications"
            initial={{ opacity: 0, scale: 0.96, y: -10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: -8, transition: { duration: 0.2, ease: [0.16, 1, 0.3, 1] } }}
            transition={{ type: 'spring', duration: 0.45, bounce: 0.18, opacity: { duration: 0.2 } }}
            className="notify-offer pointer-events-auto flex w-full max-w-[25rem] origin-top items-center gap-3 rounded-[22px] py-2.5 pr-2.5 pl-3"
          >
            <span className="-my-1 flex-none">
              <Buddy hue={offer.hue} size={30} state="done" seed={offer.seed} />
            </span>
            <p className="min-w-0 flex-1 text-subhead leading-5 font-medium tracking-[-0.01em] text-balance">
              Get notified when an agent finishes?
            </p>
            <div className="flex flex-none items-center gap-1">
              <Button size="sm" variant="ghost" className="text-ink-2" onClick={later} disabled={asking}>
                Not now
              </Button>
              <Button size="sm" variant="accent" onClick={allow} loading={asking}>
                Allow
              </Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

const bell = (
  <Tile>
    <BellIcon size={19} />
  </Tile>
)

/**
 * Settings: the switch, wherever this device can get notifications, and whom they're from once they're on and there's
 * more than one agent (`onFrom` opens the choice, from.tsx); on an iPhone in Safari, how it can.
 */
export function NotificationsSetting({ onFrom }: { onFrom: () => void }) {
  const state = useNotifications()
  const { choice } = useHeard()
  const [pending, setPending] = useState<boolean | null>(null)
  if (support === 'none') return null
  if (support === 'home-screen') return <HomeScreenFirst />

  const blocked = state.permission === 'denied'
  const on = pending ?? isOn(state)
  return (
    <ListGroup
      footer={
        blocked
          ? `Notifications are blocked for Murmur. Allow them in ${allowIn}, then turn this on.`
          : state.problem
            ? PROBLEMS[state.problem]
            : desktop
              ? `Murmur lets you know when an agent finishes, needs you or has news from a routine. None showing up? Make sure Murmur is allowed in ${allowIn}.`
              : on && androidBrowser && support === 'push'
                ? `Murmur lets you know when an agent finishes, needs you or has news from a routine, even when it’s closed. To get them the moment they happen, set ${androidBrowser}’s battery use to Unrestricted in Android’s settings.`
                : 'Murmur lets you know when an agent finishes, needs you or has news from a routine, even when it’s closed.'
      }
    >
      <ListRow
        icon={bell}
        title="Notifications"
        trailing={
          <Toggle
            label="Notifications"
            checked={on}
            onChange={async (next) => {
              if (pending !== null) return
              setPending(next)
              await setNotifications(next)
              setPending(null)
            }}
          />
        }
      />
      <AnimatePresence initial={false}>
        {on && isOn(state) && choice && (
          <motion.div
            key="from"
            data-has-icon=""
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: 'spring', duration: 0.32, bounce: 0 }}
            className="overflow-hidden"
          >
            <FromRow onOpen={onFrom} />
          </motion.div>
        )}
      </AnimatePresence>
      {/* In Murmur's own app the way there is a tap, as on the app's own page when the camera isn't allowed. Its words sit under the title (an empty icon). */}
      {blocked && support === 'app' && native?.openSettings && (
        <ListRow icon={<span />} title={<span className="text-accent">Open Settings</span>} onClick={() => native?.openSettings?.()} />
      )}
    </ListGroup>
  )
}

/**
 * Safari on an iPhone or iPad notifies only for apps on the Home Screen: the
 * two taps, then the switch. From the umbrelOS app, Safari first.
 */
function HomeScreenFirst() {
  const device = /iPhone|iPod/.test(navigator.userAgent) ? 'iPhone' : 'iPad'
  return (
    <ListGroup footer="Then open Murmur from your Home Screen and turn notifications on here.">
      <div className="flex gap-3 px-4 py-3">
        <span className="flex size-7 flex-none items-center justify-center">{bell}</span>
        <div className="min-w-0 flex-1">
          <p className="text-body">Notifications</p>
          <p className="mt-0.5 text-footnote text-pretty text-ink-2">
            To get them on this {device}, add Murmur to your Home Screen.
          </p>
          {umbrelApp ? (
            <OpenInSafari className="mt-3" />
          ) : (
            <HomeScreenSteps className="mt-3" />
          )}
        </div>
      </div>
    </ListGroup>
  )
}
