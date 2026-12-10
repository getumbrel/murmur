import { createECDH } from 'node:crypto'
import http from 'node:http'
import type net from 'node:net'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Note } from '../shared/notes.ts'
import { startServer } from './app.ts'
import { useEnv } from './config.ts'
import { reload } from './connection.ts'
import { createNotifications, pushAddress, sendState, TAB_TTL_MS, type ActivityState, type NativeNote } from './notifications.ts'
import type { Moment } from './watch.ts'
import { generateVapidKeys, type PushResult, type Subscription } from './web-push.ts'

// The API the app uses, through a real HTTP server, with Hermes watched and
// pushes sent by stand-ins: who hears what, and when.

const note: Note = { title: 'Atlas', body: 'Booked.', tag: 'murmur:chat:c1', href: '/chat/atlas/c1' }
const ask: Note = { title: 'Atlas', body: 'Needs your OK', tag: 'murmur:chat:c2', href: '/chat/atlas/c2' }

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
let tell: ((moment: Moment) => void) | undefined
let watching: number
let pushes: { endpoint: string; payload: Record<string, any>; urgency: string; ttl: number }[]
let shown: NativeNote[]
let updates: { address: string; state: ActivityState }[]
let answer: (endpoint: string) => PushResult

async function start({ native = false } = {}) {
  const notifications = createNotifications({
    file: () => join(dir, 'notifications.json'),
    notify: native ? (n) => void shown.push(n) : undefined,
    watch: (_hermes, onMoment) => {
      watching++
      tell = onMoment
      return {
        stop: () => {
          watching--
          tell = undefined
        },
      }
    },
    push: async (sub, payload, _keys, options) => {
      pushes.push({ endpoint: sub.endpoint, payload: JSON.parse(payload), urgency: options.urgency, ttl: options.ttl })
      return answer(sub.endpoint)
    },
    update: async (address, state) => {
      updates.push({ address, state })
      return answer(address)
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
}

const post = (path: string, body: unknown) =>
  fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://umbrel.local' }, body: JSON.stringify(body) })
const register = async (n: number) => ((await (await post('/murmur/notifications/devices', { subscription: subscription(n) })).json()) as { device: string }).device
const beat = (tab: string, body: Record<string, unknown>) => post('/murmur/presence', { tab, hermes: 'env', ...body })
const settle = () => new Promise((done) => setTimeout(done, 10))
const to = () => pushes.map((p) => p.endpoint.split('/').pop())

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'murmur-notify-'))
  useEnv({ DATA_DIR: dir, HERMES_URL: 'http://hermes.test:9119' })
  reload()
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
    tell!({ kind: 'ask', key: 'srq-1', note: ask })
    const [question] = await shownOn(1, idOf(0))
    expect(question).toMatchObject({ body: ask.body, data: { ask: true } })
    expect(pushes[0].payload.notification.data).not.toHaveProperty('ask')
    expect(pushes[1].payload.notification.data).toMatchObject({ ask: true })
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
    tell!({ kind: 'answered', key: 'srq-1' })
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
    tell!({ kind: 'answered', key: 'srq-1' })
    await post('/murmur/presence', { tab: 't1', gone: true })
    expect(pushes).toEqual([])
  })
})

describe('the desktop app', () => {
  it('shows notes itself, as a device like any other', async () => {
    await start({ native: true })
    expect(await (await post('/murmur/notifications/devices', { native: true })).json()).toEqual({ device: 'desktop' })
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
    tell!({ kind: 'answered', key: 'q1', going: true })
    await settle()
    expect(told()).toEqual(['01 working', '02 working', '05 working'])
    updates = []
    // Answered by the turn ending, or by another question: the next moment says which.
    tell!({ kind: 'ask', key: 'q2', note: ask })
    tell!({ kind: 'answered', key: 'q2' })
    tell!({ kind: 'answered', key: 'unknown', going: true })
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
    tell!({ kind: 'answered', key: 'q1', going: true })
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
      const login = await fetch(`${murmur.url}/murmur/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: murmur.url },
        body: JSON.stringify({ password: 'open sesame' }),
      })
      const cookie = login.headers.getSetCookie().find((c) => c.startsWith('murmur_session='))!.split(';')[0]
      expect((await call('POST', { cookie, origin: 'https://elsewhere.example' })).status).toBe(403)
      expect((await call('DELETE', { cookie, origin: 'https://elsewhere.example' })).status).toBe(403)
      // The app, through its relay, sends no Origin; the page sends its own.
      expect((await call('POST', { cookie })).status).toBe(200)
      expect((await call('DELETE', { cookie, origin: murmur.url })).status).toBe(200)
    } finally {
      await murmur.close()
    }
  })
})
