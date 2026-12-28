import { createDecipheriv, createECDH } from 'node:crypto'
import http from 'node:http'
import type net from 'node:net'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Note } from '../shared/notes.ts'
import { startServer } from './app.ts'
import { createAskAgain } from './ask-again.ts'
import type { NotifyOptions } from './notifications.ts'
import { createWatcher } from './watch.ts'
import { readOnlyApprovals } from '../shared/live-fixtures.ts'
import { questionTag, liveAsk, type LiveSelection } from '../shared/live.ts'
import { addTarget, removeTarget, useEnv } from './config.ts'
import { firstTarget, instance, reload } from './connection.ts'
import { handleWrist, stopWrist } from './wrist.ts'
import { createNotifications, pushAddress, sendState, TAB_TTL_MS, type ActivityState, type NativeNote } from './notifications.ts'
import type { Moment } from './watch.ts'
import { generateVapidKeys, type PushResult, type Subscription } from './web-push.ts'

// The API the app uses, through a real HTTP server, with Hermes watched and
// pushes sent by stand-ins: who hears what, and when.

const note: Note = { title: 'Atlas', body: 'Booked.', tag: 'murmur:chat:c1', href: '/chat/atlas/c1', from: ['atlas'] }
const ask: Note = { title: 'Atlas', body: 'Needs your OK', tag: 'murmur:chat:c2', href: '/chat/atlas/c2', from: ['atlas'] }

/** A browser's push key: a point on P-256. */
const pushKey = (() => {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  return ecdh.getPublicKey('base64url')
})()

const subscription = (n: number): Subscription => ({
  endpoint: `https://push.example/send/device-${n}`,
  keys: { p256dh: pushKey, auth: Buffer.alloc(16, n).toString('base64url') },
})

let dir: string
let server: http.Server
let base: string
let stop: () => void
let tell: ((moment: Moment, turn?: string) => void) | undefined
const from = new Map<string, (moment: Moment, turn?: string) => void>()
let watching: number
let pushes: { endpoint: string; payload: Record<string, any>; urgency: string; ttl: number }[]
let shown: NativeNote[]
let updates: { address: string; state: ActivityState; rev?: number; q?: string; sealed?: string; until?: number }[]
let retry: ReturnType<typeof createNotifications>['retry']
let forgetPhone: ReturnType<typeof createNotifications>['forgetPhone']
let answer: (endpoint: string) => PushResult | Promise<PushResult>

async function start({ native = false, approvals, identity, selection, connect }: {
  connect?: NotifyOptions['watch']
  selection?: ReturnType<typeof createWatcher>['selection']
  identity?: ReturnType<typeof createWatcher>['identity']
  native?: boolean
  approvals?: (hermes: string) => ReturnType<typeof createWatcher>['answer']
} = {}) {
  const notifications = createNotifications({
    file: () => join(dir, 'notifications.json'),
    notify: native ? (n) => void shown.push(n) : undefined,
    watch: connect ?? ((_hermes, onMoment) => {
      watching++
      from.set(_hermes.target.id, onMoment)
      tell = onMoment
      return {
        selection,
        identity: identity ?? (async () => ({ agent: { id: 'atlas', name: 'Atlas', hue: 28, seed: 'atlas' }, title: 'Trip', since: 5000 })),
        answer: approvals?.(_hermes.target.id) ?? (async () => 'accepted'),
        stop: () => {
          watching--
          tell = undefined
        },
      }
    }),
    push: async (sub, payload, _keys, options) => {
      pushes.push({ endpoint: sub.endpoint, payload: JSON.parse(payload), urgency: options.urgency, ttl: options.ttl })
      return answer(sub.endpoint)
    },
    update: async (address, state, _keys, extra) => {
      updates.push({ address, state, ...extra })
      return answer(address)
    },
  })
  ;({ retry, forgetPhone } = notifications)
  server = http.createServer(async (req, res) => {
    if (req.url === '/murmur/wrist') return handleWrist(req, res)
    if (!(await notifications.handle(req, res, new URL(req.url!, 'http://x').pathname))) res.writeHead(404).end()
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
  stop = () => {
    notifications.stop()
    server.close()
  }
}

const post = (path: string, body: unknown) =>
  fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://umbrel.local' }, body: JSON.stringify(body) })
const register = async (n: number) => ((await (await post('/murmur/notifications/devices', { subscription: subscription(n) })).json()) as { device: string }).device
/** The agents a device leaves out: each Hermes's, by profile. */
const mute = (device: string, muted: unknown) =>
  fetch(`${base}/murmur/notifications/devices/${device}`, { method: 'PUT', headers: { 'content-type': 'application/json', origin: 'https://umbrel.local' }, body: JSON.stringify({ muted }) })
const beat = (tab: string, body: Record<string, unknown>) => post('/murmur/presence', { tab, hermes: 'env', ...body })
const settle = () => new Promise((done) => setTimeout(done, 10))
const to = () => pushes.map((p) => p.endpoint.split('/').pop())

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'murmur-notify-'))
  useEnv({ DATA_DIR: dir, HERMES_URL: 'http://hermes.test:9119' })
  reload()
  from.clear()
  watching = 0
  pushes = []
  shown = []
  updates = []
  answer = () => ({ status: 201, gone: false })
})

afterEach(() => {
  stop()
  useEnv(process.env)
  rmSync(dir, { recursive: true, force: true })
})

describe('devices', () => {
  it('watches Hermes only while a device wants telling', async () => {
    await start()
    expect(watching).toBe(0)
    const id = await register(1)
    expect(watching).toBe(1)
    const known = await (await fetch(`${base}/murmur/notifications?device=${id}`)).json()
    expect(known).toMatchObject({ known: true, native: false, key: expect.stringMatching(/^[A-Za-z0-9_-]{87}$/) })
    await fetch(`${base}/murmur/notifications/devices/${id}`, { method: 'DELETE' })
    expect(watching).toBe(0)
    expect(await (await fetch(`${base}/murmur/notifications?device=${id}`)).json()).toMatchObject({ known: false })
  })

  it('keeps its push key and devices, owner-only, across restarts', async () => {
    await start()
    const { key } = (await (await fetch(`${base}/murmur/notifications`)).json()) as { key: string }
    const id = await register(1)
    stop()
    await start()
    expect(await (await fetch(`${base}/murmur/notifications?device=${id}`)).json()).toMatchObject({ key, known: true })
    expect(watching).toBe(1)
    // Windows keeps no owner-only permissions for a file, only whether it's read-only.
    if (process.platform !== 'win32') expect(statSync(join(dir, 'notifications.json')).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(join(dir, 'notifications.json'), 'utf8')).devices[0]).toMatchObject({ id, origin: 'https://umbrel.local' })
  })

  it('moves devices it can’t read aside, whole, before it keeps new ones', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const damaged = '{"devices": [{"id": "a pho'
    writeFileSync(join(dir, 'notifications.json'), damaged)
    await start()
    const id = await register(1)
    expect(JSON.parse(readFileSync(join(dir, 'notifications.json'), 'utf8')).devices).toMatchObject([{ id }])
    const aside = readdirSync(dir).filter((name) => name.startsWith('notifications.json.unreadable-'))
    expect(aside.map((name) => readFileSync(join(dir, name), 'utf8'))).toEqual([damaged])
    warn.mockRestore()
  })

  it('takes only a subscription a browser could have made', async () => {
    await start()
    const offCurve = { p256dh: Buffer.alloc(65, 4).toString('base64url'), auth: subscription(1).keys.auth }
    const bad = [
      {},
      { ...subscription(1), endpoint: 'http://push.example/x' },
      { ...subscription(1), keys: { p256dh: 'short', auth: 'x' } },
      { ...subscription(1), keys: offCurve },
      { ...subscription(1), endpoint: 'https://user:pass@push.example/x' },
      { ...subscription(1), endpoint: 'https://127.0.0.1/x' },
      { ...subscription(1), endpoint: 'https://localhost/x' },
      { ...subscription(1), endpoint: 'https://[::1]/x' },
      { ...subscription(1), endpoint: 'https://0.0.0.0/x' },
      { ...subscription(1), endpoint: 'https://10.0.0.1/x' },
      { ...subscription(1), endpoint: 'https://172.16.0.1/x' },
      { ...subscription(1), endpoint: 'https://192.168.1.1/x' },
      { ...subscription(1), endpoint: 'https://169.254.169.254/latest/meta-data/' },
      { ...subscription(1), endpoint: 'https://[fd00::1]/x' },
      { ...subscription(1), endpoint: 'https://[fe80::1]/x' },
      { ...subscription(1), endpoint: 'https://[::ffff:127.0.0.1]/x' },
      { ...subscription(1), endpoint: 'https://intranet/x' },
    ]
    for (const subscription of bad) expect((await post('/murmur/notifications/devices', { subscription })).status).toBe(422)
    expect(pushAddress('https://push.example/send/ok')).toBe('https://push.example/send/ok')
    expect((await post('/murmur/notifications/devices', { native: true })).status).toBe(404)
  })

  it('takes a renewed subscription in place of the one it replaces', async () => {
    await start()
    const old = await register(1)
    const renewed = await post('/murmur/notifications/devices', { subscription: subscription(2), previous: subscription(1).endpoint })
    const { device } = (await renewed.json()) as { device: string }
    expect(device).not.toBe(old)
    expect(await (await fetch(`${base}/murmur/notifications?device=${old}`)).json()).toMatchObject({ known: false })
    tell!({ kind: 'note', note })
    expect(to()).toEqual(['device-2'])
  })

  describe('a phone, whose address says which of its keys a note is for', () => {
    const TOKEN = 'a1'.repeat(32)
    const PHONE = 'c3'.repeat(32)
    const known = async (device: string, phone = '') =>
      ((await (await fetch(`${base}/murmur/notifications?device=${device}${phone && `&phone=${phone}`}`)).json()) as { known: boolean }).known
    const signUp = async (path: string, more?: { phone?: string; previous?: string }) =>
      ((await (await post('/murmur/notifications/devices', {
        subscription: { ...subscription(1), endpoint: `https://push.example${path}` },
        ...more,
      })).json()) as { device: string }).device
    const told = () => pushes.map((p) => new URL(p.endpoint).pathname)

    it('is told once when it left Murmur and came back, with new keys and nothing to say of the old', async () => {
      await start()
      const old = await signUp(`/apns/${TOKEN}/before`)
      await signUp(`/apns/${TOKEN.toUpperCase()}/after`)
      tell!({ kind: 'note', note })
      tell!({ kind: 'note', note: { ...note, title: 'Morning news', body: 'Three stories today.' } })
      expect(told()).toEqual(Array(2).fill(`/apns/${TOKEN.toUpperCase()}/after`))
      expect(await known(old)).toBe(false)

      pushes = []
      await signUp(`/fcm/${'Aa:-'.repeat(40)}/before`)
      await signUp(`/fcm/${'Aa:-'.repeat(40)}/after`)
      tell!({ kind: 'note', note })
      expect(told()).toEqual([`/apns/${TOKEN.toUpperCase()}/after`, `/fcm/${'Aa:-'.repeat(40)}/after`])
    })

    it('is told once from the next start on, where it had signed up twice', async () => {
      await start()
      await signUp(`/apns/${TOKEN}/after`)
      stop()
      const file = join(dir, 'notifications.json')
      const kept = JSON.parse(readFileSync(file, 'utf8')) as { devices: { id: string; endpoint: string; since: number }[] }
      const [after] = kept.devices
      kept.devices = [after, { ...after, id: 'before', endpoint: after.endpoint.replace('after', 'before'), since: after.since - 1000 }]
      writeFileSync(file, JSON.stringify(kept))
      await start()
      tell!({ kind: 'note', note })
      expect(told()).toEqual([`/apns/${TOKEN}/after`])
    })

    it('is another phone with another token, another forwarder, or a browser’s own address', async () => {
      await start()
      const paths = [`/apns/${TOKEN}/k`, `/apns/${'b2'.repeat(32)}/k`, `/fcm/send/${'x'.repeat(80)}/1`, `/fcm/send/${'x'.repeat(80)}/2`]
      for (const path of paths) await signUp(path)
      await post('/murmur/notifications/devices', { subscription: { ...subscription(1), endpoint: `https://other.example/apns/${TOKEN}/k2` } })
      tell!({ kind: 'note', note })
      expect(told()).toEqual([...paths, `/apns/${TOKEN}/k2`])
    })

    it('says once which of Murmur’s phones it is, and is told nothing more when Murmur forgets it', async () => {
      await start()
      const device = await signUp(`/apns/${TOKEN}/k`)
      await register(2)
      // From before it said so: asked about the two together, it isn't known, and signs up once more.
      expect(await known(device)).toBe(true)
      expect(await known(device, PHONE)).toBe(false)
      expect(await signUp(`/apns/${TOKEN}/k`, { phone: PHONE.toUpperCase() })).toBe(device)
      expect(await known(device, PHONE)).toBe(true)
      // A new address, for the same phone: a page from before all this wouldn't say, and it's still the one.
      const moved = await signUp(`/apns/${'b2'.repeat(32)}/k`, { phone: PHONE })
      expect(await known(device)).toBe(false)
      await signUp(`/apns/${'b2'.repeat(32)}/k`)
      expect(await known(moved, PHONE)).toBe(true)

      forgetPhone('d4'.repeat(32))
      expect(await known(moved)).toBe(true)
      forgetPhone(PHONE)
      expect(await known(moved)).toBe(false)
      tell!({ kind: 'note', note })
      expect(to()).toEqual(['device-2'])
    })
  })

  it('makes room by letting go of the device signed up longest ago', async () => {
    await start()
    const first = await register(1)
    for (let n = 2; n <= 25; n++) await register(n)
    expect(await (await fetch(`${base}/murmur/notifications?device=${first}`)).json()).toMatchObject({ known: false })
    tell!({ kind: 'note', note })
    expect(pushes).toHaveLength(24)
  })

  it('forgets a device its push service says is gone', async () => {
    await start()
    const id = await register(1)
    answer = () => ({ status: 410, gone: true })
    tell!({ kind: 'note', note })
    await settle()
    expect(await (await fetch(`${base}/murmur/notifications?device=${id}`)).json()).toMatchObject({ known: false })
    expect(watching).toBe(0)
  })

  it('forgets a device whose push service turns Murmur’s key away, but not one that’s just busy', async () => {
    await start()
    const id = await register(1)
    answer = () => ({ status: 429, gone: false })
    for (let i = 0; i < 3; i++) tell!({ kind: 'note', note })
    await settle()
    expect(await (await fetch(`${base}/murmur/notifications?device=${id}`)).json()).toMatchObject({ known: true })
    answer = () => ({ status: 403, gone: false })
    for (let i = 0; i < 3; i++) tell!({ kind: 'note', note })
    await settle()
    expect(await (await fetch(`${base}/murmur/notifications?device=${id}`)).json()).toMatchObject({ known: false })
  })

  it('changes nothing once stopped, even as pushes it sent come back', async () => {
    await start()
    const id = await register(1)
    let gone!: (result: PushResult) => void
    const pending = new Promise<PushResult>((done) => (gone = done))
    answer = () => pending as unknown as PushResult
    tell!({ kind: 'note', note })
    stop()
    gone({ status: 410, gone: true })
    await settle()
    await start()
    expect(await (await fetch(`${base}/murmur/notifications?device=${id}`)).json()).toMatchObject({ known: true })
    expect(watching).toBe(1)
  })
})

describe('who hears a note', () => {
  it('counts only the chat on the wrist, until seven seconds after its last read', async () => {
    const other = addTarget({ url: 'https://other.invalid' }).id
    reload()
    await start()
    await register(1)
    await register(2)
    const target = instance(firstTarget())
    const clock = vi.spyOn(Date, 'now')
    const peek = vi.spyOn(target, 'peek').mockImplementation(async ([[method]]) =>
      [method === 'profiles.list' ? { profiles: [{ name: 'atlas', is_default: true }] } : { sessions: [] }])
    const read = vi.spyOn(target, 'read').mockImplementation(async <T>(path: string) =>
      (path.includes('/messages?') ? { messages: [{ role: 'assistant', content: 'Here.' }] }
        : { sessions: [{ id: 'c1' }, { id: 'c2' }] }) as T)
    const view = (only: string) => post('/murmur/wrist', { wrist: 'one', hermes: 'env', profile: 'atlas', only })
    const speak = (message = note, on = 'env') => from.get(on)!({ kind: 'note', note: message })
    try {
      const now = Date.now()
      clock.mockReturnValue(now)
      expect((await view('c1')).status).toBe(200)
      speak()
      expect(to()).toEqual([])
      speak(ask)
      speak({ ...note, href: '/chat/other/c1' })
      speak(note, other)
      expect(to()).toEqual(['device-1', 'device-2', 'device-1', 'device-2', 'device-1', 'device-2'])
      pushes.length = 0
      clock.mockReturnValue(now + 4000)
      await view('c1')
      clock.mockReturnValue(now + 8000)
      speak()
      expect(to()).toEqual([])
      await view('c2')
      speak()
      speak(ask)
      expect(to()).toEqual(['device-1', 'device-2'])
      clock.mockReturnValue(now + 15_000)
      speak(ask)
      expect(to()).toHaveLength(4)
    } finally {
      stopWrist()
      read.mockRestore()
      peek.mockRestore()
      clock.mockRestore()
    }
  })

  it('every device, when the person isn’t in Murmur anywhere', async () => {
    await start()
    await register(1)
    await register(2)
    tell!({ kind: 'note', note })
    expect(to()).toEqual(['device-1', 'device-2'])
    expect(pushes[0]).toMatchObject({
      payload: {
        notification: {
          title: 'Atlas',
          body: 'Booked.',
          tag: 'murmur:chat:c1',
          timestamp: expect.any(Number),
          navigate: 'https://umbrel.local/chat/atlas/c1?hermes=env',
          data: { id: expect.stringMatching(/^[A-Za-z0-9_-]{12}$/), href: '/chat/atlas/c1', hermes: 'env' },
        },
      },
    })
    expect(pushes[1].payload.notification.data.id).not.toBe(pushes[0].payload.notification.data.id)
    // Not Safari's declarative form: one Safari shows by itself loads its link when tapped, Murmur open or not.
    expect(pushes[0].payload).not.toHaveProperty('web_push')
  })

  it('only the device they’re using, while they’re using one', async () => {
    await start()
    const phone = await register(1)
    const laptop = await register(2)
    await beat('t1', { device: laptop, active: true, viewing: 'murmur:chat:other' })
    await beat('t2', { device: phone, active: false })
    tell!({ kind: 'note', note })
    expect(to()).toEqual(['device-2'])
  })

  it('nobody, when they’re looking at that chat', async () => {
    await start()
    const phone = await register(1)
    await beat('t1', { device: phone, active: true, viewing: 'murmur:chat:c1' })
    tell!({ kind: 'note', note })
    expect(pushes).toEqual([])
  })

  it('nobody, when they’re active where notifications are off: they’ll see it there', async () => {
    await start()
    await register(1)
    await beat('t1', { active: true })
    tell!({ kind: 'note', note })
    expect(pushes).toEqual([])
  })

  it('the device they’re at, though not in Murmur there, and the others once they’ve gone', async () => {
    await start()
    const phone = await register(1)
    const laptop = await register(2)
    // Another app in front on the laptop, Murmur touched a minute ago.
    await beat('t1', { device: laptop, active: false, here: true, viewing: 'murmur:chat:c1' })
    await beat('t2', { device: phone, active: false, here: false })
    tell!({ kind: 'note', note: { ...note, body: 'First.' } })
    tell!({ kind: 'note', note })
    tell!({ kind: 'note', note: { ...note, tag: 'murmur:chat:c3', href: '/chat/atlas/c3' } })
    expect(to()).toEqual(['device-2', 'device-2', 'device-2'])
    await beat('t1', { device: laptop, active: false, here: true })
    expect(pushes).toHaveLength(3)
    // Two minutes on: gone. The phone hears what's still not looked at, the newest for each chat.
    await beat('t1', { device: laptop, active: false, here: false })
    expect(to().slice(3)).toEqual(['device-1', 'device-1'])
    expect(pushes.slice(3).map((p) => p.payload.notification.body)).toEqual(['Booked.', 'Booked.'])
    expect(pushes.slice(3).map((p) => p.payload.notification.tag)).toEqual(['murmur:chat:c1', 'murmur:chat:c3'])
    // Once.
    await beat('t1', { device: laptop, active: false, here: true })
    await beat('t1', { device: laptop, active: false, here: false })
    expect(pushes).toHaveLength(5)
  })

  it('not the others, once they’re back in Murmur before they go, or for what came while they were in it', async () => {
    await start()
    await register(1)
    const laptop = await register(2)
    await beat('t1', { device: laptop, active: false, here: true })
    tell!({ kind: 'note', note })
    tell!({ kind: 'note', note: { ...note, tag: 'murmur:chat:c3', href: '/chat/atlas/c3' } })
    // Back in Murmur, on another chat.
    await beat('t1', { device: laptop, active: true, here: true, viewing: 'murmur:chat:other' })
    tell!({ kind: 'note', note: { ...note, tag: 'murmur:chat:c4', href: '/chat/atlas/c4' } })
    await beat('t1', { device: laptop, active: false, here: true })
    await beat('t1', { device: laptop, active: false, here: false })
    expect(to()).toEqual(['device-2', 'device-2', 'device-2'])
  })

  it('the others, once the computer they were at goes quiet (asleep, say)', async () => {
    await start()
    await register(1)
    const laptop = await register(2)
    await beat('t1', { device: laptop, active: false, here: true })
    tell!({ kind: 'note', note })
    expect(to()).toEqual(['device-2'])
    const now = Date.now
    Date.now = () => now() + TAB_TTL_MS + 1
    try {
      await beat('t2', { active: false, here: false })
    } finally {
      Date.now = now
    }
    expect(to()).toEqual(['device-2', 'device-1'])
  })

  it('every device again once the tab they were using goes quiet', async () => {
    await start()
    const phone = await register(1)
    await beat('t1', { device: phone, active: true, viewing: 'murmur:chat:c1' })
    const now = Date.now
    Date.now = () => now() + TAB_TTL_MS + 1
    try {
      tell!({ kind: 'note', note })
    } finally {
      Date.now = now
    }
    expect(to()).toEqual(['device-1'])
  })

  it('a phone put away with the chat still on its screen: the reply that came after is told once it’s given up on', async () => {
    await start()
    const phone = await register(1)
    const laptop = await register(2)
    // The phone's app was stopped before it could say it left; the laptop's tab is open in the background.
    await beat('t1', { device: phone, active: true, viewing: 'murmur:chat:c1' })
    await beat('t2', { device: laptop, active: false, here: false })
    tell!({ kind: 'note', note })
    expect(pushes).toEqual([])
    const now = Date.now
    Date.now = () => now() + TAB_TTL_MS + 1
    try {
      await beat('t2', { device: laptop, active: false, here: false })
    } finally {
      Date.now = now
    }
    expect(to().sort()).toEqual(['device-1', 'device-2'])
  })

  it('a chat really on screen: the tab is heard from again, and the reply is never told', async () => {
    await start()
    const phone = await register(1)
    await beat('t1', { device: phone, active: true, viewing: 'murmur:chat:c1' })
    tell!({ kind: 'note', note })
    // Its next word, whatever it is (still there, put away, closed), says its page was running when the reply came.
    await beat('t1', { device: phone, active: false })
    await post('/murmur/presence', { tab: 't1', gone: true })
    const now = Date.now
    Date.now = () => now() + TAB_TTL_MS + 1
    try {
      await beat('t2', { active: false, here: false })
    } finally {
      Date.now = now
    }
    expect(pushes).toEqual([])
  })
})

describe('the agents a device leaves out', () => {
  // Two people share this Murmur. Atlas is his; Juno and Marlow are hers.
  const HIS = { env: ['juno', 'marlow'] }
  const HERS = { env: ['atlas'] }
  const by = (agent: string, chat = agent): Note => ({
    title: agent,
    body: 'Booked.',
    tag: `murmur:chat:${chat}`,
    href: `/chat/${agent}/${chat}`,
    from: [agent],
  })
  const group = (...from: string[]): Note => ({ title: 'Dinner', body: 'Juno: At eight.', tag: 'murmur:group:g1', href: '/group/g1', from })
  const reply = (note: Note, hermes = 'env') => from.get(hermes)!({ kind: 'note', note })
  const mutedOn = async (device: string) =>
    ((await (await fetch(`${base}/murmur/notifications?device=${device}`)).json()) as { muted?: unknown }).muted
  /** Device 1 is his phone, device 2 hers. */
  async function twoPhones() {
    const [his, hers] = [await register(1), await register(2)]
    expect((await mute(his, HIS)).status).toBe(200)
    expect((await mute(hers, HERS)).status).toBe(200)
    return { his, hers }
  }

  it('tell it nothing, whatever it’s about, and every other device as before', async () => {
    await start()
    await twoPhones()
    reply(by('atlas'))
    expect(to()).toEqual(['device-1'])
    reply(by('juno'))
    tell!({ kind: 'ask', key: 'srq-1', note: by('marlow') })
    expect(to()).toEqual(['device-1', 'device-2', 'device-2'])
    // One made since is told everywhere.
    reply(by('wren'))
    expect(to().slice(3)).toEqual(['device-1', 'device-2'])
  })

  it('are known by their Hermes too: another’s of the same name still tells', async () => {
    const other = addTarget({ url: 'https://other.invalid' }).id
    reload()
    await start()
    const phone = await register(1)
    await mute(phone, { [other]: ['default'] })
    reply(by('default'), other)
    expect(pushes).toEqual([])
    reply(by('default'))
    expect(to()).toEqual(['device-1'])
  })

  it('are told to the others while someone’s in Murmur where they’re left out', async () => {
    await start()
    const { his } = await twoPhones()
    await beat('t1', { device: his, active: true, viewing: 'murmur:chat:atlas' })
    reply(by('juno'))
    tell!({ kind: 'ask', key: 'srq-1', note: by('marlow') })
    expect(to()).toEqual(['device-2', 'device-2'])
    // His own go where he is, as they did.
    reply(by('atlas', 'other'))
    expect(to().slice(2)).toEqual(['device-1'])
    await post('/murmur/presence', { tab: 't1', gone: true })
    expect(pushes).toHaveLength(3)
  })

  it('are told while someone’s in Murmur where notifications are off, since that may be either of them', async () => {
    await start()
    const { his, hers } = await twoPhones()
    const laptop = await register(3)
    await mute(laptop, HERS)
    await beat('t1', { active: true, viewing: 'murmur:chat:other' })
    reply(by('atlas'))
    reply(by('juno'))
    expect(to()).toEqual(['device-1', 'device-2', 'device-3'])
    // She turns them off on her laptop, in Murmur there.
    await post('/murmur/presence', { tab: 't1', gone: true })
    await beat('t2', { device: laptop, active: true })
    await fetch(`${base}/murmur/notifications/devices/${laptop}`, { method: 'DELETE' })
    reply(by('atlas'))
    expect(to().slice(3)).toEqual(['device-1'])
    // The chat on its screen is seen there, whoever it is.
    await beat('t2', { active: true, viewing: 'murmur:chat:juno' })
    reply(by('juno'))
    expect(pushes).toHaveLength(4)
    // With nobody left out anywhere, there's one person again, and they're in Murmur.
    await mute(his, { env: [] })
    await mute(hers, {})
    reply(by('atlas'))
    expect(pushes).toHaveLength(4)
  })

  it('wait for the person they’re for, whoever else comes and goes', async () => {
    await start()
    const { his } = await twoPhones()
    const laptop = await register(3)
    await mute(laptop, HERS)
    // She's at her laptop, though not in Murmur; he's in it, on his phone.
    await beat('hers', { device: laptop, active: false, here: true })
    await beat('his', { device: his, active: true })
    reply(by('juno'))
    tell!({ kind: 'ask', key: 'srq-1', note: by('marlow') })
    expect(to()).toEqual(['device-3', 'device-3'])
    // His coming back to Murmur is no sign she's seen them, and his going no sign she's gone.
    await beat('his', { device: his, active: false, here: true })
    await beat('his', { device: his, active: true })
    await post('/murmur/presence', { tab: 'his', gone: true })
    expect(pushes).toHaveLength(2)
    // Hers is: her phone hears both, and his neither.
    await beat('hers', { device: laptop, active: false, here: false })
    expect(to().slice(2).sort()).toEqual(['device-2', 'device-2'])
  })

  it('aren’t told of again once the person they’re for is back in Murmur', async () => {
    await start()
    await twoPhones()
    const laptop = await register(3)
    await mute(laptop, HERS)
    await beat('hers', { device: laptop, active: false, here: true })
    reply(by('juno'))
    await beat('hers', { device: laptop, active: true })
    await beat('hers', { device: laptop, active: false, here: false })
    expect(to()).toEqual(['device-3'])
  })

  it('are told to nobody while the chat is on somebody’s screen, left out there or not', async () => {
    await start()
    const { his } = await twoPhones()
    await beat('t1', { device: his, active: true, viewing: 'murmur:chat:juno' })
    reply(by('juno'))
    expect(pushes).toEqual([])
    // Watching the reply come in, hands off the screen, is looking too: told once he's gone.
    await beat('t1', { device: his, active: false, here: true, viewing: 'murmur:chat:juno' })
    reply(by('juno'))
    expect(pushes).toEqual([])
    await post('/murmur/presence', { tab: 't1', gone: true })
    expect(to()).toEqual(['device-2'])
  })

  it('leave a group out only once everyone of yours in it is', async () => {
    await start()
    const { his } = await twoPhones()
    reply(group('atlas', 'juno'))
    expect(to()).toEqual(['device-1', 'device-2'])
    reply(group('juno', 'marlow'))
    tell!({ kind: 'ask', key: 'group:g1:1', note: group('juno', 'marlow') })
    expect(to().slice(2)).toEqual(['device-2', 'device-2'])
    // Only agents from elsewhere are left in it: none that could be left out.
    tell!({ kind: 'answered', tag: 'murmur:group:g1', decision: 'group:g1:1', key: 'group:g1:1' })
    await mute(his, { env: ['atlas', 'juno', 'marlow'] })
    reply(group())
    expect(to().slice(4)).toEqual(['device-1', 'device-2'])
  })

  it('stay left out over a restart, a new address and another sign-up', async () => {
    await start()
    const phone = await register(1)
    await mute(phone, HERS)
    stop()
    await start()
    expect(await mutedOn(phone)).toEqual(HERS)
    // The browser renewed its subscription with no page open to say whom.
    const { device } = (await (await post('/murmur/notifications/devices', { subscription: subscription(2), previous: subscription(1).endpoint })).json()) as { device: string }
    expect(await mutedOn(device)).toEqual(HERS)
    expect(await mutedOn(phone)).toBeUndefined()
    // A page from before it could say.
    expect(await register(2)).toBe(device)
    expect(await mutedOn(device)).toEqual(HERS)
    // One that can has the last word.
    await post('/murmur/notifications/devices', { subscription: subscription(2), muted: HIS })
    expect(await mutedOn(device)).toEqual(HIS)
    reply(by('juno'))
    reply(by('atlas'))
    expect(pushes.map((p) => p.payload.notification.title)).toEqual(['atlas'])
    await post('/murmur/notifications/devices', { subscription: subscription(2), muted: {} })
    expect(await mutedOn(device)).toEqual({})
    // Another device was never asked.
    expect(await mutedOn(await register(3))).toEqual({})
  })

  it('stay left out on an iPhone where Murmur’s app was installed again, which is told whom', async () => {
    await start()
    const phone = 'ab'.repeat(32)
    const signUp = async (n: number, more = {}) =>
      (await (await post('/murmur/notifications/devices', { subscription: subscription(n), phone, ...more })).json()) as { device: string; muted: unknown }
    expect(await signUp(1, { muted: HERS })).toMatchObject({ muted: HERS })
    await register(2)
    // It has a new address, and doesn’t know the old one.
    expect(await signUp(3)).toMatchObject({ muted: HERS })
    reply(by('atlas'))
    reply(by('juno'))
    expect(to()).toEqual(['device-2', 'device-2', 'device-3'])
    expect(await signUp(3, { muted: {} })).toMatchObject({ muted: {} })
    // Forgotten in Settings, it’s a new one.
    await signUp(3, { muted: HERS })
    forgetPhone(phone)
    expect(await signUp(4)).toMatchObject({ muted: {} })
  })

  it('take what a device hasn’t shown yet with them, and bring nothing back', async () => {
    await start()
    const phone = await register(1)
    reply(by('atlas'))
    reply(by('juno'))
    await mute(phone, HERS)
    const missed = async () =>
      ((await (await post('/murmur/notifications/shown', { endpoint: subscription(1).endpoint })).json()) as { missed: { title: string }[] }).missed.map((m) => m.title)
    expect(await missed()).toEqual(['juno'])
    reply(by('atlas'))
    await mute(phone, {})
    expect(await missed()).toEqual([])
    expect(pushes).toHaveLength(2)
    reply(by('atlas'))
    expect(pushes).toHaveLength(3)
  })

  it('are the desktop app’s to choose too', async () => {
    await start({ native: true })
    expect((await mute('desktop', HERS)).status).toBe(404)
    await post('/murmur/notifications/devices', { native: true })
    expect((await mute('desktop', HERS)).status).toBe(200)
    await register(1)
    reply(by('atlas'))
    reply(by('juno'))
    expect(shown.map((n) => n.title)).toEqual(['juno'])
    expect(to()).toEqual(['device-1', 'device-1'])
    stop()
    await start({ native: true })
    expect(await mutedOn('desktop')).toEqual(HERS)
    await post('/murmur/notifications/devices', { native: true, muted: HIS })
    expect(await mutedOn('desktop')).toEqual(HIS)
  })

  it('are taken only from a device that’s signed up, and only as names by Hermes', async () => {
    await start()
    expect((await mute('nobody', HERS)).status).toBe(404)
    const phone = await register(1)
    for (const bad of [undefined, null, 'atlas', ['atlas'], { env: 'atlas' }, { env: [1] }, { env: [''] }, { env: ['x'.repeat(200)] }, { ['e'.repeat(65)]: ['atlas'] }])
      expect((await mute(phone, bad)).status, JSON.stringify(bad)?.slice(0, 40)).toBe(422)
    expect(await mutedOn(phone)).toEqual({})
  })
})

describe('each push', () => {
  it('wakes a sleeping phone, reply or question; a question keeps for an hour, a reply for a day', async () => {
    await start()
    await register(1)
    tell!({ kind: 'note', note })
    tell!({ kind: 'ask', key: 'srq-1', note: ask })
    expect(pushes.map((p) => [p.urgency, p.ttl])).toEqual([
      ['high', 24 * 60 * 60],
      ['high', 60 * 60],
    ])
  })
})

describe('catching up', () => {
  const shownOn = async (n: number, id?: string) =>
    ((await (await post('/murmur/notifications/shown', { endpoint: subscription(n).endpoint, id })).json()) as { missed: { body: string; data: { id: string } }[] }).missed
  const idOf = (i: number) => pushes[i].payload.notification.data.id as string
  const reply = (chat: string, body: string): Moment => ({ kind: 'note', note: { ...note, body, tag: `murmur:chat:${chat}`, href: `/chat/atlas/${chat}` } })

  it('a device that shows one note is handed the others it was sent, oldest first, once', async () => {
    await start()
    await register(1)
    tell!(reply('a', 'First'))
    tell!(reply('b', 'Second'))
    tell!(reply('c', 'Third'))
    const missed = await shownOn(1, idOf(0))
    expect(missed.map((m) => m.body)).toEqual(['Second', 'Third'])
    expect(missed[0]).toMatchObject({ tag: 'murmur:chat:b', navigate: 'https://umbrel.local/chat/atlas/b?hermes=env', data: { id: idOf(1) } })
    expect(await shownOn(1, idOf(1))).toEqual([])
  })

  it('a question says so, so it still buzzes when it comes by a catch-up', async () => {
    await start()
    await register(1)
    tell!(reply('a', 'First'))
    tell!({ kind: 'ask', key: 'srq-1', note: ask, ask: { key: 'k', words: 'Open' } })
    const [question] = await shownOn(1, idOf(0))
    expect(question).toMatchObject({ body: ask.body, data: { ask: true, kind: 'ask', q: questionTag('k') } })
    expect(pushes[0].payload.notification.data).not.toHaveProperty('ask')
    expect(pushes[1].payload.notification.data).toMatchObject({ ask: true, kind: 'ask', q: questionTag('k') })
    expect(pushes[0].payload.notification.data.kind).toBe('reply')
  })

  it('only the newest note for each chat', async () => {
    await start()
    await register(1)
    tell!(reply('a', 'Working on it'))
    tell!(reply('b', 'Other'))
    tell!(reply('a', 'Done'))
    expect((await shownOn(1, idOf(1))).map((m) => m.body)).toEqual(['Done'])
  })

  it('leaves out a question since answered, and a chat since looked at', async () => {
    await start()
    await register(1)
    const laptop = await register(2)
    tell!({ kind: 'ask', key: 'srq-1', note: ask })
    tell!(reply('a', 'Seen on the laptop'))
    tell!(reply('b', 'Still news'))
    tell!({ kind: 'answered', tag: ask.tag, decision: 'srq-1', key: 'srq-1' })
    await beat('t1', { device: laptop, active: true, viewing: 'murmur:chat:a' })
    expect((await shownOn(1)).map((m) => m.body)).toEqual(['Still news'])
  })

  it('nothing for a device Murmur doesn’t know, or one it forgot', async () => {
    await start()
    const phone = await register(1)
    tell!(reply('a', 'First'))
    tell!(reply('b', 'Second'))
    expect(await shownOn(9)).toEqual([])
    await fetch(`${base}/murmur/notifications/devices/${phone}`, { method: 'DELETE', headers: { origin: 'https://umbrel.local' } })
    expect(await shownOn(1)).toEqual([])
  })

  it('says which device it is', async () => {
    await start()
    expect((await post('/murmur/notifications/shown', {})).status).toBe(422)
  })
})

describe('questions', () => {
  it('are told everywhere, once, when the person goes away without answering', async () => {
    await start()
    await register(1)
    const laptop = await register(2)
    await beat('t1', { device: laptop, active: true, viewing: 'murmur:chat:c2' })
    tell!({ kind: 'ask', key: 'srq-1', note: ask })
    expect(pushes).toEqual([])

    await beat('t1', { device: laptop, active: false })
    expect(to()).toEqual(['device-1', 'device-2'])
    expect(pushes[0].urgency).toBe('high')

    await beat('t1', { device: laptop, active: true })
    await post('/murmur/presence', { tab: 't1', gone: true })
    expect(pushes).toHaveLength(2)
  })

  it('wait, like replies, while the person’s still at a device, and are never told there twice', async () => {
    await start()
    await register(1)
    const phone = await register(2)
    await beat('t1', { device: phone, active: false, here: true })
    tell!({ kind: 'ask', key: 'srq-1', note: ask })
    expect(to()).toEqual(['device-2'])
    // Two minutes on, the phone still shows the question; the person's gone as far as Murmur knows.
    await beat('t1', { device: phone, active: false, here: false })
    expect(to()).toEqual(['device-2', 'device-1'])
    expect(pushes.every((p) => p.ttl === 60 * 60)).toBe(true)
  })

  it('are told once across a restart of Murmur’s server: its watcher’s first look tells only who hasn’t heard', async () => {
    await start()
    await register(1)
    tell!({ kind: 'ask', key: 'srq-1', note: ask })
    expect(to()).toEqual(['device-1'])
    stop()
    await start()
    // Still waiting: the new watcher tells it as it first looks. The phone has it already.
    tell!({ kind: 'ask', key: 'srq-1', note: ask })
    expect(to()).toEqual(['device-1'])
    // A device signed up since hears it when the person goes away, as any would.
    const laptop = await register(2)
    await beat('t1', { device: laptop, active: true, here: true })
    tell!({ kind: 'ask', key: 'srq-1', note: ask })
    await post('/murmur/presence', { tab: 't1', gone: true })
    expect(to()).toEqual(['device-1', 'device-2'])
  })

  it('aren’t told again once answered while Murmur’s server was down', async () => {
    await start()
    await register(1)
    const laptop = await register(2)
    await beat('t1', { device: laptop, active: false, here: true })
    tell!({ kind: 'ask', key: 'srq-1', note: ask })
    expect(to()).toEqual(['device-2'])
    stop()
    await start()
    // Answered meanwhile: the new watcher never sees it waiting. The person going away tells nobody.
    await beat('t1', { device: laptop, active: false, here: true })
    await post('/murmur/presence', { tab: 't1', gone: true })
    expect(to()).toEqual(['device-2'])
  })

  it('not once they’re answered', async () => {
    await start()
    const laptop = await register(2)
    await beat('t1', { device: laptop, active: true, viewing: 'murmur:chat:c2' })
    tell!({ kind: 'ask', key: 'srq-1', note: ask })
    tell!({ kind: 'answered', tag: ask.tag, decision: 'srq-1', key: 'srq-1' })
    await post('/murmur/presence', { tab: 't1', gone: true })
    expect(pushes).toEqual([])
  })
})

describe('the desktop app', () => {
  it('shows notes itself, as a device like any other', async () => {
    await start({ native: true })
    expect(await (await post('/murmur/notifications/devices', { native: true })).json()).toEqual({ device: 'desktop', muted: {} })
    expect(watching).toBe(1)
    await register(1)
    await beat('t1', { device: 'desktop', active: true })
    tell!({ kind: 'note', note })
    expect(shown).toEqual([{ ...note, hermes: 'env' }])
    expect(pushes).toEqual([])
    await fetch(`${base}/murmur/notifications/devices/desktop`, { method: 'DELETE' })
    await post('/murmur/presence', { tab: 't1', gone: true })
    tell!({ kind: 'note', note })
    expect(shown).toHaveLength(1)
    expect(to()).toEqual(['device-1'])
  })
})

describe('Live Activities', () => {
  const activity = (n: number) => `https://push.example/apns-live/${String(n).padStart(64, '0')}`
  const track = (n: number, tag = 'murmur:chat:c2', more: Record<string, unknown> = {}) =>
    post('/murmur/notifications/activities', { address: activity(n), tag, ...more })
  const told = () => updates.map((u) => `${u.address.slice(-2)} ${u.state}`)

  it('takes an https address and a chat’s or group’s tag, and nothing else', async () => {
    await start()
    for (const body of [
      {},
      { tag: 'murmur:chat:c2' },
      { address: 'http://push.example/apns-live/ab', tag: 'murmur:chat:c2' },
      { address: `https://push.example/${'a'.repeat(2048)}`, tag: 'murmur:chat:c2' },
      { address: activity(1) },
      { address: activity(1), tag: 'c2' },
      { address: activity(1), tag: 'murmur:chat:' },
      { address: activity(1), tag: 'murmur:chat:' + 'x'.repeat(512) },
    ]) {
      expect((await post('/murmur/notifications/activities', body)).status, JSON.stringify(body).slice(0, 80)).toBe(422)
    }
    const res = await track(1)
    expect([res.status, await res.json()]).toEqual([200, { ok: true }])
    expect((await track(2, 'murmur:group:g1')).status).toBe(200)
  })

  const key = Buffer.alloc(32, 5).toString('base64url')
  const detail = { key: 'q', words: 'Private words' }

  it('only seals for a phone that knows how to open it and never saves its key', async () => {
    await start()
    expect((await track(1, ask.tag, { key: key.slice(1), knows: 2 })).status).toBe(422)
    await track(1, ask.tag, { key, knows: 2 })
    await track(2, ask.tag, { key })
    await track(3, ask.tag, { knows: 2 })
    tell!({ kind: 'ask', key: 'q', note: ask, ask: detail })
    expect(updates.map((u) => u.sealed)).toEqual([expect.stringMatching(/^[a-zA-Z0-9_-]+$/), undefined, undefined])
    expect(JSON.stringify(updates)).not.toContain('Private words')
    expect(readFileSync(join(dir, 'notifications.json'), 'utf8')).not.toContain(key)
  })

  it.each([400, 413])('remembers a refusal (%s) for one hour only after the old word works', async (status) => {
    await start()
    await track(1, ask.tag, { key, knows: 2 })
    let fail = true
    answer = () => ({ gone: false, status: fail || updates.at(-1)?.sealed ? status : 201 })
    const asking = async () => {
      tell!({ kind: 'ask', key: 'q', note: ask, ask: detail })
      await settle()
    }
    await asking()
    fail = false
    await asking()
    await asking()
    expect(updates.map((u) => !!u.sealed)).toEqual([true, false, true, false, false])
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3600_001)
    await asking()
    expect(updates.slice(-2).map((u) => !!u.sealed)).toEqual([true, false])
    clock.mockRestore()
    retry('env', 'c2', 'waiting', Date.now() + 60000, { id: 'kept' })
    expect(updates.at(-1)?.state).toBe('asking')
    tell!({ kind: 'ended', tag: ask.tag })
    expect(updates.at(-1)?.state).toBe('done')
  })

  it.each([true, false])('keeps Cancel alone in the private wait, including on replay (kept first: %s)', async (first) => {
    await start()
    const device = await register(1)
    const keep = () => retry('env', 'c2', 'waiting', Date.now() + 60_000, { id: 'kept', now: false })
    if (first) keep()
    await track(1, ask.tag, { key, knows: 2 })
    await post('/murmur/notifications/activities', { device, tag: ask.tag, knows: 2 })
    if (!first) keep()
    await settle()
    const expected = { v: 1, wait: { id: 'kept', now: false } }
    expect(pushes[0].payload.live.detail).toEqual(expected)
    const seal = Buffer.from(updates[0].sealed!, 'base64url')
    const open = createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64url'), seal.subarray(0, 12))
    open.setAAD(Buffer.from('murmur-live-1 waiting'))
    open.setAuthTag(seal.subarray(-16))
    expect(JSON.parse(Buffer.concat([open.update(seal.subarray(12, -16)), open.final()]).toString())).toEqual(expected)
  })

  it('withdraws a cancelled wait only from continuing addresses before their first replay', async () => {
    await start()
    for (const n of [1, 2]) await track(n, ask.tag, { key, knows: 2 })
    retry('env', 'c2', 'waiting', Date.now() + 60000, { id: 'kept' })
    await settle()
    const saved = readFileSync(join(dir, 'notifications.json'), 'utf8')
    expect(saved).not.toContain(activity(1))
    expect(saved).not.toContain(key)
    stop()
    await start()
    for (const n of [1, 2, 3]) await track(n, ask.tag, { key, knows: 2 })
    retry('env', 'c2', 'gone', undefined, { id: 'kept' })
    await settle()
    expect(told()).toEqual(['01 waiting', '02 waiting', '01 gone', '02 gone'])
  })

  it('waits past a late end, resumes and ends, leaving older phones at done', async () => {
    await start()
    await track(1, ask.tag, { key, knows: 2 })
    await track(2)
    const at = Date.now() + 60000
    retry('env', 'c2', 'waiting', at, { id: 'kept' })
    tell!({ kind: 'ended', tag: ask.tag })
    await settle()
    expect(updates[0].until).toBe(Math.floor(at / 1000))
    retry('env', 'c2', 'working')
    retry('env', 'c2', 'done')
    await settle()
    expect(told()).toEqual(['01 waiting', '02 done', '01 working', '01 done'])
  })

  it('sends the whole update by subscription only to the device that asked for it', async () => {
    await start()
    const device = await register(1)
    await register(2)
    const path = '/murmur/notifications/activities'
    expect((await post(path, { device: 'unknown', tag: ask.tag })).status).toBe(422)
    expect((await post(path, { device, tag: ask.tag })).status).toBe(200)
    await beat('t', { active: true, device })
    tell!({ kind: 'ask', note: ask, key: 'q', ask: detail })
    await settle()
    expect(to()).toEqual(['device-1'])
    expect(pushes[0].payload).toEqual({ live: {
      tag: ask.tag, state: 'asking', q: questionTag(detail.key), detail: { v: 1, ask: detail }, title: 'Trip', href: ask.href, since: 5000,
      agent: { id: 'atlas', name: 'Atlas', hue: 28, seed: 'atlas' },
    } })
    tell!({ kind: 'answered', tag: ask.tag, decision: 'q', key: 'q', going: true })
    tell!({ kind: 'ended', tag: ask.tag })
    await settle()
    expect(pushes.map((p) => p.payload.live.state)).toEqual(['asking', 'working', 'done'])
  })

  it('uses the ordinary ask if the live push fails, and sends the reply after done', async () => {
    await start()
    const device = await register(1)
    await post('/murmur/notifications/activities', { device, tag: ask.tag })
    answer = () => ({ status: pushes.length === 1 ? 503 : 201, gone: false })
    tell!({ kind: 'ask', note: ask, key: 'q', ask: detail })
    await settle()
    tell!({ kind: 'answered', tag: ask.tag, key: 'q', decision: detail.key })
    tell!({ kind: 'note', note: { ...note, tag: ask.tag } })
    await settle()
    expect(pushes.map((p) => p.payload.live?.state ?? p.payload.notification.body)).toEqual(['asking', ask.body, 'done', note.body])
  })

  it('does not revive an old forwarder’s ended wait, even with another update queued', async () => {
    await start()
    await track(1, ask.tag, { key, knows: 2 })
    answer = () => ({ status: updates.length === 1 ? 400 : 201, gone: false })
    retry('env', 'c2', 'waiting', Date.now() + 120000, { id: 'kept' })
    tell!({ kind: 'ended', tag: ask.tag })
    retry('env', 'c2', 'working')
    await settle()
    expect(told()).toEqual(['01 waiting', '01 done'])
  })

  const path = '/murmur/notifications/activities'
  const states = () => pushes.map((p) => p.payload.live?.state ?? p.payload.notification.body)
  const ok = { status: 201, gone: false }
  function defer() {
    let release!: (value: PushResult) => void
    const result = new Promise<PushResult>((resolve) => { release = resolve })
    answer = () => result
    return () => { answer = () => ok; release(ok) }
  }

  describe('one current turn', () => {
    const older = { id: 'r1', session_key: 'c2', status: 'waiting', turn_started_at: 100 }
    const later = { ...older, id: 'r2', turn_started_at: 102 }
    const command = (words: string) => ({ id: 'q', method: 'approval', params: {
      request_id: 'i', command: words, choices: ['once', 'deny'], pattern_key: 'recursive delete', pattern_keys: ['recursive delete'],
    } })
    const target = { hermes: 'env', tag: ask.tag }
    const read = async () => (await (await post('/murmur/notifications/live', target)).json() as { live: LiveSelection }).live
    const press = async (key: string) => (await post('/murmur/notifications/answers', { ...target, key, choice: 'once' })).json()
    const routes = () => JSON.parse(readFileSync(join(dir, 'notifications.json'), 'utf8')).routes

    async function setup() {
      const state = { rows: [older], online: true, readable: true, words: 'echo one', later: 'echo later', outer: 'q', changed: undefined as undefined | ((id: string) => void), actions: [] as unknown[] }
      let watcher!: ReturnType<typeof createWatcher>
      const startWatching = () => start({
        connect: (hermes, tell, changedChat, observed) => {
          watcher = createWatcher({
            hermes: hermes.target.id, tell, changedChat: (id) => (state.changed ?? changedChat)?.(id), observed, pause: async () => {},
            get: async <T,>(path: string) => path === '/api/status' ? { version: '1.0.0' } as T : null,
            call: async <T,>(method: string, params?: Record<string, unknown>) => {
              if (method === 'profiles.list') return { profiles: [{ name: 'atlas' }] } as T
              if (method === 'session.list') return { sessions: [{ id: 'c2' }] } as T
              if (method === 'session.active_list' && state.readable) return { sessions: state.rows } as T
              if (method === 'session.events.since') return { open_requests: [
                { ...command(params?.session_id === 'r1' ? state.words : state.later), id: state.outer },
              ] } as T
              if (method === 'approval.respond') {
                state.actions.push(params)
                return { resolved: 1 } as T
              }
              throw Error(method)
            },
          })
          return { stop() {}, answer: watcher.answer, selection: watcher.selection,
            identity: async (id) => state.online ? watcher.identity(id) : undefined }
        },
      })
      await startWatching()
      const body = { device: await register(1), tag: ask.tag, hermes: 'env', knows: 2 }
      await post(path, body)
      const poll = async () => { await watcher.chats(); await settle() }
      const restart = async () => { stop(); await startWatching() }
      return { state, poll, restart, body, watcher }
    }

    it.each(['working', 'waiting', 'idle', 'tied'])('checks both runtimes on a press with a newer one %s', async (status) => {
      const { state, poll } = await setup()
      await poll()
      const issued = (await read()).detail!.ask!.key
      state.rows = [older, status === 'tied' ? { ...later, turn_started_at: 100 } : { ...later, status }]
      await poll()
      expect(await press(issued)).toMatchObject({ result: 'stale' })
      expect(state.actions).toEqual([])
      if (status === 'waiting') {
        expect(await press((await read()).detail!.ask!.key)).toMatchObject({ result: 'accepted' })
        expect(state.actions).toEqual([{ session_id: 'r2', request_id: 'i', choice: 'once' }])
      }
    })

    it.each(['same', 'runtime', 'start', 'both', 'request', 'correction'])('turn ownership on a second wait with %s', async (stage) => {
      const { state, poll } = await setup()
      state.later = state.words
      await poll()
      const first = await read()
      const issued = first.detail!.ask!.key
      if (stage === 'request') state.outer = 'new'
      if (stage === 'correction') state.words = 'echo corrected'
      state.rows = [{ ...older, id: ['runtime', 'both'].includes(stage) ? later.id : older.id,
        turn_started_at: ['start', 'both'].includes(stage) ? later.turn_started_at : older.turn_started_at }]
      await poll()
      const next = await read()
      const result = await press(issued)
      if (stage === 'same') {
        expect(next.q).toBe(first.q)
        expect(result).toMatchObject({ result: 'accepted' })
        expect(state.actions).toHaveLength(1)
        return
      }
      expect.soft(next.q).not.toBe(first.q)
      expect.soft(result).toMatchObject({ result: 'stale', live: { state: 'asking', q: next.q } })
      expect.soft(state.actions).toEqual([])
      expect(pushes.at(-1)?.payload.live.q).toBe(next.q)
      expect(pushes.at(-1)?.payload.live.silent).toBeUndefined()
    })

    it.each(['offline', 'refused'])('turn ownership retries restored work through %s', async (stage) => {
      const { state, poll, restart } = await setup()
      await poll()
      await restart()
      state.rows = [{ ...later, status: 'working' }]
      if (stage === 'offline') state.online = false
      else answer = () => ({ status: 503, gone: false })
      await poll()
      state.online = true
      answer = () => ok
      await poll()
      await poll()
      expect(states()).toEqual(stage === 'offline' ? ['asking', 'working'] : ['asking', 'working', 'working'])
      expect(routes()).toHaveLength(1)
    })

    const failed = [{ role: 'user', id: 1, content: 'Earlier' }, { role: 'assistant', id: 2, display_kind: 'failed_turn' }]
    const scheduler = (read = async () => failed, tell?: typeof retry) => createAskAgain({
      file: () => join(dir, 'wait.json'), tell, hermes: () => ({
        open: () => { throw Error() },
        read: async <T,>() => ({ messages: await read() }) as T,
      }),
    })
    const save = (store: ReturnType<typeof scheduler>) => store.hold('env', 'atlas', 'c2', Date.now() + 600000, 1)

    it.each(['empty', 'after poll starts', 'restart', 'no event', 'read before poll', 'cancel'])(
      'drops a delayed wait behind a newer question on both phones (%s)', async (stage) => {
        const { state, poll, watcher } = await setup()
        state.rows = []
        await track(1, ask.tag, { key, knows: 2 })
        if (stage === 'restart') {
          const original = scheduler()
          expect(await save(original)).toBeTruthy()
          original.stop()
        }
        let release!: () => void
        const gate = new Promise<void>((done) => { release = done })
        const store = scheduler(async () => { await gate; return failed }, retry)
        const pending = stage === 'restart' ? store.resume() : save(store)
        state.rows = [later]
        if (stage === 'empty' || stage === 'cancel') watcher.heard({ type: 'sessions.changed', payload: {} })
        if (stage === 'read before poll') {
          expect((await read()).state).toBe('asking')
          release()
          await pending
        }
        const checking = poll()
        if (stage === 'after poll starts') watcher.heard({ type: 'sessions.changed', payload: { changes: [{ session_ids: ['c2'] }] } })
        await checking
        const first = await read()
        expect(first.state).toBe('asking')
        release()
        await pending
        const held = store.list('env')
        if (stage === 'cancel' && held[0]) store.cancel('env', 'c2', held[0].id)
        await settle()
        expect.soft(held).toEqual([])
        expect.soft(await press('previous')).toMatchObject({ result: 'stale', live: { state: 'asking', q: first.q } })
        expect.soft(states()).toEqual(['asking'])
        expect.soft(told()).toEqual(['01 asking'])
        store.stop()
      })

    it('checks the saved tail again even with no active turn', async () => {
      const { state } = await setup()
      state.rows = []
      let reads = 0
      const store = scheduler(async () => ++reads === 1 ? failed : [], retry)
      expect(await save(store)).toBe(false)
      expect(states()).toEqual([])
      store.stop()
    })

    it.each(['idle', 'absent', 'waiting'])('retries a refused restored state until delivered (%s)', async (stage) => {
      const { state, poll, restart } = await setup()
      await poll()
      if (stage === 'waiting') {
        const earlier = scheduler()
        await save(earlier)
        earlier.stop()
      }
      await restart()
      state.rows = stage === 'idle' ? [{ ...older, status: 'idle' }] : []
      answer = () => ({ status: 503, gone: false })
      const store = scheduler(undefined, retry)
      if (stage === 'waiting') await store.resume()
      else await poll()
      await settle()
      const word = stage === 'waiting' ? stage : 'gone'
      expect(states()).toEqual(['asking', word])
      await poll()
      expect(routes()).toHaveLength(1)
      answer = () => ok
      await poll()
      await poll()
      expect(states()).toEqual(['asking', word, word, word])
      expect(routes()).toHaveLength(stage === 'waiting' ? 1 : 0)
      store.stop()
    })

    it('keeps a refused unsubscribe through restart without restoring the question', async () => {
      const { poll, restart, body } = await setup()
      await poll()
      answer = () => ({ status: 503, gone: false })
      await fetch(base + path, { method: 'DELETE', body: JSON.stringify(body) })
      await settle()
      await restart()
      answer = () => ok
      await poll()
      await poll()
      expect(states()).toEqual(['asking', 'gone', 'gone'])
      expect(routes()).toEqual([])
    })

    it('withdraws a cancelled wait on the next good read', async () => {
      const { state, poll } = await setup()
      state.rows = []
      const store = scheduler(undefined, retry)
      await save(store)
      await settle()
      state.readable = false
      store.cancel('env', 'c2', store.list('env')[0].id)
      await settle()
      state.readable = true
      await poll()
      await poll()
      expect(states()).toEqual(['waiting', 'gone'])
      expect(routes()).toEqual([])
      store.stop()
    })

    it.each(['late hold', 'working', 'asking'])('turn ownership through a delayed check at %s', async (stage) => {
      const { state, poll, watcher } = await setup()
      await track(1, ask.tag, { key, knows: 2 })
      const rows = [{ role: 'user', id: 1, content: 'Earlier' }, { role: 'assistant', id: 2, display_kind: 'failed_turn' }]
      let release!: () => void
      const gate = new Promise<void>((done) => { release = done })
      let checking = false
      const store = createAskAgain({ file: () => join(dir, 'wait.json'), tell: retry, hermes: () => ({
        open: () => { throw Error() },
        read: async <T,>() => {
          if (!checking && stage !== 'late hold') return { messages: rows } as T
          await gate
          return { messages: checking ? [...rows, { role: 'user', id: 3, content: 'Later' }] : rows } as T
        },
      }) })
      state.rows = []
      const hold = store.hold('env', 'atlas', 'c2', Date.now() + 600000, 1)
      if (stage !== 'late hold') {
        await hold
        await settle()
        checking = true
      }
      let check: Promise<unknown> | undefined
      state.changed = (id) => { check = store.changed('env', id) }
      const expected = stage === 'working' ? 'working' : 'asking'
      state.rows = [{ ...later, status: expected === 'working' ? 'working' : 'waiting' }]
      watcher.heard({ type: 'sessions.changed', payload: { changes: [{ session_ids: ['c2'] }] } })
      await poll()
      expect.soft((await read()).state).toBe(expected)
      expect.soft(await press('previous')).toMatchObject({ result: 'stale', live: { state: expected } })
      release()
      await check
      await hold
      await settle()
      expect.soft(store.list('env')).toEqual([])
      if (stage === 'late hold') await store.cancel('env', 'c2', store.list('env')[0]?.id)
      state.rows = [later]
      await poll()
      store.stop()
      expect.soft(states().at(-1)).toBe('asking')
      expect.soft(told().at(-1)).toBe('01 asking')
      expect((await read()).state).toBe('asking')
    })

    it.each(['idle', 'absent', 'replace', 'downgrade', 'delete'])('withdraws after restart on %s', async (stage) => {
      const { state, poll, restart, body } = await setup()
      await poll()
      await restart()
      state.online = false
      state.readable = false
      await expect(poll()).rejects.toThrow()
      expect(states()).toEqual(['asking'])
      expect(routes()).toHaveLength(1)
      state.readable = true
      if (stage === 'idle' || stage === 'absent') {
        state.rows = stage === 'idle' ? [{ ...older, status: 'idle' }] : []
        await poll()
        await poll()
      } else {
        if (stage !== 'delete') await post(path, { ...body, knows: stage === 'replace' ? 2 : undefined })
        await fetch(base + path, { method: 'DELETE', body: JSON.stringify(body) })
        await settle()
      }
      expect(states()).toEqual(['asking', 'gone'])
      expect(routes()).toEqual([])
    })

    it.each(['restart', 'offline', 'offline restart', 'refused'])('turn ownership delivers the latest detail after %s', async (stage) => {
      const { state, poll, restart } = await setup()
      await poll()
      if (stage.includes('restart')) await restart()
      if (stage !== 'restart') state.words = 'echo two'
      if (stage.includes('offline')) state.online = false
      if (stage === 'refused') answer = () => ({ status: 503, gone: false })
      await poll()
      state.online = true
      answer = () => ok
      await poll()
      await poll()
      const live = pushes.flatMap((p) => p.payload.live ? [p.payload.live] : [])
      expect.soft(live).toHaveLength(stage === 'refused' ? 3 : 2)
      expect(live.at(-1)?.silent).toBe(stage === 'restart' ? true : undefined)
      expect(live.at(-1)).toMatchObject({ detail: { ask: { words: state.words, answers: ['once', 'deny'] } } })
    })

    it('numbers the same selection once for Android and iPhone while an older registration gets just the word', async () => {
      const { poll } = await setup()
      await track(1, ask.tag, { key, knows: 2 })
      await track(2)
      await track(3, ask.tag, { knows: 2 })
      await poll()
      const { rev, q } = pushes[0].payload.live
      expect(updates[0]).toMatchObject({ rev, q, sealed: expect.any(String), state: 'asking' })
      expect(updates[1]).toEqual({ address: activity(2), state: 'asking' })
      expect(updates[2]).toEqual({ address: activity(3), state: 'asking', rev, q })
    })

    it('keeps a newer question on both phones when the delayed read lets an earlier wait go', async () => {
      await start()
      const device = await register(1)
      await post(path, { device, tag: ask.tag, knows: 2 })
      await track(1, ask.tag, { key, knows: 2 })
      const rows = [{ role: 'user', id: 1, content: 'Earlier' }, { role: 'assistant', id: 2, display_kind: 'failed_turn' }]
      let release!: () => void
      const gate = new Promise<void>((done) => { release = done })
      let checking = false
      const store = createAskAgain({ file: () => join(dir, 'wait.json'), tell: retry, hermes: () => ({
        open: () => { throw Error() },
        read: async <T,>() => {
          if (checking) await gate
          return { messages: checking ? [...rows, { role: 'user', id: 3, content: 'Later' }] : rows } as T
        },
      }) })
      await store.hold('env', 'atlas', 'c2', Date.now() + 600000, 1)
      await settle()
      let check: Promise<unknown> | undefined
      const watcher = createWatcher({
        tell: tell!, changedChat: (id) => { check = store.changed('env', id) },
        get: async () => null,
        call: async <T,>(method: string) => (method === 'profiles.list' ? { profiles: [{ name: 'atlas' }] }
          : method === 'session.list' ? { sessions: [{ id: 'c2' }] }
          : method === 'session.active_list' ? { sessions: [later] } : { open_requests: [command('echo two')] }) as T,
      })
      checking = true
      watcher.heard({ type: 'sessions.changed', payload: { changes: [{ session_ids: ['c2'] }] } })
      await watcher.chats()
      await settle()
      release()
      await check
      await watcher.chats()
      await settle()
      expect(store.list('env')).toEqual([])
      store.stop()
      expect.soft(states()).toEqual(['waiting', 'asking'])
      expect(told()).toEqual(['01 waiting', '01 asking'])
      expect(updates[0].rev).toBe(pushes[0].payload.live.rev)
    })

    it.each(['reply', 'end'])('keeps a registration through an unowned late %s', async (stage) => {
      await start()
      await post(path, { device: await register(1), tag: ask.tag, knows: 2 })
      await track(1, ask.tag, { key, knows: 2 })
      const wait = { id: 'old' }
      if (stage === 'reply') {
        retry('env', 'c2', 'waiting', Date.now() + 60000, wait)
        await settle()
        retry('env', 'c2', 'working', undefined, wait)
        await settle()
        tell!({ kind: 'note', note: { ...note, tag: ask.tag } })
        await settle()
      }
      tell!({ kind: 'ask', key: 'q', note: ask, ask: detail }, 'current')
      await settle()
      if (stage === 'end') tell!({ kind: 'ended', tag: ask.tag })
      await settle()
      expect(states()).toEqual(stage === 'reply' ? ['waiting', 'working', 'asking'] : ['asking'])
      expect(told().at(-1)).toBe('01 asking')
      tell!({ kind: 'answered', tag: ask.tag, key: 'q', decision: detail.key, going: true })
      await settle()
      tell!({ kind: 'ended', tag: ask.tag }, 'current')
      await settle()
      expect(states().slice(-2)).toEqual(['working', 'done'])
      expect(told().slice(-2)).toEqual(['01 working', '01 done'])
    })

    it.each(['gone', 'done'] as const)('ignores a late retry %s before numbering it', async (state) => {
      await start()
      await post(path, { device: await register(1), tag: ask.tag, knows: 2 })
      await track(1, ask.tag, { key, knows: 2 })
      const wait = { id: 'old' }
      retry('env', 'c2', 'waiting', Date.now() + 60000, wait)
      await settle()
      retry('env', 'c2', 'working', undefined, wait)
      await settle()
      tell!({ kind: 'ask', key: 'q', note: ask, ask: detail }, 'new')
      await settle()
      const rev = () => JSON.parse(readFileSync(join(dir, 'notifications.json'), 'utf8')).rev
      const before = rev()
      retry('env', 'c2', state, undefined, wait)
      tell!({ kind: 'ended', tag: ask.tag }, 'old')
      await settle()
      expect.soft(rev()).toBe(before)
      expect.soft(states()).toEqual(['waiting', 'working', 'asking'])
      expect(told()).toEqual(['01 waiting', '01 working', '01 asking'])
    })
  })

  // Accepted bodies at d376beb. Rejected probes do not reach the phone.
  describe.each(['old registration', 'old forwarder'])('%s', (version) => {
    it.each([
      ['wait', ['done']],
      ['wait first', ['done']],
      ['correction', ['asking', 'working', 'done']],
      ['slow ask', ['asking', 'done']],
      ['slow wait', ['asking', 'done']],
      ['early withdrawal', ['done']],
    ] as const)('matches islands for %s', async (script, expected) => {
      await start()
      const rich = version === 'old forwarder'
      const wait = () => retry('env', 'c2', 'waiting', Date.now() + 60000, { id: 'kept' })
      const end = () => tell!({ kind: 'ended', tag: ask.tag })
      const question = (key = 'q') => tell!({ kind: 'ask', key: 'same', note: ask, ask: { ...detail, key } })
      const resume = (decision = 'q') => tell!({ kind: 'answered', tag: ask.tag, key: 'same', decision, going: true })
      if (script === 'wait first') wait()
      let release!: () => void
      const gate = new Promise<void>((done) => { release = done })
      const accepted: string[] = []
      answer = async () => {
        const { address: _, ...body } = updates.at(-1)!
        if (script.startsWith('slow')) await gate
        if (body.sealed || body.state === 'waiting' || body.state === 'gone') return { status: 413, gone: false }
        accepted.push(JSON.stringify(body))
        return ok
      }
      await track(1, ask.tag, rich ? { key, knows: 2 } : {})
      if (script === 'correction') {
        question()
        await settle()
        question('changed')
        await settle()
        resume('changed')
        await settle()
        end()
      } else if (script === 'slow ask') {
        question()
        wait()
        end()
        retry('env', 'c2', 'gone')
      } else if (script === 'slow wait') {
        wait()
        question()
        resume()
        end()
      } else if (script === 'early withdrawal') {
        retry('env', 'c2', 'gone')
        await settle()
        end()
      } else {
        if (script === 'wait') wait()
        await settle()
        end()
        await settle()
        retry('env', 'c2', 'working')
        retry('env', 'c2', 'done')
      }
      release()
      await settle()
      expect(accepted).toEqual(expected.map((state) => JSON.stringify({ state })))
    })
  })

  it('preserves a wait and its own end behind a slow sealed question', async () => {
    await start()
    await track(1, ask.tag, { key, knows: 2 })
    const release = defer()
    tell!({ kind: 'ask', note: ask, key: 'q', ask: detail })
    retry('env', 'c2', 'waiting', Date.now() + 60000, { id: 'kept' })
    tell!({ kind: 'ended', tag: ask.tag })
    retry('env', 'c2', 'working')
    retry('env', 'c2', 'done')
    release()
    await settle()
    expect(told()).toEqual(['01 asking', '01 waiting', '01 done'])
  })

  it("says whose note it is: the agent, never the Hermes it's on", async () => {
    const other = addTarget({ url: 'https://other.invalid', name: 'The library' })
    reload()
    await start()
    await register(1)
    const vera = { id: 'vera', name: 'Vera', hue: 340, seed: 'vera' }
    from.get('env')!({ kind: 'ask', note: { ...ask, agent: vera }, key: 'q', ask: detail })
    from.get(other.id)!({ kind: 'ask', note: { ...ask, agent: vera }, key: 'q', ask: detail })
    await settle()
    expect(pushes.map((p) => p.payload.notification.data.agent)).toEqual([vera, { ...vera, id: `${other.id}~vera`, seed: `${other.id}~vera` }])
  })

  it('keeps one question quiet on replay and identifies it on both routes', async () => {
    await start()
    const device = await register(1)
    await track(1, ask.tag, { key, knows: 2 })
    await post(path, { device, tag: ask.tag, knows: 2 })
    for (const words of ['First', 'Again']) {
      tell!({ kind: 'ask', note: ask, key: 'same', ask: { ...detail, words } })
      await settle()
    }
    const q = questionTag(detail.key)
    expect(updates).toHaveLength(2)
    for (const update of updates) expect(update).toMatchObject({ state: 'asking', q, rev: expect.any(Number) })
    expect(pushes).toHaveLength(2)
    expect(pushes[0].payload.live.q).toBe(q)
    expect(pushes[1].payload.live).toMatchObject({ q, silent: true })
  })

  it('settles only the exact decision and alerts on a new question', async () => {
    await start()
    const device = await register(1)
    await register(2)
    await post(path, { device, tag: ask.tag, knows: 2 })
    tell!({ kind: 'ask', note: ask, key: 'same', ask: detail })
    await settle()
    tell!({ kind: 'ask', note: ask, key: 'same', ask: { ...detail, key: 'new' } })
    tell!({ kind: 'answered', tag: ask.tag, key: 'same', decision: 'q', going: true })
    tell!({ kind: 'note', note: { ...note, tag: ask.tag } })
    await settle()
    expect(pushes.filter((p) => p.payload.notification)).toHaveLength(1)
    expect(pushes.at(-1)?.payload.live).toMatchObject({ state: 'asking', q: questionTag('new'), detail: { ask: { key: 'new' } } })
    expect(pushes.at(-1)?.payload.live.silent).toBeUndefined()
    tell!({ kind: 'answered', tag: ask.tag, key: 'same', decision: 'new', going: true })
    await settle()
    expect(states().at(-1)).toBe('working')
  })

  it.each(['replacement', 'restart', 'removed'])('withdraws a delivered update after %s', async (stage) => {
    const hermes = addTarget({ url: 'https://other.invalid' }).id
    reload()
    let online = true
    const identity = async () => online ? { agent: { id: 'atlas', name: 'Atlas', hue: 28, seed: 'atlas' }, title: 'Trip', since: 5000 } : undefined
    await start({ identity })
    const device = await register(1)
    const body = { device, tag: ask.tag, hermes, knows: 2 }
    await post(path, body)
    from.get(hermes)!({ kind: 'ask', note: ask, key: 'q', ask: detail })
    await settle()
    const routes = () => JSON.parse(readFileSync(join(dir, 'notifications.json'), 'utf8')).routes
    expect(routes()).toEqual([{ device, tag: ask.tag, hermes }])
    online = false
    if (stage === 'removed') {
      removeTarget(hermes)
      reload()
    } else {
      if (stage === 'restart') {
        stop()
        await start({ identity })
      } else await post(path, body)
      retry(hermes, 'c2', 'gone')
    }
    await settle()
    expect(states()).toEqual(['asking', 'gone'])
    expect(pushes[1].payload.live).toMatchObject({ hermes, tag: ask.tag, rev: expect.any(Number) })
    expect(routes()).toEqual([])
  })

  it.each([true, false])('keeps the islands sequence when the wait came first: %s', async (first) => {
    await start()
    const at = Date.now() + 60000
    if (first) retry('env', 'c2', 'waiting', at, { id: 'kept' })
    await track(1)
    answer = () => ({ status: updates.at(-1)?.state === 'waiting' ? 400 : 201, gone: false })
    await track(2, ask.tag, { key, knows: 2 })
    if (!first) retry('env', 'c2', 'waiting', at, { id: 'kept' })
    await settle()
    expect(told().filter((s) => !s.includes('waiting'))).toEqual([])
    tell!({ kind: 'ended', tag: ask.tag })
    retry('env', 'c2', 'working')
    retry('env', 'c2', 'gone')
    await settle()
    // d376beb: one watcher end, nothing from the scheduler.
    for (const id of ['01', '02']) {
      expect(updates.filter((u) => u.address.endsWith(id) && u.state !== 'waiting')
        .map(({ address: _, ...body }) => JSON.stringify(body))).toEqual(['{"state":"done"}'])
    }
  })

  it.each(['done', 'gone'])('gives a reply the last word after %s even with a slow push and the clock set back', async (end) => {
    await start()
    const device = await register(1)
    const tag = ask.tag
    await post(path, { device, tag, knows: 2 })
    const at = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(at)
    try {
      const release = defer()
      tell!({ kind: 'ask', note: ask, key: 'q', ask: detail })
      await settle()
      clock.mockReturnValue(at - 5000)
      tell!({ kind: 'answered', tag, key: 'q', decision: detail.key })
      if (end === 'gone') retry('env', 'c2', 'gone')
      tell!({ kind: 'note', note: { ...note, tag, href: ask.href } })
      release()
      await settle()
      expect(states()).toEqual(['asking', end, note.body])
      const [first, last, reply] = pushes.map((p) => p.payload)
      const target = { hermes: 'env', href: '/chat/atlas/c2?hermes=env' }
      expect(first.live).toMatchObject({ ...target, tag, rev: at })
      // The ordinary ask reserved a number too, but wasn't needed.
      expect(last.live).toMatchObject({ ...target, tag, rev: at + 2 })
      expect(reply.notification).toMatchObject({ tag, data: { ...target, kind: 'reply', rev: at + 3 } })
      // Both arrival orders leave the ordinary reply, and a late ask loses too.
      for (const order of [[last, reply, first], [reply, first, last]]) {
        const rev = (p: typeof first) => p.live?.rev ?? p.notification.data.rev
        expect(order.reduce((a, b) => rev(a) > rev(b) ? a : b)).toBe(reply)
      }

      stop()
      await start()
      tell!({ kind: 'note', note: { ...note, tag, href: ask.href } })
      expect(pushes.at(-1)?.payload.notification.data.rev).toBe(at + 4)
    } finally {
      clock.mockRestore()
    }
  })

  it('uses the same subscription’s new format even on work registered earlier', async () => {
    await start()
    const device = await register(1)
    await post(path, { device, tag: ask.tag })
    tell!({ kind: 'ask', note: ask, key: 'q', ask: detail })
    await settle()
    expect(pushes[0].payload.live.rev).toBeUndefined()
    expect(pushes[0].payload.live.q).toBe(questionTag(detail.key))
    await post(path, { device, tag: note.tag, knows: 2 })
    tell!({ kind: 'ended', tag: ask.tag })
    await settle()
    expect(pushes[1].payload.live).toMatchObject({
      tag: ask.tag, state: 'done', hermes: 'env', href: ask.href + '?hermes=env', rev: expect.any(Number),
    })
  })

  it('numbers a missed note kept before the phone first registered for live work', async () => {
    await start()
    const device = await register(1)
    tell!({ kind: 'note', note })
    expect(pushes[0].payload.notification.data.rev).toBeUndefined()
    await post(path, { device, tag: note.tag, knows: 2 })
    const { missed } = await (await post('/murmur/notifications/shown', { endpoint: subscription(1).endpoint })).json() as { missed: { data: unknown }[] }
    expect(missed[0].data).toMatchObject({ hermes: 'env', href: note.href + '?hermes=env', rev: expect.any(Number) })
  })

  it('keeps two Hermes with the same conversation id apart, including notes caught up later', async () => {
    const other = addTarget({ url: 'https://other.invalid' }).id
    reload()
    await start()
    const device = await register(1)
    const tag = 'murmur:chat:a/b'
    for (const hermes of ['env', other]) {
      await post(path, { device, tag, hermes, knows: 2 })
      retry(hermes, 'a/b', 'waiting', Date.now() + 60_000, { id: hermes })
      await settle()
      retry(hermes, 'a/b', 'working')
      await settle()
      from.get(hermes)!({ kind: 'note', note: { ...note, tag, href: '/chat/atlas/a%2Fb' } }, 'current')
      await settle()
    }
    expect(states()).toEqual(['waiting', 'working', 'done', note.body, 'waiting', 'working', 'done', note.body])
    const { missed } = await (await post('/murmur/notifications/shown', { endpoint: subscription(1).endpoint })).json() as { missed: { data: unknown }[] }
    expect(missed).toHaveLength(2)
    for (const [index, hermes] of ['env', other].entries()) {
      const href = '/chat/atlas/a%2Fb?hermes=' + hermes
      const batch = pushes.slice(index * 4, index * 4 + 4)
      let prev = 0
      for (const { payload } of batch) {
        const message = payload.live ?? payload.notification.data
        expect(message).toMatchObject({ hermes, href })
        expect((payload.live ?? payload.notification).tag).toBe(tag)
        expect(message.rev).toBeGreaterThan(prev)
        prev = message.rev
      }
      expect(missed[index]).toEqual(batch[3].payload.notification)
    }
  })

  it('keeps a failed live ask and its ordinary fallback in order before the next state', async () => {
    await start()
    const device = await register(1)
    await post(path, { device, tag: ask.tag, knows: 2 })
    answer = () => ({ status: pushes.length === 1 ? 503 : 201, gone: false })
    tell!({ kind: 'ask', note: ask, key: 'q', ask: detail })
    await settle()
    tell!({ kind: 'answered', tag: ask.tag, decision: 'q', key: 'q', going: true })
    await settle()
    expect(states()).toEqual(['asking', ask.body, 'working'])
    const [first, fallback, last] = pushes.map((p) => p.payload)
    expect(first.live.q).toBe(questionTag(detail.key))
    expect(fallback.notification.data).toMatchObject({ kind: 'ask', q: first.live.q })
    expect(last.live.q).toBeUndefined()
    expect(fallback.notification.data.rev).toBeGreaterThan(first.live.rev)
    expect(last.live.rev).toBeGreaterThan(fallback.notification.data.rev)
  })

  it('delivers a saved answer without ending the next turn', async () => {
    await start({ selection: async () => ({ state: 'working' }) })
    await register(1)
    await track(1, note.tag, { key, knows: 2 })
    await tell!({ kind: 'note', note }, 'first')
    await settle()
    expect(to()).toEqual(['device-1'])
    expect(updates).toEqual([])
  })

  it('orders ordinary pushes before work and suppresses a late or held reply only on the waiting device', async () => {
    await start()
    const device = await register(1)
    await post(path, { device, tag: ask.tag, knows: 2 })
    const release = defer()
    retry('env', 'c2', 'waiting', Date.now() + 60000, { id: 'kept' })
    await settle()
    tell!({ kind: 'note', note: { ...note, tag: ask.tag, body: 'Too late' } })
    release()
    await settle()
    expect(states().at(-1)).toBe('waiting')
    const other = await register(2)
    await beat('t', { device: other, here: true })
    tell!({ kind: 'note', note: { ...note, tag: ask.tag, body: 'Held' } })
    retry('env', 'c2', 'gone')
    await post('/murmur/presence', { tab: 't', gone: true })
    await settle()
    expect(pushes.filter((p) => p.endpoint === subscription(1).endpoint).map((p) => p.payload.notification?.body)).not.toContain('Held')
    expect(states().filter((s) => s === 'Held')).toHaveLength(1)
    expect(states()).not.toContain('Too late')
  })

  it('withdraws without another lookup and restarts the clock only once', async () => {
    const identity = vi.fn().mockResolvedValue(undefined).mockResolvedValueOnce({
      agent: { id: 'atlas', name: 'Atlas', hue: 28, seed: 'atlas' }, title: 'Trip', since: 5000,
    })
    await start({ identity })
    const device = await register(1)
    await post(path, { device, tag: ask.tag, knows: 2 })
    retry('env', 'c2', 'waiting')
    expect(identity).not.toHaveBeenCalled()
    retry('env', 'c2', 'waiting', Date.now() + 60000, { id: 'kept' })
    await settle()
    const before = Date.now()
    retry('env', 'c2', 'working')
    await settle()
    tell!({ kind: 'ask', note: ask, key: 'q', ask: detail })
    await settle()
    retry('env', 'c2', 'gone')
    await settle()
    expect(states()).toEqual(['waiting', 'working', 'asking', 'gone'])
    expect(pushes[1].payload.live.since).toBeGreaterThanOrEqual(before)
    expect(pushes[2].payload.live.since).toBe(pushes[1].payload.live.since)
    expect(pushes[3].payload.live).not.toHaveProperty('until')
    expect(identity).toHaveBeenCalledTimes(3)
  })

  it.each(['DELETE', 'POST'])('invalidates a pending lookup and deferred fallback on %s', async (method) => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    await start({ identity: async () => {
      await gate
      return { agent: { id: 'atlas', name: 'Atlas', hue: 28, seed: 'atlas' }, title: 'Trip', since: 5000 }
    } })
    const device = await register(1)
    const body = { device, tag: ask.tag, knows: 2 }
    await post(path, body)
    tell!({ kind: 'ask', note: ask, key: 'q', ask: detail })
    tell!({ kind: 'answered', tag: ask.tag, decision: 'q', key: 'q', going: true })
    await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    release()
    await settle()
    expect(states()).toEqual([])
  })

  it('holds a newer approval behind a pending ordinary push', async () => {
    await start()
    const device = await register(1)
    const release = defer()
    tell!({ kind: 'note', note: { ...note, tag: ask.tag } })
    await post(path, { device, tag: ask.tag, knows: 2 })
    tell!({ kind: 'ask', note: ask, key: 'q', ask: detail })
    await settle()
    expect(states()).toEqual([note.body])
    release()
    await settle()
    expect(states()).toEqual([note.body, 'asking'])
  })

  it('leaves a device without knows: 2 on the original three words', async () => {
    await start()
    const device = await register(1)
    await post(path, { device, tag: ask.tag })
    retry('env', 'c2', 'waiting', Date.now() + 60000, { id: 'kept' })
    retry('env', 'c2', 'gone')
    tell!({ kind: 'ended', tag: ask.tag })
    await settle()
    expect(states()).toEqual(['done'])
  })

  it('sends only a final withdrawal after DELETE with a push in flight and another queued', async () => {
    await start()
    const device = await register(1)
    const body = { device, tag: ask.tag, knows: 2 }
    await post(path, body)
    const release = defer()
    retry('env', 'c2', 'waiting', Date.now() + 60000, { id: 'kept' })
    await settle()
    tell!({ kind: 'ask', note: ask, key: 'q', ask: detail })
    await fetch(base + path, { method: 'DELETE', body: JSON.stringify(body) })
    release()
    await settle()
    expect(states()).toEqual(['waiting', 'gone'])
  })

  it('does not retry a rejected seal for a replaced registration', async () => {
    await start()
    await track(1, ask.tag, { key, knows: 2 })
    let finish!: (result: PushResult) => void
    answer = () => new Promise<PushResult>((resolve) => { finish = resolve })
    tell!({ kind: 'ask', key: 'q', note: ask, ask: detail })
    tell!({ kind: 'answered', tag: ask.tag, decision: 'q', key: 'q', going: true })
    await track(1)
    answer = () => ok
    finish({ status: 413, gone: false })
    await settle()
    expect(told()).toEqual(['01 asking'])
    tell!({ kind: 'ended', tag: ask.tag })
    await settle()
    expect(told()).toEqual(['01 asking', '01 done'])
  })

  it('keeps the watcher end when an old forwarder refuses a wait cancelled in flight', async () => {
    await start()
    await track(1, ask.tag, { key, knows: 2 })
    let finish!: (result: PushResult) => void
    answer = () => new Promise<PushResult>((resolve) => { finish = resolve })
    retry('env', 'c2', 'waiting', Date.now() + 60000, { id: 'kept' })
    retry('env', 'c2', 'gone')
    answer = () => ok
    finish({ status: 400, gone: false })
    await settle()
    expect(told()).toEqual(['01 waiting'])
    tell!({ kind: 'ended', tag: ask.tag })
    await settle()
    expect(told()).toEqual(['01 waiting', '01 done'])
  })

  it('keeps the waiting read and a stale press at the same deadline', async () => {
    const selection = vi.fn<ReturnType<typeof createWatcher>['selection']>(async () => ({ state: 'asking', ask: detail, card: detail.key }))
    await start({ approvals: () => async () => 'stale', selection })
    await register(1)
    const target = { hermes: 'env', tag: ask.tag }
    const read = async () => (await (await post('/murmur/notifications/live', target)).json() as { live: LiveSelection }).live
    const first = await read()
    expect(first).toEqual({ state: 'asking', rev: expect.any(Number), q: questionTag(detail.key), detail: { v: 1, ask: detail } })
    const answer = async () => (await (await post('/murmur/notifications/answers', { ...target, key: 'old', choice: 'deny' })).json()) as { result: string; live: LiveSelection }
    const stale = await answer()
    expect(stale.result).toBe('stale')
    expect(stale.live).toEqual({ ...first, rev: expect.any(Number) })
    expect(stale.live.rev).toBeGreaterThan(first.rev)
    selection.mockResolvedValue({ state: 'gone' })
    const at = Date.now() + 60000
    const wait = { id: 'next', now: false as const }
    retry('env', 'c2', 'waiting', at, wait)
    const expected = { state: 'waiting', until: Math.floor(at / 1000), detail: { v: 1, wait } }
    expect(await (await post('/murmur/notifications/live', target)).json()).toMatchObject({ ...target, live: expected })
    expect((await answer()).live).toMatchObject(expected)
    await retry('env', 'c2', 'gone')
    selection.mockRejectedValueOnce(Error('offline'))
    expect(await answer()).toEqual({ result: 'stale' })
  })

  it('only takes once or deny on one agent and does not cache an answer', async () => {
    await start()
    await register(1)
    const answer = (more: object) => post('/murmur/notifications/answers', { tag: ask.tag, key: 'q', choice: 'once', ...more })
    expect((await answer({ choice: 'always' })).status).toBe(422)
    expect((await answer({ tag: 'murmur:group:r' })).status).toBe(422)
    expect(await (await answer({ hermes: 'missing' })).json()).toEqual({ result: 'unreachable' })
    const res = await answer({})
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ result: 'accepted' })
  })

  it('watches Hermes while one wants telling, though no device does', async () => {
    await start()
    expect(watching).toBe(0)
    await track(1)
    expect(watching).toBe(1)
  })

  it('tells each one on that chat the word for each moment, and nothing to the others', async () => {
    await start()
    await track(1)
    await track(2)
    await track(3, 'murmur:chat:c1')
    await track(4, 'murmur:chat:c2', { hermes: 'elsewhere' })
    await track(5, 'murmur:chat:c2', { hermes: 'env' })
    tell!({ kind: 'ask', key: 'q1', note: ask })
    await settle()
    expect(told()).toEqual(['01 asking', '02 asking', '05 asking'])
    updates = []
    tell!({ kind: 'answered', tag: ask.tag, decision: 'q1', key: 'q1', going: true })
    await settle()
    expect(told()).toEqual(['01 working', '02 working', '05 working'])
    updates = []
    // Answered by the turn ending, or by another question: the next moment says which.
    tell!({ kind: 'ask', key: 'q2', note: ask })
    tell!({ kind: 'answered', tag: ask.tag, decision: 'q2', key: 'q2' })
    tell!({ kind: 'answered', tag: ask.tag, decision: 'unknown', key: 'unknown', going: true })
    await settle()
    expect(told()).toEqual(['01 asking', '02 asking', '05 asking'])
    updates = []
    tell!({ kind: 'note', note: { ...note, tag: ask.tag } })
    await settle()
    expect(told()).toEqual(['01 done', '02 done', '05 done'])
    updates = []
    tell!({ kind: 'ended', tag: 'murmur:chat:c1' })
    await settle()
    expect(told()).toEqual(['03 done'])
  })

  it('serializes updates per activity address and coalesces superseded states while one is in flight', async () => {
    const release: (() => void)[] = []
    const order: string[] = []
    const notifications = createNotifications({
      file: () => join(dir, 'notifications.json'),
      watch: (_hermes, onMoment) => {
        watching++
        from.set(_hermes.target.id, onMoment)
      tell = onMoment
        return { stop: () => void watching-- }
      },
      update: async (_address, state) => {
        order.push(`start:${state}`)
        await new Promise<void>((resolve) => release.push(resolve))
        order.push(`end:${state}`)
        return { status: 200, gone: false }
      },
    })
    server = http.createServer(async (req, res) => {
      if (!(await notifications.handle(req, res, new URL(req.url!, 'http://x').pathname))) res.writeHead(404).end()
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
    stop = () => {
      notifications.stop()
      server.close()
    }

    await track(1)
    tell!({ kind: 'ask', key: 'q1', note: ask })
    // While 'asking' is still in flight, 'working' and then 'done' arrive: 'working' is coalesced away.
    tell!({ kind: 'answered', tag: ask.tag, decision: 'q1', key: 'q1', going: true })
    tell!({ kind: 'note', note: { ...note, tag: ask.tag } })
    expect(order).toEqual(['start:asking'])
    // Activity was removed on 'done', so reconcile() stopped watching right away.
    expect(watching).toBe(0)
    release.shift()!()
    await settle()
    expect(order).toEqual(['start:asking', 'end:asking', 'start:done'])
    release.shift()!()
    await settle()
    expect(order).toEqual(['start:asking', 'end:asking', 'start:done', 'end:done'])
  })

  it('stops watching Hermes immediately when the last Live Activity is deleted', async () => {
    await start()
    await track(1)
    expect(watching).toBe(1)
    await fetch(base + '/murmur/notifications/activities', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address: activity(1) }),
    })
    expect(watching).toBe(0)
  })

  it('forgets them once they’re done, with a reply or without', async () => {
    await start()
    await track(1)
    await track(2, 'murmur:chat:c1')
    await track(3, 'murmur:chat:other')
    tell!({ kind: 'note', note: { ...note, tag: ask.tag } })
    tell!({ kind: 'ended', tag: 'murmur:chat:c1' })
    tell!({ kind: 'ask', key: 'q1', note: ask })
    tell!({ kind: 'ask', key: 'q2', note: { ...ask, tag: 'murmur:chat:c1' } })
    await settle()
    expect(told()).toEqual(['01 done', '02 done'])
    expect(watching).toBe(1)
    tell!({ kind: 'ended', tag: 'murmur:chat:other' })
    expect(watching).toBe(0)
  })

  it('tells them whoever’s looking, and the note still goes as it would', async () => {
    await start()
    const phone = await register(1)
    await track(1, note.tag)
    tell!({ kind: 'note', note })
    expect([to(), told()]).toEqual([['device-1'], ['01 done']])
    pushes = []
    await track(1, note.tag)
    await beat('t1', { device: phone, active: true, viewing: note.tag })
    tell!({ kind: 'note', note })
    expect([to(), told()]).toEqual([[], ['01 done', '01 done']])
  })

  it('forgets one whose address is gone, and keeps one that failed this time', async () => {
    await start()
    await track(1)
    await track(2)
    answer = (address) => ({ status: address === activity(1) ? 410 : 500, gone: address === activity(1) })
    tell!({ kind: 'ask', key: 'q1', note: ask })
    await settle()
    updates = []
    tell!({ kind: 'ask', key: 'q2', note: ask })
    expect(told()).toEqual(['02 asking'])
  })

  it('makes room for a new one: 8 a chat and 64 in all, the oldest first', async () => {
    await start()
    for (let n = 1; n <= 9; n++) await track(n)
    tell!({ kind: 'ended', tag: ask.tag })
    expect(updates.map((u) => u.address)).toEqual([2, 3, 4, 5, 6, 7, 8, 9].map(activity))
    updates = []
    for (let n = 1; n <= 65; n++) await track(n, `murmur:chat:x${n}`)
    tell!({ kind: 'ended', tag: 'murmur:chat:x1' })
    tell!({ kind: 'ended', tag: 'murmur:chat:x2' })
    expect(updates.map((u) => u.address)).toEqual([activity(2)])
  })

  it('lets go of one after eight hours, or when the app says it’s over', async () => {
    await start()
    await track(1)
    await track(2)
    await fetch(base + '/murmur/notifications/activities', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address: activity(2) }),
    })
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 8 * 60 * 60 * 1000 - 1000)
    tell!({ kind: 'ask', key: 'q1', note: ask })
    vi.spyOn(Date, 'now').mockReturnValue(now + 8 * 60 * 60 * 1000 + 1000)
    tell!({ kind: 'ask', key: 'q2', note: ask })
    vi.restoreAllMocks()
    expect(told()).toEqual(['01 asking'])
  })
})

describe('telling a Live Activity', () => {
  it('is a push service’s request, signed with Murmur’s key, carrying the word alone', async () => {
    const seen: { method?: string; url?: string; headers: http.IncomingHttpHeaders; body: string }[] = []
    let status = 201
    const forwarder = http.createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      seen.push({ method: req.method, url: req.url, headers: req.headers, body })
      res.writeHead(status, status === 302 ? { location: '/other' } : {}).end()
    })
    await new Promise<void>((done) => forwarder.listen(0, '127.0.0.1', done))
    const origin = `http://127.0.0.1:${(forwarder.address() as net.AddressInfo).port}`
    stop = () => forwarder.close()
    const keys = generateVapidKeys()
    const address = `${origin}/apns-live/${'ab'.repeat(32)}`

    await sendState(address, 'waiting', keys)
    await sendState(address, 'asking', keys, { sealed: '' })
    await sendState(address, 'gone', keys, { until: 1 })
    await sendState(address, 'gone', keys, { sealed: 'abc' })
    expect(seen).toEqual([])
    expect(await sendState(address, 'asking', keys)).toEqual({ status: 201, gone: false })
    const [{ method, url, headers, body }] = seen
    expect([method, url, body]).toEqual(['POST', `/apns-live/${'ab'.repeat(32)}`, '{"state":"asking"}'])
    expect(headers).toMatchObject({ ttl: '300', 'content-type': 'application/json' })
    const [, token, key] = /^vapid t=([^,]+), k=(.+)$/.exec(String(headers.authorization))!
    expect(key).toBe(keys.publicKey)
    expect(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString())).toMatchObject({ aud: origin })

    status = 410
    expect(await sendState(address, 'done', keys)).toEqual({ status: 410, gone: true })
    status = 404
    expect((await sendState(address, 'done', keys)).gone).toBe(true)
    status = 500
    expect(await sendState(address, 'working', keys)).toEqual({ status: 500, gone: false })
    // Redirects are refused so VAPID tokens are never forwarded to another host.
    status = 302
    expect(await sendState(address, 'working', keys)).toEqual({ status: 0, gone: false })
    await new Promise((done) => forwarder.close(done))
    expect(await sendState(address, 'working', keys)).toEqual({ status: 0, gone: false })
  })
})

describe('who may tell Murmur of a Live Activity', () => {
  it('someone signed in, from Murmur’s own page or app', async () => {
    stop = () => {}
    const murmur = await startServer({ port: 0, host: '127.0.0.1', dataDir: dir, env: { MURMUR_PASSWORD: 'open sesame' } })
    try {
      const body = JSON.stringify({ address: 'https://push.example/apns-live/' + 'ab'.repeat(32), tag: 'murmur:chat:c1' })
      const call = (method: string, headers: Record<string, string> = {}) =>
        fetch(`${murmur.url}/murmur/notifications/activities`, { method, headers: { 'content-type': 'application/json', ...headers }, body })
      expect((await call('POST')).status).toBe(401)
      expect((await call('DELETE')).status).toBe(401)
      for (const path of ['/murmur/notifications/live', '/murmur/notifications/answers', '/murmur/ask-again/now', '/murmur/ask-again/recover', '/murmur/ask-again/taken'])
        expect((await fetch(murmur.url + path, { method: 'POST', body })).status).toBe(401)
      const login = await fetch(`${murmur.url}/murmur/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: murmur.url },
        body: JSON.stringify({ password: 'open sesame' }),
      })
      const cookie = login.headers.getSetCookie().find((c) => c.startsWith('murmur_session='))!.split(';')[0]
      expect((await call('POST', { cookie, origin: 'https://elsewhere.example' })).status).toBe(403)
      expect((await call('DELETE', { cookie, origin: 'https://elsewhere.example' })).status).toBe(403)
      for (const path of ['/murmur/notifications/live', '/murmur/notifications/answers', '/murmur/ask-again/now', '/murmur/ask-again/cancel', '/murmur/ask-again/recover', '/murmur/ask-again/taken'])
        expect((await fetch(murmur.url + path, { method: 'POST', headers: { cookie, origin: 'https://elsewhere.example' }, body })).status).toBe(403)
      // The app, through its relay, sends no Origin; the page sends its own.
      expect((await call('POST', { cookie })).status).toBe(200)
      expect((await call('DELETE', { cookie, origin: murmur.url })).status).toBe(200)
    } finally {
      await murmur.close()
    }
  })
})

it('checks the source and the whole decision again through the answer route', async () => {
  const other = addTarget({ url: 'https://di-wirefix.invalid' }).id
  reload()
  const actions: unknown[] = []
  const source = { hermes: other, chat: 'c2' }
  const choices = ['once', 'deny']
  let params: Record<string, unknown> = {}
  let outer = 'o'
  const notes: string[] = []
  const watchers = new Map<string, ReturnType<typeof createWatcher>>()
  await start({ approvals: (hermes) => {
    const watcher = createWatcher({
      hermes, get: async <T,>(path: string) => path === '/api/status' ? { version: '1.0.0' } as T : null,
      tell: (m) => { if (m.kind === 'ask') notes.push(m.note.body) },
      call: async <T,>(method: string, data?: Record<string, unknown>) => {
        if (method === 'profiles.list') return { profiles: [{ name: 'atlas' }] } as T
        if (method === 'session.list') return { sessions: [{ id: 'c2' }] } as T
        if (method === 'session.active_list') return { sessions: [{ id: 'r', session_key: 'c2', status: 'waiting', turn_started_at: 100 }] } as T
        if (method === 'session.events.since') return { open_requests: [{ id: outer, method: 'approval', params }] } as T
        if (method === 'approval.respond') {
          actions.push({ hermes, ...data })
          return { resolved: 1 } as T
        }
        throw Error(method)
      },
    })
    watchers.set(hermes, watcher)
    return watcher.answer
  } })
  await register(1)
  const path = '/murmur/notifications/answers'
  const send = async (hermes = other, tag = ask.tag) => {
    const issued = await watchers.get(other)!.selection(source.chat)
    return post(path, { hermes, tag, key: issued?.ask?.key, choice: 'once' })
  }
  for (const [i, example] of readOnlyApprovals.entries()) {
    outer = 'o' + i
    params = { choices, request_id: 'i', ...example }
    expect(await (await send()).json(), JSON.stringify(example)).toEqual({ result: 'stale' })
    await watchers.get(other)!.chats()
    outer += '-gateway'
    params = { ...params, gateway: true }
    await watchers.get(other)!.chats()
  }
  // An ordinary note keeps exactly the inputs it had at d376beb, even
  // where only the private card gets to see a gateway's pattern keys.
  expect(notes).toEqual(islandsNotes)
  params = { pattern_key: 'delete in root path', pattern_keys: ['delete in root path'], command: 'rm -rf /tmp/demo', choices, request_id: 'i' }
  expect(await (await send('env')).json()).toEqual({ result: 'stale' })
  expect(await (await send(other, note.tag)).json()).toEqual({ result: 'stale' })
  const body = JSON.stringify({ tag: ask.tag, hermes: other, choice: 'deny', key: liveAsk(outer, 'approval', params, source)!.key })
  expect((await fetch(base + path, { method: 'POST', body: body.padEnd(4097) })).status).toBe(422)
  expect(actions).toEqual([])
  expect(await (await send()).json()).toEqual({ result: 'accepted' })
  expect(actions).toEqual([{ hermes: other, session_id: 'r', request_id: 'i', choice: 'once' }])
})

const islandsNotes = [
  ["Needs your OK", "Wants to run “Do you want to continue?”"],
  ["Needs your OK", "Needs your OK"],
  ["Wants to run “Delete files...”", "Wants to run “Delete files...”"],
  ["Wants to run “Send this email?”", "Wants to run “Send this email?”"],
  ["Wants to run “Update the list?”", "Wants to run “Update the list?”"],
  ["Wants to run “Update the list?”", "Wants to run “Update the list?”"],
  ["Needs your OK", "Needs your OK"],
  ["Needs your OK", "Wants to run “ls”"],
  ["Needs your OK", "Wants to run “ls”"],
  ["Wants to run “ls”", "Wants to run “ls”"],
  ["Wants to run “ls”", "Wants to run “ls”"],
  ["Wants to run “ls”", "Wants to run “ls”"],
  ["Needs your OK", "Needs your OK"],
  ["Needs your OK", "Needs your OK"],
  ["Wants to run “OK?”", "Wants to run “OK?”"],
  ["Needs your OK", "Needs your OK"],
  ["Wants to run “Needs your OK”", "Wants to run “Needs your OK”"],
  ["Wants to run “xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx”", "Wants to run “xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx”"],
  ["Wants to run “echo hi…”", "Wants to run “echo hi…”"],
  ["Wants to run “ls”", "Wants to run “ls”"],
  ["Wants to run “ls‮”", "Wants to run “ls‮”"],
  ["Wants to run “echo hello…”", "Wants to run “echo hello…”"],
  ["Wants to run “ls”", "Wants to run “ls”"],
  ["Needs your OK", "Wants to run “send”"],
  ["Needs your OK", "Needs your OK"],
  ["Wants to run “Fill payment card 'Visa' on https://shop.example”", "Wants to run “Fill payment card 'Visa' on https://shop.example”"],
  ["Needs your OK", "Needs your OK"],
  ["Wants to run “Deploys need your OK”", "Wants to run “Deploys need your OK”"],
  ["Needs your OK", "Needs your OK"],
  ["Needs your OK", "Needs your OK"],
  ["Needs your OK", "Needs your OK"],
  ["Wants to run “ls”", "Wants to run “ls”"],
  ["Wants to run “ls”", "Wants to run “ls”"],
  ["Wants to run “ls”", "Wants to run “ls”"],
  ["Wants to run “ls”", "Wants to run “ls”"],
  ["Wants to run “ls”", "Wants to run “ls”"],
  ["Wants to run “ls”", "Wants to run “ls”"],
  ["Wants to run “ls”", "Wants to run “ls”"],
  ["Wants to run “ls”", "Wants to run “ls”"],
  ["Wants to run “ls”", "Wants to run “ls”"],
  ["Wants to use its browser on shop.example", "Wants to use its browser on shop.example"],
  ["Wants to edit SSH settings", "Wants to edit SSH settings"],
].flat()
