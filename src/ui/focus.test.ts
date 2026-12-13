// @vitest-environment node
import { afterAll, beforeAll, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import config from '../../vite.config'
import tailwindcss from '@tailwindcss/vite'
import { chromium, type Browser, type Page } from 'playwright'

// Exercise actual layout and the browser's Tab order. Keep the page in memory,
// with no server or network, and skip where Playwright's Chromium isn't installed.
let browser: Browser | undefined
let page: Page

beforeAll(async () => {
  browser = await chromium.launch().catch(() => undefined)
  if (!browser) return
  const result = await build({
    configFile: false,
    oxc: { jsx: { development: false } },
    plugins: [tailwindcss({ optimize: false })],
    resolve: config.resolve,
    define: { ...config.define, 'process.env.NODE_ENV': '"production"' },
    logLevel: 'error',
    build: {
      write: false,
      minify: false,
      lib: { entry: fileURLToPath(new URL('./focus.page.tsx', import.meta.url)), formats: ['es'], fileName: 'focus' },
    },
  })
  const files = (Array.isArray(result) ? result[0] : result).output
  const entry = files.find((f) => f.type === 'chunk' && f.isEntry)!
  const css = files.find((f) => f.fileName.endsWith('.css'))!
  page = await browser.newPage({ viewport: { width: 375, height: 812 }, reducedMotion: 'reduce' })
  await page.context().addCookies([{ name: 'murmur_servers', value: 'a.b', url: 'https://murmur.test' }])
  await page.addInitScript(() => {
    const mode = new URLSearchParams(location.search).get('mode')
    if (!mode) return
    Object.defineProperty(navigator, 'userAgent', { value: mode === 'android' ? 'Android' : 'iPhone' })
    Object.defineProperty(navigator, 'share', { value: async () => {} })
    if (mode === 'installed') Object.defineProperty(navigator, 'standalone', { value: true })
    if (mode === 'ios' || mode === 'android') {
      Object.defineProperty(window, 'murmurNative', { value: { platform: mode } })
    }
  })
  await page.route('**/*', (route) => {
    const name = new URL(route.request().url()).pathname.slice(1)
    if (!name)
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><link rel="stylesheet" href="/${css.fileName}"><div id="root"></div><script type="module" src="/${entry.fileName}"></script>`,
      })
    if (name === 'Lisbon%2Etxt' || name === 'map.py')
      return route.fulfill({ contentType: 'text/plain', body: 'Walk to the river' })
    const file = files.find((f) => f.fileName === name)
    if (!file) return route.fulfill({ status: 404 })
    return file.type === 'chunk'
      ? route.fulfill({ contentType: 'text/javascript', body: file.code })
      : route.fulfill({ contentType: 'text/css', body: Buffer.from(file.source) })
  })
}, 60_000)
afterAll(async () => browser?.close())

const open = (scene: string) => page.goto('https://murmur.test/?scene=' + scene)
const button = (name: string) => page.getByRole('button', { name, exact: true })
const key = (key: string) => page.keyboard.press(key)
const focus = () => page.evaluate(() => document.activeElement?.textContent)
const notice = () => page.locator('[data-sonner-toast]:focus-within[data-expanded=true][data-visible=true]')

it.for(['picker', 'search'])('keeps both servers in sight in %s even at the largest size', async (scene, { skip }) => {
  if (!browser) return skip()
  await open(scene)
  for (const size of ['normal', 'largest']) {
    await page.evaluate((size) => {
      document.documentElement.dataset.textSize = size
    }, size)
    await page
      .locator(scene === 'picker' ? 'button' : '[role=option]')
      .first()
      .waitFor()
    await page.evaluate(() => document.fonts.ready)
    for (const label of ['Home', 'Work']) {
      const visible = await page.getByText(label, { exact: true }).evaluate((el) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        const text = range.getBoundingClientRect()
        const box = el.getBoundingClientRect()
        return (
          text.width > 0 &&
          text.right <= box.right + 1 &&
          text.right <= innerWidth &&
          el.contains(document.elementFromPoint(text.right - 1, text.top + text.height / 2))
        )
      })
      expect(visible).toBe(true)
    }
  }
})

it('shows Undo behind an ordinary notice, including when the notice arrives during focus', async ({ skip }) => {
  if (!browser) return skip()
  await open('toast')
  await button('First').click()
  await button('Before').click()
  await page.locator('[data-sonner-toast][data-front=true]').filter({ hasText: 'empty' }).waitFor()
  await key('Tab')
  expect(await focus()).toBe('Undo')
  expect(await notice().count()).toBe(1)
  await page.waitForFunction(() => {
    const el = document.activeElement!
    const box = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
  })
  await key('Tab')
  expect(await focus()).toBe('After')
  await key('Shift+Tab')
  await button('Before').evaluate((el) => el.click())
  await expect.poll(() => page.locator('[data-sonner-toast]').count()).toBe(3)
  expect(await notice().count()).toBe(1)
  await key('Escape')
  expect(await focus()).toBe('After')
})

it('visits both visible actions in either direction and returns from Alt+T', async ({ skip }) => {
  if (!browser) return skip()
  await open('toast')
  await button('First').click()
  await button('Second').click()
  await button('Undo').nth(1).waitFor()
  for (const [from, tab, first, last, to] of [
    ['Before', 'Tab', 'Note', 'Chat', 'After'],
    ['After', 'Shift+Tab', 'Chat', 'Note', 'Before'],
  ]) {
    await button(from).focus()
    for (const title of [first, last]) {
      await key(tab)
      expect(await focus()).toBe('Undo')
      expect(await notice().count()).toBe(1)
      expect(await notice().innerText()).toContain(title)
    }
    await key(tab)
    expect(await focus()).toBe(to)
  }
  await key('Alt+t')
  expect(await page.locator('[data-sonner-toaster]:focus').count()).toBe(1)
  await key('Escape')
  expect(await focus()).toBe('Before')
})

it('returns focus when the action leaves even the expanded stack', async ({ skip }) => {
  if (!browser) return skip()
  await open('toast')
  await button('First').click()
  await button('Undo').waitFor()
  await button('Before').focus()
  await key('Tab')
  expect(await focus()).toBe('Undo')
  for (let i = 0; i < 3; i++) await button('Before').evaluate((el) => el.click())
  await expect.poll(focus).toBe('Before')
  await key('Tab')
  expect(await focus()).toBe('After')
})

it.for(['installed', 'ios', 'android', 'safari'])(
  'opens local text with a way back in %s',
  async (mode, { skip }) => {
    if (!browser) return skip()
    await open('docs&mode=' + mode)
    const link = (name: string) => page.getByRole('link', { name, exact: true })
    for (const name of ['Website', 'Chat']) expect(await link(name).getAttribute('target')).toBe('_blank')
    for (const name of ['Notes', 'Map', 'Plan']) {
      if (mode === 'safari') {
        expect(await link(name).getAttribute('target')).toBe('_blank')
        continue
      }
      expect(await link(name).getAttribute('target')).toBeNull()
      await link(name).click()
      const sheet = page.locator('[data-sheet]')
      await sheet.getByText(name === 'Plan' ? 'This file can’t be previewed.' : 'Walk to the river').waitFor()
      expect(await button('Share link').count()).toBe(mode === 'installed' ? 1 : 0)
      await button('Close').click()
      await sheet.waitFor({ state: 'detached' })
      expect(await link(name).isVisible()).toBe(true)
    }
  },
  20000,
)
