// @vitest-environment node
import { afterAll, beforeAll, expect } from 'vitest'
import type { Page } from 'playwright'
import { inBrowser, openBrowser } from '@/ui/browser-page'

let page: Page
beforeAll(async () => {
  page = await openBrowser(new URL('./back.page.tsx', import.meta.url), { viewport: { width: 375, height: 812 } })
  // Murmur's Android app, which hears whether the next Back is the page's, and otherwise puts Murmur away.
  await page.addInitScript(() => {
    const told: boolean[] = []
    Object.assign(window, { told, murmurNative: { platform: 'android', version: '1', back: (ours: boolean) => told.push(ours) } })
  })
}, 60_000)
afterAll(() => page?.context().browser()?.close())

const open = (path: string) => page.goto('https://murmur.test' + path)
const press = (name: string) => page.getByRole('button', { name, exact: true }).click()
const follow = (name: string) => page.getByRole('link', { name, exact: true }).click()
const told = () => page.evaluate(() => (window as unknown as { told: boolean[] }).told)
/** Back, as the app hands it over. True when the page had a use for it. */
const back = () => page.evaluate(() => !dispatchEvent(new Event('murmur:back', { cancelable: true })))
const views = async () => ({
  at: new URL(page.url()).pathname,
  sheet: await page.locator('[data-sheet][data-state=open]').count(),
  second: await page.getByRole('button', { name: 'Delete', exact: true }).count(),
  asking: await page.getByRole('alertdialog').count(),
})
const shows = (now: Awaited<ReturnType<typeof views>>) => expect.poll(views).toEqual(now)

inBrowser('takes back what’s open one at a time, then each screen, and leaves Murmur from Home', async () => {
  await open('/')
  expect(await back()).toBe(false)
  await follow('A')
  await follow('B')
  for (const name of ['Sheet', 'Second view', 'Delete']) await press(name)
  await shows({ at: '/chat/b', sheet: 1, second: 0, asking: 1 })
  expect(await back()).toBe(true)
  await shows({ at: '/chat/b', sheet: 1, second: 1, asking: 0 })
  expect(await back()).toBe(true)
  await shows({ at: '/chat/b', sheet: 1, second: 0, asking: 0 })
  // (The second is for the screen already, while the sheet's still on its way down.)
  expect(await back()).toBe(true)
  expect(await back()).toBe(true)
  await shows({ at: '/chat/a', sheet: 0, second: 0, asking: 0 })
  expect(await back()).toBe(true)
  await shows({ at: '/', sheet: 0, second: 0, asking: 0 })
  expect(await back()).toBe(false)
  expect(await told()).toEqual([true, false])
})

inBrowser('gives every move its slide, however soon the next one comes', async () => {
  await open('/')
  const slides = await page.evaluate(async () => {
    const start = document.startViewTransition.bind(document)
    let move: ViewTransition | undefined
    document.startViewTransition = (update) => (move = start(update))
    const tap = (name: string) => [...document.links].find((link) => link.textContent === name)!.click()
    const back = () => dispatchEvent(new Event('murmur:back', { cancelable: true }))
    const slides: (string | undefined)[] = []
    for (const go of [() => tap('A'), () => tap('B'), back, back]) {
      move = undefined
      go()
      while (!move) await new Promise(requestAnimationFrame)
      // (The next one comes as soon as this one has begun to slide.)
      await (move as ViewTransition).ready
      slides.push(document.documentElement.dataset.nav)
    }
    return slides
  })
  expect(slides).toEqual(['push', 'push', 'pop', 'pop'])
})

inBrowser('goes up to Home from a chat opened by itself', async () => {
  await open('/chat/a')
  await expect.poll(told).toEqual([true])
  expect(await back()).toBe(true)
  await shows({ at: '/', sheet: 0, second: 0, asking: 0 })
  await expect.poll(told).toEqual([true, false])
  expect(await back()).toBe(false)
})

inBrowser('takes back the agent picked on Home', async () => {
  await open('/')
  await press('Pick')
  expect(await told()).toEqual([true])
  expect(await back()).toBe(true)
  await expect.poll(told).toEqual([true, false])
  expect(new URL(page.url()).search).toBe('')
})

inBrowser('goes back a step, as Escape does', async () => {
  await open('/')
  const step = page.getByRole('heading')
  await press('Next')
  await press('Next')
  expect(await back()).toBe(true)
  await expect.poll(() => step.textContent()).toBe('Step 2')
  await page.keyboard.press('Escape')
  await expect.poll(() => step.textContent()).toBe('Step 1')
  expect(await back()).toBe(false)
})

inBrowser('leaves a keyboard’s Escape to close the whole sheet', async () => {
  await open('/chat/a')
  await press('Sheet')
  await press('Second view')
  await page.keyboard.press('Escape')
  await shows({ at: '/chat/a', sheet: 0, second: 0, asking: 0 })
})
