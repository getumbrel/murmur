// Murmur's iPhone and Android apps (ios/, android/) show this same web app in a
// web view, through a small relay inside the app that passes every request on
// to the person's own Murmur. Each lends the page a few native things through a
// bridge that's there before any script runs: the platform, the app's version,
// a tap you can feel, the way to Murmur's page in the device's Settings,
// where the person's Murmur is, and notifications. Before the first paint it
// also sets <html data-native="ios"> (or "android"), for styles that are only
// the app's.
// In a browser none of it exists.

// Dev only: a made-up bridge with notifications, to see the app's states in a browser.
import './native-mock'
import type { LiveAgent, LiveAsk, LiveSelection, LiveWait } from '@shared/live.ts'

export type MurmurNative = Readonly<{
  platform: 'ios' | 'android'
  /** The app's version. */
  version: string
  /**
   * A tap you can feel, by what it means (src/lib/haptics.ts). An app from before a kind plays its default for it (a
   * light tap on iPhone, a clock tick on Android).
   */
  haptic(kind: 'tick' | 'select' | 'soft' | 'medium' | 'success' | 'warning'): void
  /** Opens the device's Settings on Murmur's own page (to let it use the camera, say). Missing in older builds. */
  openSettings?(): void
  /**
   * Opens wherever this app is updated (the App Store's page for it, Google Play's). Only in a build that knows where that
   * is: without it, an app that's too old is told so, and how, in words.
   */
  update?(): void
  /**
   * Asks for a rating, where this app is rated: the device's own question (the App Store's stars, Google Play's card),
   * put over Murmur. The device decides whether to put it (it keeps count, and stays quiet for someone who has rated), so
   * when nothing comes up the app opens its page in the store instead, where a rating is left. Either way the app then
   * dispatches `murmur:rate` on window: the question is up, or the store is on its way. Only in a build that came from a
   * store and knows its page there; missing in older builds.
   */
  rate?(): void
  /**
   * The app lets its own page use the camera (and has told the device why), to scan the code a Murmur shows in Settings ›
   * Devices › Add a device. The page asks with the ordinary getUserMedia, and the device puts its question then. Only on the
   * app's own page, and missing in older builds: without it the page offers no scanning.
   */
  camera?: true
  /**
   * Says the page lays itself out by the shape of the window (styles.css, "The shape of the window"), so the app gives
   * it the whole of it. A page that doesn't say keeps to the safe area's sides, as one in Safari does. Missing in older builds.
   */
  whole?(): void
  /**
   * Says Murmur itself is on screen: not its loading mark, not its welcome. It's the moment for whatever the device
   * has to ask (notifications), so a question never lands on a first run that's still going. Said once a page. An app
   * that hears nothing asks a while after the page has drawn, as it does for an older Murmur. Missing in older builds.
   */
  settled?(): void
  /**
   * Says whether the next Back is the page's: something is open, or there's a screen to go back to (src/lib/back.ts). The
   * app then dispatches `murmur:back` on window for it, which the page takes (`preventDefault()`). Any other Back is the
   * device's, which can show where it leads. Android only, where there is a Back; missing in older builds.
   */
  back?(ours: boolean): void
  /**
   * When the app put its launch colour over this page's loading, in milliseconds since 1970. Its mark rises there on
   * that clock (0.35s in, over 0.7s), and the page's own splash keeps the same one (src/ui/splash.tsx), so one becomes the
   * other. Missing in older builds, and on the app's own page.
   */
  coveredSince?: number
  /**
   * Where the person's Murmur is, as a browser would open it ("http://umbrel.local:18793"): what Murmur itself said when
   * it let this device in. The app never calls it there (it reaches Murmur by a key the two hold); it's for what the page
   * works out from where Murmur lives. Missing when Murmur couldn't say, and on the app's own page.
   */
  address?: string
  /** This device's own id for Anywhere (64 hex), which is how Settings › Devices knows it among the phones. */
  anywhere?: { id?: string }
  /**
   * Notifications with the app closed, through Apple's or Google's push service and Murmur's forwarder (push/). Only in a
   * build that has a forwarder to use (and on Android, Google Play services); missing in older builds. The app dispatches `murmur:notifications` on window
   * whenever the permission may have changed (it came back to the front).
   */
  notifications?: {
    /** What the device says about Murmur's notifications right now. */
    permission(): Promise<'default' | 'granted' | 'denied'>
    /** Puts the system's question, if it hasn't been put. Resolves as permission() does. */
    request(): Promise<'default' | 'granted' | 'denied'>
    /**
     * This device's push subscription for a Murmur whose push key is `key` (base64url, as GET /murmur/notifications says):
     * the shape a browser's is. The same one each time for the same Murmur and key, and a new address when the device's
     * own token has changed. Null when the device couldn't get one.
     */
    subscribe(key: string): Promise<{ endpoint: string; keys: { p256dh: string; auth: string } } | null>
  }
  /**
   * The call that's on, as the page knows it (null when there's none): what the app shows in the Dynamic Island and on the
   * Lock Screen. What the person presses there comes back as `murmur:call` on window, `{ action: 'end' | 'mute' | 'unmute' }`
   * or `{ action: 'allow' | 'deny', key }`. Echo the call's `since` with each press.
   * Missing in older builds.
   */
  call?(now: NativeCall | null): void
  /** The answer for this key, or confirmation that the call gave back the microphone. */
  callResult?(reply: NativeCallResult): void
  /**
   * The chats where an agent is working for the person right now (none: an empty list): what the app may show in the
   * Dynamic Island once it's off the screen. Said whenever that changes, and again as the page comes back to the front.
   * Only in a build that has a forwarder (off the screen only a push can change what's shown); missing in older builds.
   */
  working?(now: NativeWork[]): void
}>

/** A call as the app shows it (`MurmurNative.call`). */
export type NativeCall = {
  tag?: string
  hermes?: string
  agent: LiveAgent
  rev?: number
  q?: string
  ask?: LiveAsk
  doing?: string
  /** Just the words on the call now. Only on this phone, never kept. */
  saying?: { by: 'you' | 'agent'; text: string }
  state: 'connecting' | 'listening' | 'thinking' | 'speaking' | 'ended'
  /** When the call began, in milliseconds since 1970. */
  since: number
  muted: boolean
}

type NativeCallResult = { attempt?: string } & (
  | { action: 'allow' | 'deny'; since: number; key: string; live?: LiveSelection; result: 'accepted' | 'stale' | 'unreachable' }
  | { action: 'end'; since: number; result: 'released' | 'stale' | 'unreachable' }
  | { action: 'mute' | 'unmute'; since: number; result: 'accepted' | 'stale' }
)

/** One chat with an agent at work, as the app shows it (`MurmurNative.working`). */
export type NativeWork = {
  /** The chat's tag, exactly as Murmur's notes carry it (chatTag in shared/notes.ts). */
  tag: string
  /** Which Hermes, where Murmur has several, as presence says it. */
  hermes?: string
  agent: LiveAgent
  rev?: number
  q?: string
  ask?: LiveAsk
  doing?: string
  /** The chat's title, as the person sees it. */
  title: string
  /** Where a tap goes: the chat's own path. */
  href: string
  /** When this turn began, in milliseconds since 1970. */
  since: number
  /** A wait that's withdrawn, or work by an agent left out here since, is sent once as gone, without a time. */
  state: 'working' | 'asking' | 'waiting' | 'gone'
  /** When the limit lifts, in milliseconds since 1970. */
  until?: number
  /** Which wait, and whether it can only be cancelled. */
  wait?: LiveWait
}

declare global {
  interface Window {
    murmurNative?: MurmurNative
  }
}

/** The app's bridge, or undefined in a browser. */
export const native: MurmurNative | undefined = typeof window === 'undefined' ? undefined : window.murmurNative

export const isNative = !!native

/**
 * The app's own page, which the relay answers itself (src/features/native/):
 * which Murmur this device opens, and choosing another. A link to it is an
 * ordinary one; the app sees where it leads.
 */
export const NATIVE_PAGE = '/__app/'

/**
 * Where Murmur itself is. In a browser that's the page's own address. In
 * Murmur's own app the page sits at a local address on the device, and the app says
 * where the person's Murmur really is. For whatever is worked out from where
 * Murmur lives: the Umbrel it's on, the computer it shares with a Hermes.
 */
export function home(page: Pick<Location, 'protocol' | 'hostname'> = location, app = native): Pick<Location, 'protocol' | 'hostname'> {
  const address = app?.address
  if (!address || !URL.canParse(address)) return page
  const { protocol, hostname } = new URL(address)
  if ((protocol !== 'http:' && protocol !== 'https:') || !hostname) return page
  return { protocol, hostname }
}
