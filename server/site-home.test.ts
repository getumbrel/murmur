import { EventEmitter } from 'node:events'
import http from 'node:http'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { handleSiteHome } from './site-home.ts'
import { publicOnly } from './site-icons.ts'

describe('GET /murmur/site-home', () => {
  let server: http.Server
  let base: string

  beforeAll(async () => {
    server = http.createServer(async (req, res) => {
      if (!(await handleSiteHome(req, res, new URL(req.url ?? '/', 'http://x')))) res.writeHead(418).end()
    })
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterEach(() => vi.restoreAllMocks())
  afterAll(() => new Promise((done) => server.close(done)))

  /** Sites by where their home page sends a browser: nowhere for null, and one that isn't here doesn't answer. */
  const web = (sites: Record<string, string | null>) =>
    vi.spyOn(https, 'get').mockImplementation(((url: URL, _options: object, answer: (res: object) => void) => {
      const req = new EventEmitter()
      const to = sites[url.hostname]
      queueMicrotask(() => {
        if (to === undefined) req.emit('error', new Error('no answer'))
        else answer({ statusCode: to ? 301 : 200, headers: to ? { location: to } : {}, destroy() {} })
      })
      return req
    }) as unknown as typeof https.get)

  const homeOf = async (host: string) => {
    const res = await fetch(`${base}/murmur/site-home?host=${encodeURIComponent(host)}`)
    return res.ok ? ((await res.json()) as { host: string }).host : res.status
  }

  it('is at the “www.” a site sends everyone to, or at the name without it', async () => {
    const asked = web({ 'bestbuy.com': 'https://www.bestbuy.com/', 'smallshop.com': 'http://www.smallshop.com/en', 'www.github.com': 'https://github.com/' })
    expect(await homeOf('BestBuy.com')).toBe('www.bestbuy.com')
    expect(await homeOf('smallshop.com')).toBe('www.smallshop.com')
    expect(await homeOf('www.github.com')).toBe('github.com')
    // Only on the public internet, wherever a name says it is.
    expect(asked.mock.calls.every(([url, options]) => String(url).startsWith('https://') && (options as https.RequestOptions).lookup === publicOnly)).toBe(true)
  })

  it('stays as written where the site answers there, leads to another, or doesn’t answer', async () => {
    web({
      'github.com': null,
      'www.amazon.com': '/ref=home',
      'gmail.com': 'https://mail.google.com/',
      'example.org': 'https://www.example.org.sign-in.shop/',
      'shop.example.org': 'https://www.example.org/',
    })
    for (const host of ['github.com', 'www.amazon.com', 'gmail.com', 'example.org', 'shop.example.org', 'down.example.org'])
      expect(await homeOf(host)).toBe(host)
  })

  it('asks nothing for what isn’t a public site’s name', async () => {
    const asked = web({})
    for (const host of ['', 'localhost', 'umbrel.local', '192.168.1.1', 'shop.com:8443']) expect(await homeOf(host)).toBe(404)
    expect(asked).not.toHaveBeenCalled()
  })

  it('only answers GET', async () => {
    expect((await fetch(`${base}/murmur/site-home?host=github.com`, { method: 'POST' })).status).toBe(405)
    expect((await fetch(`${base}/murmur/other`)).status).toBe(418)
  })
})
