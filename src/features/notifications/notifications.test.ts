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
let events: Map<string, () => void>

/** A page load: the app as given (none for a browser's), what this device remembers, and what Murmur knows. */
async function load({
  app,
  storage = {},
  known = true,
}: {
  app?: { permission: Permission; token?: string | null; answers?: Permission; id?: string }
  storage?: Record<string, string>
  known?: boolean
}) {
  vi.resetModules()
  sent = []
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
  })
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15' })
  vi.stubGlobal('document', { addEventListener() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  })
  let isKnown = known
  vi.stubGlobal('fetch', async (path: string, init: { method: string; body?: string }) => {
    sent.push({ method: init.method, path, body: init.body ? JSON.parse(init.body) : undefined })
    const reply = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
    if (init.method === 'GET') return reply({ key: KEY, known: isKnown, native: false })
    if (init.method === 'POST') return reply({ device: 'phone-1' })
    return reply({ ok: true })
  })
  const notifications = await import('./notifications')
  return { ...notifications, device, stored, setKnown: (next: boolean) => (isKnown = next) }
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
