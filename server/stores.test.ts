import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createStores, linkOpen, storesSaid, type Deps } from './stores.ts'
import { startServer, type RunningServer } from './app.ts'

// Whether Murmur's apps can be got yet: each store's link is asked, open is
// written down for good, no answer changes nothing, and a brand-new Murmur
// never announces what was already out when it started.

let dir: string
let links: http.Server | undefined
/** What each store's stand-in link answers (a status, or 'hang' for no answer), and every request it was sent. */
let answers: Record<string, number | 'hang'>
let locations: Record<string, string | undefined>
let asked: { path: string; method: string; headers: http.IncomingHttpHeaders }[]
let base: string

const STORE_URLS = {
  ios: 'https://apps.apple.com/app/murmur/id123456',
  android: 'https://play.google.com/store/apps/details?id=com.umbrel.murmur',
} as const

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'murmur-stores-'))
  answers = { ios: 404, android: 404 }
  locations = { ios: STORE_URLS.ios, android: STORE_URLS.android }
  asked = []
  links = http.createServer((req, res) => {
    const store = req.url!.slice(1)
    asked.push({ path: req.url!, method: req.method!, headers: req.headers })
    const status = answers[store]
    if (status === 'hang') return
    const loc = locations[store]
    res.writeHead(status, status >= 300 && status < 400 && loc ? { location: loc } : {})
    res.end(status < 300 ? 'the store' : '')
  })
  await new Promise<void>((done) => links!.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(links.address() as AddressInfo).port}`
})
afterEach(async () => {
  links?.closeAllConnections()
  await new Promise((done) => links?.close(done))
  rmSync(dir, { recursive: true, force: true })
})

const file = () => join(dir, 'stores.json')
const stores = (more: Partial<Deps> = {}) =>
  createStores({
    file,
    usedBefore: () => existsSync(join(dir, 'murmur.json')),
    said: () => undefined,
    links: { ios: `${base}/ios`, android: `${base}/android` },
    firstMs: 60_000,
    ...more,
  })
const updated = () => writeFileSync(join(dir, 'murmur.json'), '{"setupSeen":true}\n')
const none = { ios: false, android: false }
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('a link', () => {
  it('is open only on a 3xx redirect to that store’s real origin, and not yet on anything else', async () => {
    for (const [status, open] of [[200, false], [204, false], [301, true], [302, true], [307, true], [404, false], [410, false], [403, false], [500, false], [503, false]] as const) {
      answers.ios = status
      expect([status, await linkOpen(`${base}/ios`, 'ios')]).toEqual([status, open])
    }
    answers.android = 302
    expect(await linkOpen(`${base}/android`, 'android')).toBe(true)
  })

  it('turns away captive-portal 200/302 answers and redirects to the wrong host or store', async () => {
    answers.ios = 200
    expect(await linkOpen(`${base}/ios`, 'ios')).toBe(false)
    answers.ios = 302
    for (const bad of [
      undefined,
      'https://captive.hotel.wifi/login',
      'https://apps.apple.com.evil.example/app/murmur',
      'http://apps.apple.com/app/murmur',
      'https://play.google.com/store/apps/details?id=com.umbrel.murmur',
    ]) {
      locations.ios = bad
      expect(await linkOpen(`${base}/ios`, 'ios'), String(bad)).toBe(false)
    }
    answers.android = 302
    locations.android = 'https://apps.apple.com/app/murmur/id123456'
    expect(await linkOpen(`${base}/android`, 'android')).toBe(false)
  })

  it('says nothing when there’s no answer: nothing listening, or too slow', async () => {
    expect(await linkOpen('http://127.0.0.1:9/ios', 'ios')).toBeNull()
    answers.ios = 'hang'
    expect(await linkOpen(`${base}/ios`, 'ios', { timeoutMs: 200 })).toBeNull()
  })

  it('sends a plain GET with nothing about this Murmur, and doesn’t follow the store’s redirect', async () => {
    answers.ios = 302
    await linkOpen(`${base}/ios`, 'ios')
    expect(asked).toHaveLength(1)
    expect(asked[0].method).toBe('GET')
    expect(asked[0].headers['user-agent']).toBe('Murmur')
    expect(asked[0].headers.cookie).toBeUndefined()
    expect(asked[0].headers.referer).toBeUndefined()
  })
})

describe('MURMUR_APP_STORES', () => {
  it('names the stores, and is nothing to go by when it isn’t set', () => {
    expect(storesSaid(undefined)).toBeNull()
    expect(storesSaid('')).toEqual([])
    expect(storesSaid('none')).toEqual([])
    expect(storesSaid('ios')).toEqual(['ios'])
    expect(storesSaid(' Android ')).toEqual(['android'])
    expect(storesSaid('ios,android')).toEqual(['ios', 'android'])
    expect(storesSaid('windows')).toEqual([])
  })

  it('answers in place of the check, which never runs', async () => {
    updated()
    const s = stores({ said: () => 'ios', firstMs: 1 })
    s.start()
    await wait(50)
    expect(asked).toEqual([])
    expect(s.get()).toEqual({ open: { ios: true, android: false }, announced: none })
    s.stop()
    const off = stores({ said: () => 'none', firstMs: 1 })
    off.start()
    await wait(50)
    expect(asked).toEqual([])
    expect(off.open()).toEqual(none)
    off.stop()
  })

  it('isn’t written down as open, so unsetting it goes back to what the links say', () => {
    updated()
    const s = stores({ said: () => 'ios,android' })
    s.start()
    s.stop()
    expect(stores().open()).toEqual(none)
  })

  it('on a brand-new Murmur, announces nothing it names', () => {
    const s = stores({ said: () => 'ios' })
    s.start()
    s.stop()
    expect(s.get()).toEqual({ open: { ios: true, android: false }, announced: { ios: true, android: false } })
  })
})

describe('the check', () => {
  it('returns cached stores right away and refreshes stale links in the background, never twice in a moment', async () => {
    updated()
    let time = 0
    const s = stores({ now: () => time })
    s.start()
    expect(s.opened()).toEqual(none)
    await vi.waitFor(() => expect(asked).toHaveLength(2))
    expect(s.opened()).toEqual(none)
    expect(asked).toHaveLength(2)
    time += 31_000
    answers.ios = answers.android = 302
    expect(s.opened()).toEqual(none)
    await vi.waitFor(() => expect(s.get().open).toEqual({ ios: true, android: true }))
    time += 31_000
    expect(s.opened()).toEqual({ ios: true, android: true })
    await wait(20)
    expect(asked).toHaveLength(4)
    s.stop()

    asked = []
    const told = stores({ said: () => 'none', now: () => time })
    told.start()
    expect(told.opened()).toEqual(none)
    await wait(20)
    expect(asked).toHaveLength(0)
    told.stop()
  })

  it('never blocks waiting on a link that won’t answer', () => {
    updated()
    answers.ios = answers.android = 'hang'
    const s = stores()
    s.start()
    const began = Date.now()
    expect(s.opened()).toEqual(none)
    expect(Date.now() - began).toBeLessThan(100)
    s.stop()
  })

  it('writes down a store found open and never asks about it again', async () => {
    updated()
    const s = stores()
    s.start()
    answers.ios = 302
    await s.check()
    expect(s.get()).toEqual({ open: { ios: true, android: false }, announced: none })
    expect(asked.map((a) => a.path).sort()).toEqual(['/android', '/ios'])
    asked = []
    answers.ios = 404
    await s.check()
    expect(asked.map((a) => a.path)).toEqual(['/android'])
    // Kept across a restart, and still not taken back by a link that's gone again.
    expect(stores().open()).toEqual({ ios: true, android: false })
    s.stop()
  })

  it('keeps what it knew when there’s no answer', async () => {
    updated()
    const s = stores({ links: { ios: 'http://127.0.0.1:9/ios', android: `${base}/android` } })
    s.start()
    answers.android = 302
    await s.check()
    expect(s.open()).toEqual({ ios: false, android: true })
    s.stop()
  })

  it('on a brand-new Murmur, quietly announces what’s open the first time it hears, and only then', async () => {
    const s = stores()
    s.start()
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({ unasked: ['ios', 'android'] })
    answers.ios = 302
    await s.check()
    // iOS was already out when this Murmur started: not news. Android wasn't: when it comes, it is.
    expect(s.get()).toEqual({ open: { ios: true, android: false }, announced: { ios: true, android: false } })
    answers.android = 302
    await s.check()
    expect(s.get()).toEqual({ open: { ios: true, android: true }, announced: { ios: true, android: false } })
    s.stop()
  })

  it('on a brand-new Murmur, waits for an answer before deciding a store was already out', async () => {
    const s = stores({ links: { ios: 'http://127.0.0.1:9/ios', android: `${base}/android` } })
    s.start()
    await s.check()
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({ open: [], announced: [], unasked: ['ios'] })
    s.stop()
  })

  it('on an updated Murmur, leaves the announcing to the app', async () => {
    updated()
    const s = stores()
    s.start()
    answers.ios = 302
    answers.android = 302
    await s.check()
    expect(s.get()).toEqual({ open: { ios: true, android: true }, announced: none })
    s.stop()
  })

  it('runs shortly after start and again later, then stops for good once both are open', async () => {
    updated()
    // (At 30, 130, 230 ms after start.)
    const s = stores({ firstMs: 30, everyMs: 100, random: () => 0.5 })
    s.start()
    await wait(15)
    expect(asked).toEqual([])
    await vi.waitFor(() => expect(asked.length).toBe(2))
    answers.ios = 302
    await vi.waitFor(() => expect(asked.length).toBe(4))
    // (Asked is when it goes out; open, once its answer is read.)
    await vi.waitFor(() => expect(s.open()).toEqual({ ios: true, android: false }))
    answers.android = 302
    await vi.waitFor(() => expect(asked.length).toBe(5))
    await vi.waitFor(() => expect(s.open()).toEqual({ ios: true, android: true }))
    await wait(150)
    expect(asked.length).toBe(5)
    // And a restart doesn't ask again either.
    const again = stores({ firstMs: 1 })
    again.start()
    await wait(30)
    expect(asked.length).toBe(5)
    s.stop()
    again.stop()
  })

  it('stops when told', async () => {
    updated()
    const s = stores({ firstMs: 20, everyMs: 20 })
    s.start()
    s.stop()
    await wait(60)
    expect(asked).toEqual([])
  })
})

describe('announcing', () => {
  it('is kept per store, owner-only, and never moves back', () => {
    updated()
    const s = stores()
    s.start()
    expect(s.announce(['ios']).announced).toEqual({ ios: true, android: false })
    expect(s.announce(['android']).announced).toEqual({ ios: true, android: true })
    expect(stores().get().announced).toEqual({ ios: true, android: true })
    if (process.platform !== 'win32') expect(statSync(file()).mode & 0o777).toBe(0o600)
    s.stop()
  })

  it('reads a broken file as nothing known', () => {
    writeFileSync(file(), 'not json')
    expect(stores().get()).toEqual({ open: none, announced: none })
    writeFileSync(file(), '{"open":["windows",3],"announced":"ios"}')
    expect(stores().get()).toEqual({ open: none, announced: none })
  })
})

describe('/murmur/stores, and /murmur/anywhere', () => {
  let murmur: RunningServer | undefined
  afterEach(async () => {
    await murmur?.close()
    murmur = undefined
  })
  const start = async (env: Record<string, string> = {}) =>
    (murmur = await startServer({ port: 0, host: '127.0.0.1', dataDir: dir, env: { HERMES_URL: 'http://127.0.0.1:9', ...env } }))
  const get = async (path = '/murmur/stores') => (await (await fetch(`${murmur!.url}${path}`)).json()) as Record<string, unknown>
  const post = (body: unknown) =>
    fetch(`${murmur!.url}/murmur/stores`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

  it('says which stores are open, here and with Devices', async () => {
    updated()
    await start({ MURMUR_APP_STORES: 'android' })
    expect(await get()).toEqual({ open: { ios: false, android: true }, announced: none })
    expect((await get('/murmur/anywhere')).stores).toEqual({ ios: false, android: true })
  })

  it('looks again in the background as Murmur is opened without blocking /murmur/anywhere', async () => {
    updated()
    murmur = await startServer({
      port: 0,
      host: '127.0.0.1',
      dataDir: dir,
      env: { HERMES_URL: 'http://127.0.0.1:9' },
      stores: { links: { ios: `${base}/ios`, android: `${base}/android` }, firstMs: 60_000, everyMs: 60_000 },
    })
    expect((await get('/murmur/anywhere')).stores).toEqual({ ios: false, android: false })
    await vi.waitFor(() => expect(asked.map((a) => a.path).sort()).toEqual(['/android', '/ios']))
    // Asked a moment ago: a page's second question doesn't ask the links again.
    answers.ios = 302
    expect((await get('/murmur/anywhere')).stores).toEqual({ ios: false, android: false })
    await wait(20)
    expect(asked).toHaveLength(2)
  })

  it('checks the links by itself once started, and says so with Devices', async () => {
    updated()
    answers.ios = 302
    murmur = await startServer({
      port: 0,
      host: '127.0.0.1',
      dataDir: dir,
      env: { HERMES_URL: 'http://127.0.0.1:9' },
      stores: { links: { ios: `${base}/ios`, android: `${base}/android` }, firstMs: 20, everyMs: 60_000 },
    })
    expect((await get()).open).toEqual({ ios: false, android: false })
    await wait(150)
    expect((await get()).open).toEqual({ ios: true, android: false })
    expect((await get('/murmur/anywhere')).stores).toEqual({ ios: true, android: false })
    expect(await get()).toEqual({ open: { ios: true, android: false }, announced: none })
  })

  it('keeps what’s been announced across a restart, and turns away what isn’t a store', async () => {
    updated()
    await start({ MURMUR_APP_STORES: 'ios,android' })
    const res = await post({ announced: ['ios'] })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { announced: unknown }).announced).toEqual({ ios: true, android: false })
    for (const body of [{}, { announced: [] }, { announced: ['windows'] }, { announced: 'ios' }]) expect((await post(body)).status).toBe(422)
    await murmur!.close()
    murmur = undefined
    await start({ MURMUR_APP_STORES: 'none' })
    expect(await get()).toEqual({ open: none, announced: { ios: true, android: false } })
  })

  it('answers 500 when announced stores cannot be written to disk', async () => {
    updated()
    await start({ MURMUR_APP_STORES: 'ios' })
    // Replace stores.json with a directory so atomic rename into place fails.
    rmSync(file(), { force: true })
    mkdirSync(file())
    expect((await post({ announced: ['ios'] })).status).toBe(500)
  })
})
