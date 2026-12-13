// @vitest-environment node
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'

it('clears unopened chats at the old address even when the browser reorders storage', async ({ skip }) => {
  if (!existsSync(chromium.executablePath())) return skip()
  const bundle = await build({
    entryPoints: ['src/state/kept.ts'], alias: { '@': resolve('src') }, bundle: true, write: false,
    format: 'iife', globalName: 'kept',
  })
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
    await page.goto('https://murmur.test/')
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    const left = await page.evaluate(() => {
      for (let i = 0; i < 240; i++) {
        for (const field of ['draft', 'draft-quote', 'draft-quotes', 'outbox']) {
          localStorage.setItem(`murmur@office:${field}:${i}`, 'Office')
        }
      }
      localStorage.setItem('murmur:draft:0', 'Home')
      localStorage.setItem('murmur@office2:outbox:0', 'Other')
      const { kept } = window as unknown as { kept: typeof import('./kept') }
      kept.forgetKeptFor('office')
      return Object.values(localStorage).filter((v) => ['Office', 'Home', 'Other'].includes(v)).sort()
    })
    expect(left).toEqual(['Home', 'Other'])
  } finally {
    await browser.close()
  }
}, 30_000)

it.for(['https', 'http'])('lets only one tab take a message over %s', { timeout: 30_000 }, async (protocol, { skip }) => {
  if (!existsSync(chromium.executablePath())) return skip()
  const bundle = await build({
    entryPoints: ['src/state/outbox.ts'], alias: { '@': resolve('src') }, bundle: true, write: false,
    format: 'iife', globalName: 'outbox',
  })
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext()
    await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
    const tabs = await Promise.all([context.newPage(), context.newPage()])
    for (const page of tabs) {
      await page.goto(protocol + '://murmur.test/')
      await page.addScriptTag({ content: bundle.outputFiles[0].text })
      expect(await page.evaluate(() => !!navigator.locks)).toBe(protocol === 'https')
    }
    for (let i = 0; i < 10; i++) {
      await tabs[0].evaluate(() => localStorage.setItem('murmur:outbox:trip', JSON.stringify([{ id: 'one', next: true, text: 'Tea' }])))
      const winners = await Promise.all(tabs.map((page) => page.evaluate(() => {
        const { outbox } = window as unknown as { outbox: typeof import('./outbox') }
        return outbox.claimNext({ id: 'trip', profile: 'default' }, 'one', (take) => take())
      })))
      expect(winners.sort()).toEqual([false, true])
    }
  } finally {
    await browser.close()
  }
})
