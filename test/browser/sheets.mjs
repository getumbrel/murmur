// node test/browser/sheets.mjs — real portal order, keyboard and Chromium style invalidation.
import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { createServer } from 'vite'

const vite = await createServer({
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  optimizeDeps: { entries: ['test/browser/sheets.tsx'] },
})
await vite.listen()
const url = 'http://127.0.0.1:' + vite.httpServer.address().port
const html = await vite.transformIndexHtml('/', '<!doctype html><head></head><body><div id="root"></div><script type="module" src="/test/browser/sheets.tsx"></script></body>')
let browser
try {
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
  page.on('pageerror', (error) => console.error(error))
  await page.routeWebSocket('**/*', (socket) => socket.close())
  await page.route('**/*', (route) => {
    const target = new URL(route.request().url())
    if (target.origin !== url || /^\/(hermes|murmur)\//.test(target.pathname)) return route.abort()
    if (target.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html })
    return route.continue()
  })
  await page.goto(url, { timeout: 90_000 })
  const sheet = page.locator('[data-sheet]')
  const show = page.locator('#show')
  await expect(show).toBeVisible({ timeout: 30_000 })

  // Count elements, not milliseconds. The list must stay out of the style update.
  const trace = await page.context().newCDPSession(page)
  const counts = []
  trace.on('Tracing.dataCollected', ({ value }) => {
    for (const e of value) {
      if (e.name === 'UpdateLayoutTree') counts.push(e.args?.elementCount ?? e.args?.data?.elementCount ?? 0)
    }
  })
  async function measure(button, focus) {
    counts.length = 0
    await trace.send('Tracing.start', { categories: 'devtools.timeline,blink', transferMode: 'ReportEvents' })
    await button.evaluate((el) => el.click())
    await expect(focus).toBeFocused()
    const done = new Promise((resolve) => trace.once('Tracing.tracingComplete', resolve))
    await trace.send('Tracing.end')
    await done
    const most = Math.max(...counts)
    console.log('Largest style update', await button.textContent(), most)
    assert.ok(most > 0 && most < 100, `Restyled ${most} elements`)
  }
  await measure(show, sheet)

  const photo = page.locator('[data-lightbox]')
  const escape = () => page.keyboard.press('Escape')
  const opener = sheet.getByText('Photo')
  await opener.click()
  const close = photo.getByRole('button', { name: 'Close' })
  const save = photo.getByRole('button', { name: 'Save' })
  await expect(close).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(save).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
  await photo.locator('[data-photo]').click()
  await expect(close).toHaveCount(0)
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
  await photo.locator('[data-photo]').click()
  await expect(close).toHaveCount(0)
  await page.keyboard.press('Shift+Tab')
  await expect(save).toBeFocused()
  await escape()
  await expect(photo).toHaveCount(0)
  await expect(opener).toBeFocused()
  await escape()
  await expect(sheet).toHaveCount(0)

  // Also put a sheet on top. One Escape closes only what can take a tap.
  for (const layer of [photo, page.locator('.talk')]) {
    if (layer === photo) await measure(page.locator('#album'), close)
    else await page.locator('#call').click()
    await expect(layer).toBeVisible()
    await show.evaluate((el) => el.click())
    await expect(sheet).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await opener.click({ trial: true })
    await escape()
    await expect(sheet).toHaveCount(0)
    await expect(layer).toBeVisible()
    if (layer === photo) {
      await expect(close).toBeFocused()
      await expect(photo).toContainText('First')
      await page.keyboard.press('ArrowRight')
      await expect(photo).toContainText('Second')
    }
    await escape()
    await expect(layer).toHaveCount(0)
  }
  await trace.detach()
} finally {
  await browser?.close()
  await vite.close()
}
