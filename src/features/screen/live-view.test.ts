// @vitest-environment node
import { afterAll, beforeAll, beforeEach, expect } from 'vitest'
import type { Page, WebSocketRoute } from 'playwright'
import { inBrowser, openBrowser } from '@/ui/browser-page'

// The pointer on the agent's browser while you have it: where your mouse or finger is, and otherwise off the page, where
// it holds no tooltip open. (It's moved and drawn through parts of noVNC that aren't meant for it: see novnc.d.ts.)

const W = 1440
const H = 900
const screen = {
  profile: 'default', profile_key: 'default', running: true, installed: true, geometry: `${W}x${H}`,
  lease: { holder: 'human', viewer_hash: 'you' },
}
const answers: Record<string, unknown> = {
  'display.status': screen,
  'display.observe': { ...screen, ticket: 'ticket', path: '/api/display', viewer_id: 'viewer' },
  'display.lease.acquire': { lease: screen.lease },
  'display.lease.release': { lease: { holder: 'agent' } },
}

let mouse: Page
let phone: Page
/** What the agent's screen heard of its pointer and its keys, and what Hermes was asked, in order. */
let heard: ({ x: number; y: number } | string)[]
/** The connection to the agent's screen. */
let link: WebSocketRoute

/** An agent's screen, as far as its viewer needs one: nothing on it, and an arrow for its pointer. */
function serve(viewer: WebSocketRoute) {
  const send = (...parts: (number | number[])[]) =>
    viewer.send(Buffer.from(parts.flatMap((part) => (typeof part === 'number' ? [part >> 8, part & 255] : part))))
  const hello = [
    () => send([1, 1]),
    () => send([0, 0, 0, 0]),
    () => {
      send(W, H, [32, 24, 0, 1], 255, 255, 255, [16, 8, 0, 0, 0, 0], [0, 0, 0, 0])
      // The arrow: 16 by 16, its tip at (5, 5).
      send([0, 0], 1, 5, 5, 16, 16, [255, 255, 255, 17], Array(16 * 16 * 4 + 16 * 2).fill(255))
    },
  ]
  link = viewer
  viewer.send(Buffer.from('RFB 003.008\n'))
  viewer.onMessage((message) => {
    const answer = hello.shift()
    if (answer) return answer()
    const said = Buffer.from(message as Buffer)
    if (said[0] === 5) heard.push({ x: said.readUInt16BE(2), y: said.readUInt16BE(4) })
    if (said[0] === 4 && said[1]) heard.push(String.fromCodePoint(said.readUInt32BE(4)))
  })
}

beforeAll(async () => {
  const entry = new URL('./live-view.page.tsx', import.meta.url)
  const pages = await Promise.all([
    openBrowser(entry, { viewport: { width: W, height: H } }),
    openBrowser(entry, { viewport: { width: 390, height: 844 }, hasTouch: true }),
  ])
  for (const page of pages) {
    await page.routeWebSocket('wss://murmur.test/hermes/api/ws*', (gateway) => {
      gateway.send(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: {} } }))
      gateway.onMessage((message) => {
        const { id, method } = JSON.parse(String(message))
        heard.push(method)
        gateway.send(JSON.stringify({ jsonrpc: '2.0', id, result: answers[method] ?? {} }))
      })
    })
    await page.routeWebSocket('wss://murmur.test/hermes/api/display*', serve)
    // (noVNC looks for a socket's parts on its own class, where Playwright's stand-in doesn't have them.)
    await page.addInitScript(() => {
      const { constructor: _, ...parts } = Object.getOwnPropertyDescriptors(Object.getPrototypeOf(WebSocket.prototype))
      Object.defineProperties(WebSocket.prototype, parts)
    })
  }
  ;[mouse, phone] = pages
}, 60_000)
afterAll(() => Promise.all([mouse, phone].map((page) => page?.context().browser()?.close())))
beforeEach(() => void (heard = []))

/** Where the pointer is on the agent's screen: in the corner under its browser, or on the page. */
function pointer() {
  const at = heard.findLast((what) => typeof what === 'object')
  return at && (at.x === 0 && at.y > H - 5 ? 'away' : 'on the page')
}

inBrowser('leaves the page as you take over, as your mouse leaves the picture, and before you hand it back', async () => {
  await mouse.goto('https://murmur.test/')
  await expect.poll(pointer).toBe('away')
  await mouse.mouse.move(W / 2, H / 2)
  await expect.poll(pointer).toBe('on the page')
  await mouse.mouse.move(W / 2, 20, { steps: 5 })
  await expect.poll(pointer).toBe('away')
  // With a key, say, the mouse still on it.
  await mouse.mouse.move(W / 2, H / 2)
  await expect.poll(pointer).toBe('on the page')
  await mouse.evaluate('giveBack()')
  heard.length = heard.indexOf('display.lease.release')
  expect(pointer()).toBe('away')
})

inBrowser('leaves the page with a finger that ends its swipe outside the picture', async () => {
  const devtools = await phone.context().newCDPSession(phone)
  const swipe = async (...ys: number[]) => {
    for (const [i, y] of ys.entries())
      await devtools.send('Input.dispatchTouchEvent', { type: i ? 'touchMove' : 'touchStart', touchPoints: [{ x: 200, y }] })
    await devtools.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await phone.goto('https://murmur.test/')
  await expect.poll(pointer).toBe('away')
  heard = []
  await swipe(360, 420, 480)
  await expect.poll(pointer).toBe('on the page')
  await swipe(360, 420, 480, 700)
  await expect.poll(pointer).toBe('away')
  expect(heard.filter((what) => typeof what === 'object' && what.x === 0)).toHaveLength(1)
})

inBrowser('is drawn where you tap, also on a page the phone’s keyboard has pushed up', async () => {
  await phone.goto('https://murmur.test/')
  await expect.poll(pointer).toBe('away')
  for (const { x, y, pushed, safari = false } of [
    { x: 200, y: 420, pushed: 0 },
    { x: 300, y: 440, pushed: 155 },
    { x: 220, y: 260, pushed: 155, safari: true },
  ]) {
    await phone.evaluate(({ pushed, safari }) => {
      Object.defineProperty(visualViewport, 'offsetTop', { configurable: true, value: pushed })
      // There a place counts from the top of what you see, and what's fixed to the page is that much further up.
      document.body.style.transform = safari ? `translateY(-${pushed}px)` : ''
    }, { pushed, safari })
    await phone.touchscreen.tap(x, y)
    await expect.poll(() => phone.locator('body > canvas').boundingBox()).toMatchObject({ x: x - 5, y: y - 5 })
  }
})

inBrowser('says who has it in full, between a phone’s status bar and the picture', async () => {
  const devtools = await phone.context().newCDPSession(phone)
  await devtools.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59 } })
  await phone.goto('https://murmur.test/')
  const [title, line, picture] = await Promise.all(
    ['h2', 'header p', 'header + *'].map(async (part) => (await phone.locator(`[data-screen-viewer] ${part}`).boundingBox())!),
  )
  expect(title.y).toBeGreaterThan(59)
  expect(line.y + line.height).toBeLessThan(picture.y)
})

inBrowser('has a key for the phone’s keyboard that also puts it away, and that knows when the phone has', async () => {
  await phone.goto('https://murmur.test/')
  const key = phone.getByRole('button', { name: /keyboard/i })
  const says = () => key.getAttribute('aria-label')
  // As an iPhone taps: a mouse press that moves the focus, unless it's told not to, and then the click.
  const press = () =>
    key.evaluate((el: HTMLElement) => {
      if (el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))) el.focus()
      el.click()
    })
  for (const next of ['Hide keyboard', 'Keyboard', 'Hide keyboard']) {
    await press()
    await expect.poll(says).toBe(next)
  }
  // On Android a keyboard gives its room back for a moment while the phone is turned, and for good when the phone's own
  // key puts it away. The field has the focus all the while.
  for (const [height, next] of [[570, 'Hide keyboard'], [844, 'Keyboard'], [570, 'Hide keyboard'], [844, 'Keyboard']] as const) {
    await phone.evaluate((height) => {
      Object.defineProperty(visualViewport, 'height', { configurable: true, value: height })
      visualViewport!.dispatchEvent(new Event('resize'))
      return new Promise(requestAnimationFrame)
    }, height)
    await expect.poll(says).toBe(next)
  }
  // Only a field that's given the focus anew brings it up again.
  const anew = phone.evaluate(() => new Promise<void>((given) => addEventListener('focusin', () => given(), { once: true })))
  await press()
  await anew
})

/** What the agent's screen has been typed. */
const typed = () => heard.filter((what) => typeof what === 'string' && what.length === 1).join('')

inBrowser('types on once a dropped connection is back, and nothing twice', async () => {
  await phone.goto('https://murmur.test/')
  await expect.poll(pointer).toBe('away')
  await phone.getByRole('button', { name: 'Keyboard' }).click()
  await phone.keyboard.type('ab')
  await expect.poll(typed).toBe('ab')
  heard = []
  await link.close()
  await expect.poll(pointer).toBe('away')
  await phone.keyboard.type('c')
  await expect.poll(typed).toBe('c')
})

inBrowser('has a phone’s keys on every touch screen, however wide', async () => {
  await phone.setViewportSize({ width: 1180, height: 820 })
  await phone.goto('https://murmur.test/')
  await expect.poll(pointer).toBe('away')
  await phone.getByRole('button', { name: 'Keyboard' }).click()
  await phone.keyboard.type('a')
  await expect.poll(typed).toBe('a')
})

inBrowser('puts the keyboard away with a tap beside the page: on a phone held sideways it covers the keys', async () => {
  await phone.setViewportSize({ width: 844, height: 390 })
  await phone.goto('https://murmur.test/')
  await phone.getByRole('button', { name: 'Keyboard', exact: true }).click()
  await phone.getByRole('button', { name: 'Hide keyboard' }).waitFor()
  // (Only the touch: an iPhone moves no focus with a tap on nothing in particular.)
  await phone.locator('[data-screen-viewer] h2').dispatchEvent('pointerdown')
  await phone.getByRole('button', { name: 'Keyboard', exact: true }).waitFor()
})
