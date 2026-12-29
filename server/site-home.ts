// Where a site's pages really are. People write "bestbuy.com", and all of that
// shop is at www.bestbuy.com. To Hermes those are two sites, and it fills a
// login, a card or an address in only on the one it was saved for, so saved as
// written it would never be used (src/state/vault.ts).
//
//   GET /murmur/site-home?host=bestbuy.com → {host: "www.bestbuy.com"}
//
// The site is asked for its home page, as it is for an icon (site-icons.ts),
// and all that's read is where that sends a browser. It's taken at its word
// about its own "www." alone, which only its owner can answer for: wherever
// else an address leads, and when the site doesn't answer, it stands as written.

import type http from 'node:http'
import https from 'node:https'
import { reply } from './http.ts'
import { AGENT, publicOnly, siteName } from './site-icons.ts'

/** Someone's waiting on Save meanwhile. */
const ASK_MS = 3000

/** The same site by its other name: "www.bestbuy.com" for "bestbuy.com", and back. */
const otherName = (host: string) => (host.startsWith('www.') ? host.slice(4) : `www.${host}`)

/** Where the site's home page sends a browser, if anywhere. */
function sentTo(host: string) {
  const home = new URL(`https://${host}/`)
  return new Promise<string | undefined>((done) => {
    const headers = { 'user-agent': AGENT, accept: 'text/html,application/xhtml+xml' }
    const req = https.get(home, { lookup: publicOnly, signal: AbortSignal.timeout(ASK_MS), headers }, (res) => {
      res.destroy()
      const to = res.headers.location
      done(to && URL.canParse(to, home) ? new URL(to, home).hostname : undefined)
    })
    req.on('error', () => done(undefined))
  })
}

export async function handleSiteHome(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  if (url.pathname !== '/murmur/site-home') return false
  if (req.method !== 'GET') return reply(res, 405, { error: 'method_not_allowed' })
  const host = siteName(url.searchParams.get('host'))
  if (!host) return reply(res, 404, { error: 'not_found' })
  const other = otherName(host)
  return reply(res, 200, { host: (await sentTo(host)) === other ? other : host })
}
