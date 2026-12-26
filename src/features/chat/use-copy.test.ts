// @vitest-environment node
import { afterAll, beforeAll, expect } from 'vitest'
import type { Page } from 'playwright'
import { inBrowser, openBrowser } from '@/ui/browser-page'

// Copying where Murmur is most often open: umbrel.local, plain http, with no `navigator.clipboard`.

let page: Page
beforeAll(async () => {
  page = await openBrowser(new URL('./use-copy.page.tsx', import.meta.url), { reducedMotion: 'reduce' })
}, 60_000)
afterAll(() => page?.context().browser()?.close())

const button = (name: string) => page.getByRole('button', { name, exact: true })
const field = () => page.getByLabel('Paste here')

inBrowser.each(['page', 'sheet'])('pastes what a %s’s Copy button copied, not what was copied before it', async (where) => {
  await page.goto('http://umbrel.local/' + where)
  await field().fill('482913')
  await field().press('ControlOrMeta+A')
  await field().press('ControlOrMeta+C')
  await button('Copy').click()
  await button('Copied').waitFor()
  await field().fill('')
  await field().press('ControlOrMeta+V')
  expect(await field().inputValue()).toBe('murmur://anywhere/code')
})

inBrowser('says Copied only when it was', async () => {
  await page.goto('http://umbrel.local/sheet')
  // A browser that says yes to the command and copies nothing.
  await page.evaluate(() => { document.execCommand = () => true })
  await button('Copy').click()
  await page.waitForTimeout(200)
  expect(await button('Copied').count()).toBe(0)
})
