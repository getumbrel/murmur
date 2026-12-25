// @vitest-environment node
import { afterAll, beforeAll, expect } from 'vitest'
import type { CDPSession, Page } from 'playwright'
import { inBrowser, openBrowser } from '@/ui/browser-page'

let page: Page
let finger: CDPSession
beforeAll(async () => {
  page = await openBrowser(new URL('./taken.page.tsx', import.meta.url), { viewport: { width: 390, height: 844 }, hasTouch: true })
  finger = await page.context().newCDPSession(page)
}, 60_000)
afterAll(() => page?.context().browser()?.close())

const did = () => page.evaluate(() => (window as unknown as { did: string[] }).did)

inBrowser.each([
  // What it's on, where the finger lands, how far it goes, and what that does.
  ['the + menu', 'add', 'body', [-70, 0], 'closed'],
  ['a chat’s menu', 'chat', 'body', [-70, 0], 'closed'],
  ['one of Settings’ pages', 'settings', '.touch-none', [300, 0], 'back'],
  ['a memory', 'memory', 'li', [-260, 0], 'forgotten'],
  ['a routine', 'routine', 'li', [-120, 0], 'opened'],
  ['a chat’s row', 'row', 'li', [-260, 0], 'archived'],
  ['a sheet', 'sheet', '.cursor-grab', [0, 300], 'closed'],
  ['a photo', 'photo', '[data-lightbox]', [-150, 0], 'turned'],
] as const)('a finger on %s that Android takes for Back does nothing there', async (_, piece, at, [dx, dy], result) => {
  await page.goto('https://murmur.test/' + piece)
  const spot = page.locator(at).first()
  // (Once it's come to rest.)
  await spot.scrollIntoViewIfNeeded()
  const box = (await spot.boundingBox())!
  const x = dx < 0 ? box.x + box.width - 30 : box.x + box.width / 2
  const y = box.y + box.height / 2
  const go = async (end: 'touchCancel' | 'touchEnd') => {
    for (const way of [0, 0.1, 0.5, 1])
      await finger.send('Input.dispatchTouchEvent', { type: way ? 'touchMove' : 'touchStart', touchPoints: [{ x: x + dx * way, y: y + dy * way }] })
    await finger.send('Input.dispatchTouchEvent', { type: end, touchPoints: [] })
  }
  await go('touchCancel')
  // (Longer than any of them takes.)
  await page.waitForTimeout(700)
  expect(await did()).toEqual([])
  await go('touchEnd')
  await expect.poll(async () => [...new Set(await did())]).toEqual([result])
})
