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
  await page.route('**/*', (route) => {
    const name = new URL(route.request().url()).pathname.slice(1)
    if (!name)
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><link rel="stylesheet" href="/${css.fileName}"><div id="root"></div><script type="module" src="/${entry.fileName}"></script>`,
      })
    const file = files.find((f) => f.fileName === name)
    if (!file) return route.fulfill({ status: 404 })
    return file.type === 'chunk'
      ? route.fulfill({ contentType: 'text/javascript', body: file.code })
      : route.fulfill({ contentType: 'text/css', body: Buffer.from(file.source) })
  })
}, 60_000)
afterAll(async () => browser?.close())

const open = (scene: string) => page.goto('https://murmur.test/?scene=' + scene)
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
