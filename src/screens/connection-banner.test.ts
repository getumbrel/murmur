// @vitest-environment node
import { afterAll, beforeAll, beforeEach, expect } from 'vitest'
import type { Page, WebSocketRoute } from 'playwright'
import { inBrowser, openBrowser } from '@/ui/browser-page'

// What the notice about the connection says, and when, as a phone sees it: put away, picked up again, out of reach.

declare global {
  /** Everything the notice has said since that was last read. */
  var notices: string[]
  /** What the page has asked for and isn't answered yet. */
  var asking: number
}

let page: Page
/** Whether Murmur's server can be reached, and Hermes behind it. */
let murmur = true
let hermes = true
let socket: WebSocketRoute | undefined

beforeAll(async () => {
  page = await openBrowser(new URL('./connection-banner.page.tsx', import.meta.url), { reducedMotion: 'reduce' })
  await page.routeWebSocket('wss://murmur.test/hermes/api/ws*', (dialed) => {
    if (murmur && hermes) socket = dialed
    else void dialed.close()
  })
  await page.route('**/murmur/**', (route) => (murmur ? route.fulfill({ json: {} }) : route.abort()))
  await page.addInitScript(() => {
    let front = true
    Object.defineProperty(document, 'visibilityState', { get: () => (front ? 'visible' : 'hidden') })
    Object.defineProperty(document, 'hidden', { get: () => !front })
    addEventListener('test:front', (event) => {
      front = (event as CustomEvent<boolean>).detail
      document.dispatchEvent(new Event('visibilitychange'))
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
      const words = document.querySelector('[data-connection-notice]')?.textContent ?? ''
      if (words && notices.at(-1) !== words) notices.push(words)
    }).observe(document, { subtree: true, childList: true, characterData: true })
  })
  await page.clock.install()
}, 60_000)
afterAll(() => page?.context().browser()?.close())
beforeEach(async () => {
  if (!page) return
  murmur = hermes = true
  socket = undefined
  await page.goto('https://murmur.test/')
  await expect.poll(() => socket).toBeDefined()
})

const front = (yes: boolean) => page.evaluate((yes) => void dispatchEvent(new CustomEvent('test:front', { detail: yes })), yes)
/** Lets time go by, with an answer to everything that's asked on the way. */
async function pass(seconds: number) {
  for (let i = 0; i < seconds * 4; i++) {
    await page.clock.runFor(250)
    await expect.poll(() => page.evaluate(() => asking), { interval: 5 }).toBe(0)
  }
}
async function drop() {
  await socket!.close()
  socket = undefined
}
const said = () => page.evaluate(() => notices.splice(0).join(' | '))

inBrowser('says nothing when the connection went while the phone slept and is soon back', async () => {
  await front(false)
  murmur = false
  await drop()
  await pass(20)
  await front(true)
  await pass(1)
  murmur = true
  await pass(4)
  expect(socket).toBeDefined()
  expect(await said()).toBe('')
})

inBrowser('says what’s out of reach once it stays so, and that it’s back, with nothing else between', async () => {
  murmur = false
  await drop()
  await pass(2)
  expect(await said()).toBe('')
  await pass(2)
  expect(await said()).toContain('Can’t reach Murmur')
  murmur = true
  await pass(5)
  const words = await said()
  expect(words).toContain('Connected')
  expect(words).not.toContain('Hermes')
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
