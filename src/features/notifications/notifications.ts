// Notifications on this device. Murmur's server notices what agents do and
// sends them (server/notifications.ts), so they arrive with every tab closed
// and the phone asleep. Here the device signs up: a browser subscribes to
// pushes, which public/sw.js shows; the desktop app asks the server to show
// them itself; Murmur's own app hands over a subscription it makes as a
// browser would, which reaches it through Apple or Google (push/). Murmur asks once, in
// its own words (notify.tsx), before the browser does (the app asks at first
// open), and Settings can turn them off. The choice is this device's, for
// every Hermes.

import { create } from 'zustand'
import { desktop } from '@/lib/desktop'
import { worker } from '@/lib/keep-app'
import { ios, standalone } from '@/lib/device'
import { isNative, native } from '@/lib/native'

const KEY = 'murmur:notifications'
const DEVICE_KEY = 'murmur:notifications-device'
/** In the app, the address this device last signed up with: the one a new address replaces. */
const ENDPOINT_KEY = 'murmur:notifications-endpoint'
const DESKTOP = 'desktop'

/**
 * How this device gets notifications:
 *   push         a browser on a secure page, through its maker's push service
 *   desktop      the desktop app, which shows them itself
 *   app          Murmur's own app, in a build that can (native.notifications): the app asks at first open
 *   home-screen  Safari on an iPhone or iPad: only once Murmur is on the Home Screen
 *   none         a page on plain http, or a browser without push; and a build of Murmur's own
 *                app that can't, whose web view has no push and no Home Screen to send anyone to
 */
export type Support = 'push' | 'desktop' | 'app' | 'home-screen' | 'none'

export const support: Support = (() => {
  if (typeof window === 'undefined') return 'none'
  if (desktop) return 'desktop'
  if (native?.notifications) return 'app'
  if (!window.isSecureContext) return 'none'
  if ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window) return 'push'
  return ios && !isNative && !standalone() ? 'home-screen' : 'none'
})()

type Choice = 'on' | 'off'
type Permission = NotificationPermission | 'unsupported'

/**
 * Why turning them on didn't work, when it wasn't the permission: the
 * browser's push service is switched off (Brave, until it's allowed to use
 * Google's) or the app couldn't get an address for them, or Murmur's server
 * couldn't be reached.
 */
export type Problem = 'no-push' | 'unreachable'

/** In the app it's known once the app says (syncNotifications): till then, not asked. */
const permissionNow = (): Permission =>
  (support === 'push' || support === 'desktop') && 'Notification' in window ? Notification.permission : support === 'app' ? 'default' : 'unsupported'

function read(key: string) {
  try {
    return localStorage.getItem(key) ?? undefined
  } catch {
    return undefined
  }
}

function write(key: string, value: string | undefined) {
  try {
    if (value === undefined) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // Private mode: it lasts the visit.
  }
}

const savedChoice = read(KEY)

export const useNotifications = create<{ choice?: Choice; permission: Permission; device?: string; problem?: Problem }>(() => ({
  choice: savedChoice === 'on' || savedChoice === 'off' ? savedChoice : undefined,
  permission: permissionNow(),
  device: read(DEVICE_KEY),
}))

function saveChoice(choice: Choice) {
  write(KEY, choice)
  useNotifications.setState({ choice })
}

function saveDevice(device: string | undefined) {
  write(DEVICE_KEY, device)
  useNotifications.setState({ device })
}

/**
 * Notifications go out: allowed by the system, and turned on here. Where the
 * system allows them without being asked (the desktop app), they're on until
 * turned off.
 */
export function isOn({ choice, permission } = useNotifications.getState()) {
  return permission === 'granted' && (choice === 'on' || (support === 'desktop' && choice !== 'off'))
}

/** Whether to offer them: never chosen, and the browser would still ask. */
export function shouldOffer({ choice, permission } = useNotifications.getState()) {
  return support === 'push' && choice === undefined && permission === 'default'
}

// ── Murmur's server ─────────────────────────────────────────────────────────

class Unreachable extends Error {}

async function server<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, {
      method,
      cache: 'no-store',
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new Unreachable()
  }
  if (!res.ok) throw new Unreachable(`Murmur answered ${res.status}`)
  return (await res.json()) as T
}

// ── Pushes ──────────────────────────────────────────────────────────────────

// The service worker that shows pushes (public/sw.js) is `worker()`, from lib/keep-app.ts.

const keyBytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

/** Whether a subscription was made for this key: one made for an earlier key (Murmur's data was reset) is no use. */
function madeFor(subscription: PushSubscription, key: string) {
  const made = subscription.options.applicationServerKey
  if (!made) return false
  const [a, b] = [new Uint8Array(made), keyBytes(key)]
  return a.length === b.length && a.every((byte, i) => byte === b[i])
}

/** What the app says about the permission, putting the system's question first if it hasn't been put. */
async function askApp(ask = false): Promise<Permission> {
  try {
    return await (ask ? native!.notifications!.request() : native!.notifications!.permission())
  } catch {
    return useNotifications.getState().permission
  }
}

type NativeSubscription = { endpoint: string; keys: { p256dh: string; auth: string } }

/** Which of the phones in Settings › Devices this is, in the app: one forgotten there isn't told anything more. */
const phone = native?.anywhere?.id?.toLowerCase()

/** Subscribe this browser and tell Murmur's server about it. Throws Unreachable, or a push error. */
async function signUp(given?: { key?: string; subscription?: NativeSubscription | null }) {
  if (support === 'desktop') return saveDevice((await server<{ device: string }>('POST', '/murmur/notifications/devices', { native: true })).device)
  if (support === 'app') {
    const key = given?.key ?? (await server<{ key: string }>('GET', '/murmur/notifications')).key
    const subscription = given && 'subscription' in given ? given.subscription : await native!.notifications!.subscribe(key).catch(() => null)
    if (!subscription) throw new Error('The app has no subscription')
    // A new address (the device's own token changed) replaces the old one, as a browser's renewed subscription does.
    const previous = read(ENDPOINT_KEY)
    const { device } = await server<{ device: string }>('POST', '/murmur/notifications/devices', {
      subscription,
      ...(previous && previous !== subscription.endpoint && { previous }),
      ...(phone && { phone }),
    })
    write(ENDPOINT_KEY, subscription.endpoint)
    return saveDevice(device)
  }
  const registration = await worker()
  const key = given?.key ?? (await server<{ key: string }>('GET', '/murmur/notifications')).key
  let subscription = await registration.pushManager.getSubscription()
  if (subscription && !madeFor(subscription, key)) {
    await subscription.unsubscribe().catch(() => {})
    subscription = null
  }
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) })
  const { device } = await server<{ device: string }>('POST', '/murmur/notifications/devices', { subscription: subscription.toJSON() })
  saveDevice(device)
}

async function signOff() {
  const { device } = useNotifications.getState()
  saveDevice(undefined)
  if (device) await server('DELETE', `/murmur/notifications/devices/${encodeURIComponent(device)}`).catch(() => {})
  if (support === 'app') write(ENDPOINT_KEY, undefined)
  if (support !== 'push') return
  const subscription = await (await worker()).pushManager.getSubscription().catch(() => null)
  await subscription?.unsubscribe().catch(() => {})
}

// ── Turning them on and off ─────────────────────────────────────────────────

/** Turn them on (asking the system, when it hasn't been) or off. Resolves whether they're on. */
export async function setNotifications(on: boolean) {
  if (!on) {
    saveChoice('off')
    await signOff()
    return false
  }
  if (support !== 'push' && support !== 'desktop' && support !== 'app') return false
  useNotifications.setState({ problem: undefined })
  // (The app has asked at first open; it asks here only if that somehow didn't happen, and never twice.)
  let permission = support === 'app' ? await askApp(true) : Notification.permission
  // Asked first, while the tap still counts: Safari won't ask after anything else is awaited.
  if (permission === 'default' && support !== 'app') permission = await Notification.requestPermission().catch(() => Notification.permission)
  useNotifications.setState({ permission })
  if (permission !== 'granted') {
    // Blocked: remembered as off, so Murmur doesn't offer again. The app never offers, and once
    // they're allowed in the device's Settings they come on by themselves (syncNotifications).
    if (support !== 'app') saveChoice('off')
    return false
  }
  try {
    await signUp()
  } catch (error) {
    useNotifications.setState({ problem: error instanceof Unreachable ? 'unreachable' : 'no-push' })
    return false
  }
  saveChoice('on')
  return true
}

let synced = false
let syncing: Promise<void> | null = null
let pendingResync = false

async function runSync() {
  watchChanges()
  // Ready before a tap needs it, so turning them on asks at once.
  if (support === 'push') void worker().catch(() => {})
  if (support === 'app') {
    useNotifications.setState({ permission: await askApp() })
    // On once the device allows them, without a word, unless they were turned off here.
    const { choice, permission } = useNotifications.getState()
    if (choice === undefined && permission === 'granted') {
      try {
        await signUp()
        if (useNotifications.getState().choice === undefined) saveChoice('on')
      } catch {
        // Murmur or the device can't just now: the next load or foreground tries again.
      }
      return
    }
  }
  if (!isOn()) return
  const { device } = useNotifications.getState()
  try {
    const which = `device=${encodeURIComponent(device ?? '')}${support === 'app' && phone ? `&phone=${phone}` : ''}`
    const status = await server<{ key: string; known: boolean }>('GET', `/murmur/notifications?${which}`)
    if (support === 'app') {
      const subscription = await native!.notifications!.subscribe(status.key).catch(() => null)
      const current = !!subscription && subscription.endpoint === read(ENDPOINT_KEY)
      if (!status.known || !current) await signUp({ key: status.key, subscription })
      return
    }
    const subscription = support === 'push' ? await (await worker()).pushManager.getSubscription() : null
    const current = support === 'desktop' ? device === DESKTOP : subscription && madeFor(subscription, status.key)
    if (!status.known || !current) await signUp({ key: status.key })
  } catch {
    // Murmur or the push service is away: the next load or foreground tries again.
  }
}

/**
 * On load: get ready, and make sure Murmur's server still knows this device
 * (its data may have been reset, or a push service said the subscription had
 * gone). Follows the permission when it's changed in the browser's settings.
 * Serialized so foreground re-checks never overlap an in-flight sync.
 */
export function syncNotifications(): Promise<void> {
  if (support !== 'push' && support !== 'desktop' && support !== 'app') return Promise.resolve()
  if (syncing) return syncing
  if (synced) return Promise.resolve()
  synced = true
  syncing = (async () => {
    try {
      do {
        pendingResync = false
        await runSync()
      } while (pendingResync)
    } finally {
      syncing = null
    }
  })()
  return syncing
}

function resync() {
  if (syncing) {
    pendingResync = true
    return
  }
  synced = false
  void syncNotifications()
}

let watching = false

/** Follows what changes outside the app: the permission, in the browser's settings, and the subscription, renewed by the worker. */
function watchChanges() {
  if (watching || (support !== 'push' && support !== 'app')) return
  watching = true
  if (support === 'app') {
    // The app says when the permission or push token may have changed (it's back in front, from Settings, or a token rotated).
    // Never return early while granted: cold-start retries, APNs/FCM token rotations, and post-410 recoveries self-heal here.
    window.addEventListener('murmur:notifications', () => {
      void askApp().then((permission) => {
        const current = useNotifications.getState().permission
        if (permission === current && permission !== 'granted') return
        useNotifications.setState({ permission })
        resync()
      })
    })
    return
  }
  navigator.serviceWorker.addEventListener('message', (event) => {
    const { type, device } = (event.data ?? {}) as { type?: unknown; device?: unknown }
    if (type === 'murmur:device' && typeof device === 'string' && isOn()) saveDevice(device)
  })
  const sync = () => {
    const permission = permissionNow()
    if (permission === useNotifications.getState().permission) return
    useNotifications.setState({ permission })
    if (isOn()) resync()
  }
  document.addEventListener('visibilitychange', sync)
  navigator.permissions
    ?.query({ name: 'notifications' })
    .then((status) => status.addEventListener('change', sync))
    .catch(() => {})
}
