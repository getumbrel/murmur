import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createNews } from './news.ts'
import { startServer, type RunningServer } from './app.ts'

// What's new is remembered once per Murmur, in its data folder: fresh installs
// never see it, updates see it once, and the record only ever moves forward.

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'murmur-news-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const file = () => join(dir, 'news.json')
const news = () => createNews({ file, usedBefore: () => existsSync(join(dir, 'murmur.json')) })

describe('the record', () => {
  it('starts fresh in an empty data folder: nothing has been seen, and nothing is owed', () => {
    const n = news()
    n.start()
    expect(n.get()).toEqual({ seen: null, fresh: true })
  })

  it('starts as an update where Murmur ran before there was a record', () => {
    writeFileSync(join(dir, 'murmur.json'), '{"setupSeen":true}\n')
    const n = news()
    n.start()
    expect(n.get()).toEqual({ seen: null, fresh: false })
  })

  it('is made once: a restart after the first start doesn’t turn a fresh Murmur into an updated one', () => {
    news().start()
    // The first start's setup has written murmur.json by now.
    writeFileSync(join(dir, 'murmur.json'), '{}\n')
    const again = news()
    again.start()
    expect(again.get()).toEqual({ seen: null, fresh: true })
  })

  it('remembers what was seen, and stops being fresh', () => {
    const n = news()
    n.start()
    expect(n.see('0.18.0')).toEqual({ seen: '0.18.0', fresh: false })
    expect(news().get()).toEqual({ seen: '0.18.0', fresh: false })
  })

  it('never moves back: an older tab saying it saw an older release changes nothing', () => {
    const n = news()
    n.start()
    n.see('0.20.1')
    expect(n.see('0.18.0').seen).toBe('0.20.1')
    expect(n.see('0.21.0').seen).toBe('0.21.0')
    expect(n.get().seen).toBe('0.21.0')
  })

  it('is kept owner-only, like everything in the data folder', () => {
    const n = news()
    n.start()
    n.see('0.18.0')
    if (process.platform !== 'win32') expect(statSync(file()).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({ seen: '0.18.0' })
  })

  it('reads a hand-edited or broken file as nothing seen', () => {
    writeFileSync(file(), 'not json')
    expect(news().get()).toEqual({ seen: null, fresh: false })
    writeFileSync(file(), '{"seen":"<script>"}')
    expect(news().get()).toEqual({ seen: null, fresh: false })
  })
})

describe('/murmur/news', () => {
  let murmur: RunningServer | undefined
  afterEach(async () => {
    await murmur?.close()
    murmur = undefined
  })
  const start = async () => (murmur = await startServer({ port: 0, host: '127.0.0.1', dataDir: dir, env: { HERMES_URL: 'http://127.0.0.1:9' } }))
  const get = async () => (await fetch(`${murmur!.url}/murmur/news`)).json()
  const post = (body: unknown) =>
    fetch(`${murmur!.url}/murmur/news`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

  it('says a brand-new Murmur is fresh, even after its first start has written its settings', async () => {
    await start()
    expect(existsSync(join(dir, 'murmur.json'))).toBe(true)
    expect(await get()).toEqual({ seen: null, fresh: true })
    await murmur!.close()
    murmur = undefined
    await start()
    expect(await get()).toEqual({ seen: null, fresh: true })
  })

  it('says an updated Murmur has seen nothing yet, then keeps what it saw across a restart', async () => {
    writeFileSync(join(dir, 'murmur.json'), '{"setupSeen":true}\n')
    await start()
    expect(await get()).toEqual({ seen: null, fresh: false })
    const res = await post({ version: '0.18.0' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ seen: '0.18.0', fresh: false })
    await murmur!.close()
    murmur = undefined
    await start()
    expect(await get()).toEqual({ seen: '0.18.0', fresh: false })
  })

  it('turns away a version that isn’t one', async () => {
    await start()
    expect((await post({ version: '' })).status).toBe(422)
    expect((await post({ version: 'a b' })).status).toBe(422)
    expect((await post({})).status).toBe(422)
    expect(await get()).toEqual({ seen: null, fresh: true })
  })
})
