// @vitest-environment node
import { afterAll, beforeAll, beforeEach, expect } from 'vitest'
import type { Page, WebSocketRoute } from 'playwright'
import { inBrowser, openBrowser } from '@/ui/browser-page'

// What's said about the connection, and when, as a phone sees it: put away, picked up again, out of reach. The notice
// says it, and Home's list where chats are missing. Other screens keep what they had.

declare global {
  /** Everything that has been said since that was last read. */
  var notices: string[]
  /** What the page has asked for and isn't answered yet. */
  var asking: number
}

let page: Page
/** Whether Murmur's server can be reached, and Hermes behind it. */
let murmur = true
let hermes = true
/** Whether a sign-in in front of Murmur has run out. */
let signedOut = false
let socket: WebSocketRoute | undefined
/** The chats Hermes has, and what it has been asked for them. */
let chats: string[]
let asked: string[]
/** What else it knows, by where that's asked for. */
const known: Record<string, unknown> = {
  '/learning/graph': { memory: [{ source: 'profile', body: 'Lives in Lisbon' }] },
  '/skills': [{ name: 'weekly-groceries', provenance: 'agent', enabled: true }],
  '/cron/jobs': [{ id: 'watering', name: 'Morning watering', prompt: 'Water the plants', enabled: true, created_at: '2026-01-01T00:00:00Z' }],
  '/messaging/platforms': { platforms: [{ id: 'telegram', enabled: true, configured: true, state: 'connected' }] },
  '/model/options': { providers: [{ slug: 'openai', name: 'OpenAI', models: ['gpt-5'], authenticated: true, is_current: true }] },
}

beforeAll(async () => {
  page = await openBrowser(new URL('./connection-banner.page.tsx', import.meta.url), { reducedMotion: 'reduce' })
  await page.routeWebSocket('wss://murmur.test/hermes/api/ws*', (dialed) => {
    if (!murmur || !hermes || signedOut) return void dialed.close()
    socket = dialed
    dialed.send(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: {} } }))
    dialed.onMessage((message) => {
      const { id, method } = JSON.parse(String(message))
      if (method === 'profiles.list') dialed.send(JSON.stringify({ jsonrpc: '2.0', id, result: { profiles: [] } }))
      if (method === 'session.list') dialed.send(JSON.stringify({ jsonrpc: '2.0', id, result: { sessions: [] } }))
    })
  })
  await page.route('**/murmur/**', (route) => (signedOut ? route.fulfill({ status: 401 }) : murmur ? route.fulfill({ json: {} }) : route.abort()))
  await page.route('**/hermes/api/**', (route) => {
    const { pathname, searchParams } = new URL(route.request().url())
    if (!murmur) return route.abort()
    if (!hermes) return route.fulfill({ status: 502, json: { error: 'hermes_unreachable' } })
    const answer = known[pathname.slice('/hermes/api'.length)]
    if (answer) return route.fulfill({ json: answer })
    if (!pathname.endsWith('/sessions') || searchParams.has('source')) return route.fulfill({ status: 404, json: {} })
    asked.push(pathname)
    const sessions = chats.map((title, i) => ({ id: title, title, profile: 'default', message_count: 2, last_active: 1_700_000_000 - i }))
    return route.fulfill({ json: { sessions, total: sessions.length } })
  })
  await page.addInitScript(() => {
    let front = true
    Object.defineProperty(document, 'visibilityState', { get: () => (front ? 'visible' : 'hidden') })
    Object.defineProperty(document, 'hidden', { get: () => !front })
    addEventListener('test:front', (event) => {
      front = (event as CustomEvent<boolean>).detail
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
    })
    globalThis.asking = 0
    const { fetch, WebSocket } = globalThis
    globalThis.fetch = (...ask) => (asking++, fetch(...ask).finally(() => asking--))
    globalThis.WebSocket = class extends WebSocket {
      constructor(url: string | URL) {
        super(url)
        asking++
        void Promise.race(['open', 'close'].map((end) => new Promise((done) => this.addEventListener(end, done)))).then(() => asking--)
      }
    }
    globalThis.notices = []
    new MutationObserver(() => {
      for (const { textContent: words } of document.querySelectorAll('[data-connection-notice], ul ~ p'))
        if (words && !notices.includes(words)) notices.push(words)
    }).observe(document, { subtree: true, childList: true, characterData: true })
  })
  await page.clock.install()
}, 60_000)
afterAll(() => page?.context().browser()?.close())
beforeEach(async () => {
  if (!page) return
  murmur = hermes = true
  signedOut = false
  socket = undefined
  chats = ['Ferry to Naxos']
  asked = []
  await page.goto('https://murmur.test/')
  await expect.poll(() => socket).toBeDefined()
  await page.getByText('Ferry to Naxos').waitFor()
})

const front = (yes: boolean) => page.evaluate((yes) => void dispatchEvent(new CustomEvent('test:front', { detail: yes })), yes)
/** Lets time go by, with an answer to everything that's asked on the way. */
async function pass(seconds: number, step = 0.25) {
  for (let gone = 0; gone < seconds; gone += step) {
    await page.clock.runFor(step * 1000)
    await expect.poll(() => page.evaluate(() => asking), { interval: 5 }).toBe(0)
  }
}
async function drop() {
  await socket!.close()
  socket = undefined
}
const said = () => page.evaluate(() => notices.splice(0).join(' | '))
/** Lets time go by until the words are there. */
async function reads(words: string) {
  await expect.poll(async () => (await pass(2, 2), page.getByText(words).count()), { interval: 5 }).toBeGreaterThan(0)
}

inBrowser('says nothing when the connection went while the phone slept and is soon back, with what’s new', async () => {
  await front(false)
  murmur = false
  await drop()
  await pass(20)
  chats.unshift('Rooms in Naxos')
  await front(true)
  await pass(1)
  murmur = true
  await pass(4)
  expect(socket).toBeDefined()
  expect(await said()).toBe('')
  expect(await page.getByText('Rooms in Naxos').count()).toBe(1)
  // Lost on its way, the list is asked for again as it was, not agent by agent.
  expect(new Set(asked)).toEqual(new Set(['/hermes/api/profiles/sessions']))
})

inBrowser('asks again for the chats that got lost on their way over a connection that’s still there', async () => {
  await front(false)
  await pass(20)
  chats.unshift('Rooms in Naxos')
  murmur = false
  await front(true)
  await pass(0.5)
  murmur = true
  await pass(1.5)
  expect(await page.getByText('Rooms in Naxos').count()).toBe(1)
  expect(await said()).toBe('')
})

inBrowser('says that chats are missing once it lasts, until they’re there', async () => {
  await front(false)
  murmur = false
  await drop()
  await pass(20)
  chats.unshift('Rooms in Naxos')
  await front(true)
  await pass(6)
  expect(await said()).toContain('Can’t reach all your chats right now.')
  murmur = true
  await pass(4)
  expect(await page.getByText('Can’t reach all your chats').count()).toBe(0)
  expect(await page.getByText('Rooms in Naxos').count()).toBe(1)
  await said()
  // The next time starts over, and only counts while someone's looking.
  await front(false)
  await pass(20)
  murmur = false
  await front(true)
  await pass(2)
  await front(false)
  await pass(20)
  await front(true)
  await pass(0.5)
  expect(await said()).not.toContain('Can’t reach all your chats')
})

inBrowser('never takes chats it can’t ask for yet for none', async () => {
  murmur = false
  await page.goto('https://murmur.test/')
  await pass(2)
  expect(await said()).toBe('')
  await pass(4)
  expect(await said()).toContain('Can’t reach all your chats right now.')
  murmur = true
  await pass(5)
  expect(await said()).not.toContain('No chats yet')
  expect(await page.getByText('Ferry to Naxos').count()).toBe(1)
})

inBrowser('says nothing while the phone finds its network', async () => {
  await front(false)
  await pass(20)
  await page.context().setOffline(true)
  chats.unshift('Rooms in Naxos')
  await front(true)
  await pass(2)
  await page.context().setOffline(false)
  await pass(2)
  expect(await said()).toBe('')
  expect(await page.getByText('Rooms in Naxos').count()).toBe(1)
})

inBrowser('says what’s out of reach once it stays so, and that it’s back, with nothing else between', async () => {
  murmur = false
  await drop()
  await pass(2)
  expect(await said()).toBe('')
  await pass(2)
  expect(await said()).toContain('Can’t reach your agent')
  murmur = true
  await pass(5)
  const words = await said()
  expect(words).toContain('Connected')
  expect(words).not.toContain('Hermes')
})

inBrowser('stays with the way to sign in while you’re signed out, and takes it', async () => {
  signedOut = true
  await drop()
  await pass(4)
  expect(await said()).toContain('You’ve been signed out')
  // It doesn't go out of the way, as it does when there's nothing to be done.
  await pass(30)
  const signIn = page.getByRole('status').getByRole('button', { name: 'Sign in' })
  expect(await signIn.isVisible()).toBe(true)
  signedOut = false
  const again = page.waitForEvent('framenavigated')
  await signIn.click()
  await again
  await expect.poll(() => socket).toBeDefined()
  expect(await page.getByText('You’ve been signed out').count()).toBe(0)
})

inBrowser('blames Hermes only once it has had its time since Murmur is back', async () => {
  murmur = false
  await drop()
  await pass(4)
  await said()
  murmur = true
  hermes = false
  await pass(9)
  const words = await said()
  expect(words).toContain('Reconnecting to Hermes…')
  expect(words).not.toContain('Can’t reach Hermes')
  await pass(12)
  expect(await said()).toContain('Can’t reach Hermes')
})

inBrowser('says which name can’t be found, not to check on a Hermes that may well be running, and keeps up with why', async () => {
  const main = { id: 'main', name: 'hermes.tail1234.ts.net', url: 'https://hermes.tail1234.ts.net', managed: false, source: 'saved', mode: 'token', status: 'unreachable' }
  const list = '**/murmur/connections'
  let lost = true
  await page.route(list, (route) => route.fulfill({ json: { connections: [{ ...main, ...(lost && { nameNotFound: true }) }] } }))
  hermes = false
  await page.goto('https://murmur.test/')
  await pass(10)
  const words = await said()
  expect(words).toContain('Murmur can’t find “hermes.tail1234.ts.net” right now. It keeps trying.')
  expect(words).not.toContain('Make sure')
  // Its name is known again, and nothing answers there yet.
  lost = false
  await pass(13)
  expect(await said()).toContain('Make sure Hermes is running. Murmur keeps trying.')
  await page.unroute(list)
})

/** Opens another screen in place of Home. */
async function open(screen: string, words: string) {
  await page.goto('https://murmur.test/#' + screen)
  await page.reload()
  await page.getByText(words).first().waitFor()
}
/** Opens another screen while Murmur is out of reach. */
async function openAway(screen: string) {
  murmur = false
  await page.goto('https://murmur.test/#' + screen)
  await page.reload()
  await pass(3)
}
/** Put away for a minute, and asking in vain as it's picked up again. */
async function returnInVain() {
  await front(false)
  await page.clock.fastForward(60_000)
  murmur = false
  await front(true)
  await pass(3)
}

inBrowser.each([
  ['skills', 'Weekly groceries'],
  ['models', 'OpenAI'],
])('keeps the %s it had when asking again fails', async (screen, words) => {
  await open(screen, words)
  await returnInVain()
  expect(await page.getByText(words).count()).toBeGreaterThan(0)
})

inBrowser('never takes routines it can’t ask for yet for none', async () => {
  await openAway('routines')
  await reads('Can’t load Buddy’s routines right now.')
  murmur = true
  await reads('Morning watering')
  await page.getByText('Morning watering').click()
  // Nor its results, which this Hermes won't say.
  await reads('Can’t load the results right now.')
})

inBrowser('never takes chats it can’t ask for yet for none in the sidebar either', async () => {
  await openAway('sidebar')
  await reads('Can’t load chats right now.')
  expect(await page.getByText('Start a chat').count()).toBe(0)
  murmur = true
  await reads('Ferry to Naxos')
})

inBrowser('never offers to connect an app it can’t check', async () => {
  await openAway('messaging')
  expect(await page.getByText('Can’t check right now').count()).toBe(3)
  await page.getByRole('button', { name: 'Telegram' }).click()
  await reads('Can’t check Buddy’s Telegram right now.')
  murmur = true
  await reads('Disconnect Telegram')
})

inBrowser('keeps what’s being written when asking again fails', async () => {
  await open('memory', 'Lives in Lisbon')
  await page.getByText('Lives in Lisbon').click()
  await page.getByRole('textbox').fill('Lives in Porto')
  await returnInVain()
  expect(await page.getByRole('textbox').inputValue({ timeout: 1000 })).toBe('Lives in Porto')
})
