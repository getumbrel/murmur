import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MurmurNative } from '@/lib/native'

// Notifications in Murmur's own app, through a stand-in bridge and a stand-in
// Murmur: on by themselves once the device allows them, off when turned off
// here, and signed up again when the device's address changes. Each test
// loads the module afresh, as each page load does.

type Permission = 'default' | 'granted' | 'denied'
const KEY = 'BMurmursPushKey'
const address = (token: string) => `https://push.example/apns/${token}/k1`
const keys = { p256dh: 'BDeviceKey', auth: 'secret' }

let sent: { method: string; path: string; body?: Record<string, unknown> }[]
/** Those of them that reach Murmur even if the page goes. */
let lasting: typeof sent
let events: Map<string, () => void>

/** A page load: the app as given (none for a browser's), what this device remembers, what Murmur knows, and the Hermes it has. */
async function load({
  app,
  storage = {},
  known = true,
  muted = {},
  servers = '',
}: {
  app?: { permission: Permission; token?: string | null; answers?: Permission; id?: string }
  storage?: Record<string, string>
  known?: boolean
  muted?: Record<string, string[]>
  servers?: string
}) {
  vi.resetModules()
  sent = []
  lasting = []
  events = new Map()
  const stored = new Map(Object.entries(storage))
  const device = app && {
    permission: app.permission,
    token: app.token,
    asked: 0,
    subscribed: [] as string[],
  }
  const bridge: MurmurNative | undefined = app && {
    platform: 'ios',
    version: '1.0',
    haptic() {},
    ...(app.id && { anywhere: { id: app.id } }),
    notifications: {
      permission: async () => device!.permission,
      request: async () => {
        device!.asked++
        if (device!.permission === 'default') device!.permission = app.answers ?? 'granted'
        return device!.permission
      },
      subscribe: async (key) => {
        device!.subscribed.push(key)
        return device!.token === null ? null : { endpoint: address(device!.token ?? 'aa'), keys }
      },
    },
  }
  vi.stubGlobal('window', {
    murmurNative: bridge,
    isSecureContext: true,
    addEventListener: (type: string, fn: () => void) => events.set(type, fn),
    removeEventListener: (type: string) => events.delete(type),
  })
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15' })
  vi.stubGlobal('document', { addEventListener() {}, cookie: servers && `murmur_servers=${servers}` })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  })
  let isKnown = known
  let isAway = false
  let answering: Promise<unknown> | undefined
  vi.stubGlobal('fetch', async (path: string, init: { method: string; body?: string; keepalive?: boolean }) => {
    const request = { method: init.method, path, body: init.body ? JSON.parse(init.body) : undefined }
    sent.push(request)
    if (init.keepalive) lasting.push(request)
    await answering
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    if (isAway) throw new TypeError('Failed to fetch')
    if (init.method === 'GET') return reply({ key: KEY, known: isKnown, native: false, ...(isKnown && { muted }) })
    if (init.method === 'POST') return reply({ device: 'phone-1', muted: request.body.muted ?? muted })
    if (init.method === 'PUT' && !isKnown) return reply({ error: 'not_found' }, 404)
    return reply({ ok: true })
  })
  const notifications = await import('./notifications')
  return {
    ...notifications,
    device,
    stored,
    setKnown: (next: boolean) => (isKnown = next),
    setAway: (next: boolean) => (isAway = next),
    /** Murmur takes its time: nothing's answered until this is. */
    setAnswering: (next: Promise<unknown>) => (answering = next),
  }
}

const signUps = () => sent.filter((s) => s.method === 'POST')
const settle = () => new Promise((done) => setTimeout(done, 0))

afterEach(() => vi.unstubAllGlobals())

describe('in Murmur’s own app', () => {
  it('signs up as a browser would, without a word, once the device allows them', async () => {
    const page = await load({ app: { permission: 'granted' } })
    expect(page.support).toBe('app')
    await page.syncNotifications()
    expect(page.device!.subscribed).toEqual([KEY])
    expect(signUps()).toEqual([{ method: 'POST', path: '/murmur/notifications/devices', body: { subscription: { endpoint: address('aa'), keys } } }])
    expect(page.useNotifications.getState()).toMatchObject({ choice: 'on', permission: 'granted', device: 'phone-1' })
    expect(page.isOn()).toBe(true)
    expect(page.stored.get('murmur:notifications')).toBe('on')
    // The app asks at first open: Murmur never offers in its place.
    expect(page.shouldOffer()).toBe(false)
  })

  it('offers nothing before the device has asked, and comes on when it’s allowed', async () => {
    const page = await load({ app: { permission: 'default' } })
    await page.syncNotifications()
    expect(sent).toEqual([])
    expect(page.useNotifications.getState()).toMatchObject({ choice: undefined, permission: 'default' })
    expect(page.shouldOffer()).toBe(false)
    expect(page.device!.asked).toBe(0)
    // The app's question is answered; the app says the permission may have changed.
    page.device!.permission = 'granted'
    events.get('murmur:notifications')!()
    await vi.waitFor(() => expect(page.isOn()).toBe(true))
    expect(signUps()).toHaveLength(1)
  })

  it('stays off when it was turned off here, allowed or not', async () => {
    const page = await load({ app: { permission: 'granted' }, storage: { 'murmur:notifications': 'off' } })
    await page.syncNotifications()
    expect(sent).toEqual([])
    expect(page.isOn()).toBe(false)
    expect(await page.setNotifications(true)).toBe(true)
    expect(page.useNotifications.getState().choice).toBe('on')
  })

  it('can’t ask again once the device said no, and comes on when it’s allowed in Settings', async () => {
    const page = await load({ app: { permission: 'denied' } })
    await page.syncNotifications()
    expect(await page.setNotifications(true)).toBe(false)
    expect(page.device!.asked).toBe(1)
    expect(sent).toEqual([])
    expect(page.useNotifications.getState()).toMatchObject({ choice: undefined, permission: 'denied' })
    page.device!.permission = 'granted'
    events.get('murmur:notifications')!()
    await vi.waitFor(() => expect(page.isOn()).toBe(true))
  })

  it('asks, when turned on, if the device somehow hasn’t', async () => {
    const page = await load({ app: { permission: 'default', answers: 'granted' } })
    expect(await page.setNotifications(true)).toBe(true)
    expect(page.device!.asked).toBe(1)
    expect(signUps()).toHaveLength(1)
  })

  it('signs up again in place of the old address when the device’s has changed', async () => {
    const storage = { 'murmur:notifications': 'on', 'murmur:notifications-device': 'phone-0', 'murmur:notifications-endpoint': address('aa') }
    let page = await load({ app: { permission: 'granted', token: 'aa' }, storage })
    await page.syncNotifications()
    expect(sent.map((s) => s.method)).toEqual(['GET'])
    expect(sent[0].path).toBe('/murmur/notifications?device=phone-0')

    page = await load({ app: { permission: 'granted', token: 'bb' }, storage })
    await page.syncNotifications()
    expect(signUps()).toEqual([
      { method: 'POST', path: '/murmur/notifications/devices', body: { subscription: { endpoint: address('bb'), keys }, previous: address('aa') } },
    ])
    // Reuses the key and subscription already fetched during sync: no duplicate GET or subscribe().
    expect(sent.filter((s) => s.method === 'GET')).toHaveLength(1)
    expect(page.device!.subscribed).toEqual([KEY])
    expect(page.stored.get('murmur:notifications-endpoint')).toBe(address('bb'))
    expect(page.useNotifications.getState().device).toBe('phone-1')
  })

  it('signs up again when Murmur has forgotten the device', async () => {
    const storage = { 'murmur:notifications': 'on', 'murmur:notifications-device': 'phone-0', 'murmur:notifications-endpoint': address('aa') }
    const page = await load({ app: { permission: 'granted', token: 'aa' }, storage, known: false })
    await page.syncNotifications()
    expect(signUps()).toEqual([{ method: 'POST', path: '/murmur/notifications/devices', body: { subscription: { endpoint: address('aa'), keys } } }])
    expect(sent.filter((s) => s.method === 'GET')).toHaveLength(1)
    expect(page.device!.subscribed).toEqual([KEY])
  })

  it('says which of Murmur’s phones it is, so one forgotten there hears nothing more', async () => {
    const id = 'AB'.repeat(32)
    const page = await load({ app: { permission: 'granted', id } })
    await page.syncNotifications()
    expect(signUps()[0].body).toMatchObject({ phone: 'ab'.repeat(32) })

    // Signed up before it said so: Murmur, asked about the two together, doesn't know it, and is told once.
    const storage = { 'murmur:notifications': 'on', 'murmur:notifications-device': 'phone-0', 'murmur:notifications-endpoint': address('aa') }
    const again = await load({ app: { permission: 'granted', token: 'aa', id }, storage, known: false })
    await again.syncNotifications()
    expect(sent[0].path).toBe(`/murmur/notifications?device=phone-0&phone=${'ab'.repeat(32)}`)
    expect(signUps()).toHaveLength(1)
  })

  it('self-heals cold-start failure, token rotation, and post-410 loss on foreground while granted', async () => {
    // 1. Cold start: granted, but APNs/FCM token wasn't ready yet.
    const page = await load({ app: { permission: 'granted', token: null } })
    await page.syncNotifications()
    expect(page.isOn()).toBe(false)
    expect(signUps()).toEqual([])

    // Token arrives and app comes to foreground (permission is still 'granted').
    page.device!.token = 'aa'
    events.get('murmur:notifications')!()
    await vi.waitFor(() => expect(page.isOn()).toBe(true))
    expect(signUps()).toHaveLength(1)

    // 2. Token rotates while granted: foreground event re-registers with previous endpoint, no duplicate calls.
    page.device!.token = 'bb'
    const getsBefore = sent.filter((s) => s.method === 'GET').length
    const subsBefore = page.device!.subscribed.length
    events.get('murmur:notifications')!()
    await vi.waitFor(() => expect(page.stored.get('murmur:notifications-endpoint')).toBe(address('bb')))
    expect(signUps().at(-1)?.body).toEqual({ subscription: { endpoint: address('bb'), keys }, previous: address('aa') })
    expect(sent.filter((s) => s.method === 'GET').length - getsBefore).toBe(1)
    expect(page.device!.subscribed.length - subsBefore).toBe(1)

    // 3. Server forgot device (e.g. post-410): foreground event re-registers.
    page.setKnown(false)
    const signUpsBefore = signUps().length
    events.get('murmur:notifications')!()
    await vi.waitFor(() => expect(signUps().length).toBe(signUpsBefore + 1))
  })

  it('serializes overlapping syncs when foreground fires mid-sync, and respects user opt-out while granted', async () => {
    const page = await load({ app: { permission: 'granted', token: 'aa' }, storage: { 'murmur:notifications': 'off' } })
    await page.syncNotifications()
    events.get('murmur:notifications')!()
    await settle()
    expect(sent).toEqual([])
    expect(page.isOn()).toBe(false)

    // Concurrent syncNotifications calls share the in-flight lock.
    const fresh = await load({ app: { permission: 'granted', token: 'aa' } })
    await Promise.all([fresh.syncNotifications(), fresh.syncNotifications()])
    expect(signUps()).toHaveLength(1)
  })

  it('says so when the device can’t get an address, and tries again on the next load', async () => {
    let page = await load({ app: { permission: 'granted', token: null } })
    await page.syncNotifications()
    // Quietly: nobody asked for them yet.
    expect(page.useNotifications.getState().problem).toBeUndefined()
    expect(await page.setNotifications(true)).toBe(false)
    expect(page.useNotifications.getState()).toMatchObject({ choice: undefined, problem: 'no-push' })
    expect(signUps()).toEqual([])
    page = await load({ app: { permission: 'granted' } })
    await page.syncNotifications()
    expect(page.isOn()).toBe(true)
  })

  it('turns off: Murmur forgets the device, and so does the page', async () => {
    const page = await load({ app: { permission: 'granted' } })
    await page.syncNotifications()
    expect(await page.setNotifications(false)).toBe(false)
    expect(sent.at(-1)).toMatchObject({ method: 'DELETE', path: '/murmur/notifications/devices/phone-1' })
    expect(page.stored.get('murmur:notifications')).toBe('off')
    expect(page.stored.has('murmur:notifications-endpoint')).toBe(false)
    await settle()
    expect(page.isOn()).toBe(false)
  })
})

describe('the agents left out here', () => {
  const app = { permission: 'granted' as const }
  const on = { 'murmur:notifications': 'on', 'murmur:notifications-device': 'phone-1', 'murmur:notifications-endpoint': address('aa') }
  const told = () => sent.filter((s) => s.method === 'PUT').map((s) => s.body)
  /** A page that has loaded and found everything as it was. */
  const loaded = async (options: Omit<Parameters<typeof load>[0], 'app'>) => {
    const page = await load({ app, storage: on, servers: 'env', ...options })
    await page.syncNotifications()
    sent = []
    return page
  }

  it('are remembered on this device, and told to Murmur by the names each Hermes has for its own', async () => {
    const page = await loaded({ servers: 'env.k3f9' })
    expect(await page.setNotificationsFrom('atlas', false)).toBe(true)
    expect(await page.setNotificationsFrom('k3f9~atlas', false)).toBe(true)
    expect(sent.map((s) => `${s.method} ${s.path}`)).toEqual(Array(2).fill('PUT /murmur/notifications/devices/phone-1'))
    expect(told()).toEqual([{ muted: { env: ['atlas'] } }, { muted: { env: ['atlas'], k3f9: ['atlas'] } }])
    const muted = { atlas: true, 'k3f9~atlas': true }
    expect(page.useNotifications.getState().muted).toEqual(muted)

    const later = await loaded({ storage: Object.fromEntries(page.stored), servers: 'env.k3f9' })
    expect(later.useNotifications.getState().muted).toEqual(muted)
    expect(await later.setNotificationsFrom('atlas', true)).toBe(true)
    expect(told()).toEqual([{ muted: { k3f9: ['atlas'] } }])
    expect(later.useNotifications.getState().muted).toEqual({ 'k3f9~atlas': true })
  })

  it('are said as it signs up, and to nobody while they’re off', async () => {
    const page = await loaded({ storage: { 'murmur:notifications': 'off' } })
    expect(await page.setNotificationsFrom('atlas', false)).toBe(true)
    expect(sent).toEqual([])
    await page.setNotifications(true)
    expect(signUps().map((s) => s.body?.muted)).toEqual([{ env: ['atlas'] }])
  })

  it('are back as they were when Murmur can’t be told', async () => {
    const page = await loaded({})
    await page.setNotificationsFrom('atlas', false)
    page.setAway(true)
    const changed = page.setNotificationsFrom('juno', false)
    // Shown at once: it’s put back only once it’s known not to have worked.
    expect(page.useNotifications.getState().muted).toEqual({ atlas: true, juno: true })
    expect(await changed).toBe(false)
    expect(page.useNotifications.getState().muted).toEqual({ atlas: true })
    expect(JSON.parse(page.stored.get('murmur:notifications-muted')!)).toEqual({ atlas: true })
  })

  it('are told one change after another, so Murmur has the last word', async () => {
    const page = await loaded({})
    const changes = [page.setNotificationsFrom('atlas', false), page.setNotificationsFrom('juno', false), page.setNotificationsFrom('atlas', true)]
    expect(told()).toHaveLength(1)
    expect(await Promise.all(changes)).toEqual([true, true, true])
    expect(told()).toEqual([{ muted: { env: ['atlas'] } }, { muted: { env: ['juno'] } }])
    expect(page.useNotifications.getState().muted).toEqual({ juno: true })
  })

  it('are told to the last word, and stay as chosen, when the page is closed before Murmur has answered', async () => {
    const page = await loaded({})
    let cutOff = (_: Error) => {}
    page.setAnswering(new Promise((_, fail) => (cutOff = fail)))
    void page.setNotificationsFrom('atlas', false)
    void page.setNotificationsFrom('juno', false)
    expect(told()).toEqual([{ muted: { env: ['atlas'] } }])

    // Closing: what it asked is cut off, as far as it can see, and it runs no more timers.
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    events.get('pagehide')!()
    cutOff(new TypeError('Failed to fetch'))
    await new Promise((done) => setImmediate(done))
    vi.useRealTimers()
    expect(told()).toEqual([{ muted: { env: ['atlas'] } }, { muted: { env: ['atlas', 'juno'] } }])
    expect(lasting).toEqual(sent)
    expect(JSON.parse(page.stored.get('murmur:notifications-muted')!)).toEqual({ atlas: true, juno: true })
  })

  it('are told again on the next load, when a change never reached Murmur', async () => {
    const storage = { ...on, 'murmur:notifications-muted': JSON.stringify({ atlas: true }) }
    const page = await load({ app, storage, servers: 'env' })
    await page.syncNotifications()
    expect(told()).toEqual([{ muted: { env: ['atlas'] } }])
    const same = await load({ app, storage, servers: 'env', muted: { env: ['atlas'] } })
    await same.syncNotifications()
    expect(told()).toEqual([])
    // Until the page knows which Hermes there are, it can't say whose they are, and leaves Murmur as it is.
    const early = await load({ app, storage, muted: { env: ['atlas'] } })
    await early.syncNotifications()
    expect(sent.map((s) => s.method)).toEqual(['GET'])
  })

  it('are as Murmur has them where nobody ever was, as in an app that was installed again', async () => {
    const muted = { gone: ['wren'], env: ['atlas'], k3f9: ['atlas'] }
    const page = await load({ app, servers: 'env.k3f9', known: false, muted })
    await page.syncNotifications()
    expect(signUps().map((s) => s.body)).toEqual([{ subscription: { endpoint: address('aa'), keys } }])
    expect(page.useNotifications.getState().muted).toEqual({ atlas: true, 'k3f9~atlas': true })
    // Kept here too from then on, and a Hermes that’s gone takes its own along.
    const later = await load({ app, storage: Object.fromEntries(page.stored), servers: 'env.k3f9', muted })
    expect(later.useNotifications.getState().muted).toEqual({ atlas: true, 'k3f9~atlas': true })
    await later.syncNotifications()
    expect(told()).toEqual([{ muted: { env: ['atlas'], k3f9: ['atlas'] } }])

    // Everyone switched back on is a choice as well.
    await later.setNotificationsFrom('atlas', true)
    await later.setNotificationsFrom('k3f9~atlas', true)
    const again = await load({ app, storage: Object.fromEntries(later.stored), servers: 'env.k3f9', known: false, muted })
    await again.syncNotifications()
    expect(signUps().map((s) => s.body?.muted)).toEqual([{}])
    expect(again.useNotifications.getState().muted).toEqual({})
  })

  it('go along when Murmur has forgotten the device, unless they’ve been turned off meanwhile', async () => {
    const page = await loaded({})
    page.setKnown(false)
    expect(await page.setNotificationsFrom('atlas', false)).toBe(true)
    expect(signUps().map((s) => s.body?.muted)).toEqual([{ env: ['atlas'] }])

    const changed = page.setNotificationsFrom('juno', false)
    await page.setNotifications(false)
    expect(await changed).toBe(true)
    expect(signUps()).toHaveLength(1)
    expect(page.useNotifications.getState().device).toBeUndefined()
  })

  it('lose one that’s gone, so another made under its name is heard', async () => {
    const page = await loaded({ storage: { ...on, 'murmur:notifications-muted': JSON.stringify({ atlas: true, juno: true }) } })
    page.forgetNotificationsFrom('atlas')
    page.forgetNotificationsFrom('marlow')
    expect(page.useNotifications.getState().muted).toEqual({ juno: true })
    await settle()
    expect(told()).toEqual([{ muted: { env: ['juno'] } }])
  })
})

describe('without the app’s notifications', () => {
  it('is as before: a browser pushes, the desktop app shows them itself, and an app that can’t has none', async () => {
    await load({})
    const supportWith = async (window: Record<string, unknown>, navigator: Record<string, unknown> = {}) => {
      vi.stubGlobal('window', { isSecureContext: true, ...window })
      vi.stubGlobal('Notification', { permission: 'default' })
      vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)', ...navigator })
      vi.resetModules()
      return import('./notifications')
    }
    expect((await supportWith({ PushManager: {}, Notification: {} }, { serviceWorker: {} })).support).toBe('push')
    expect((await supportWith({ murmurDesktop: { platform: 'darwin' } })).support).toBe('desktop')
    expect((await supportWith({})).support).toBe('home-screen')
    const older = await supportWith({ murmurNative: { platform: 'ios', version: '0.9', haptic() {} } })
    expect(older.support).toBe('none')
    await older.syncNotifications()
    expect(await older.setNotifications(true)).toBe(false)
    expect(sent).toEqual([])
  })
})
