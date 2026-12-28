// @vitest-environment node
import { afterAll, beforeAll, expect } from 'vitest'
import type { Locator, Page } from 'playwright'
import { REVIEWS } from '@/features/whats-new/reviews'
import { inBrowser, openBrowser } from './browser-page'

let page: Page
beforeAll(async () => {
  page = await openBrowser(new URL('./focus.page.tsx', import.meta.url), { viewport: { width: 375, height: 812 }, reducedMotion: 'reduce' })
  await page.context().addCookies([{ name: 'murmur_servers', value: 'a.b', url: 'https://murmur.test' }])
  await page.addInitScript(() => {
    const mode = new URLSearchParams(location.search).get('mode')
    if (!mode) return
    Object.defineProperty(navigator, 'userAgent', { value: mode === 'android' ? 'Android' : 'iPhone' })
    Object.defineProperty(navigator, 'share', { value: async () => {} })
    if (mode === 'installed') Object.defineProperty(navigator, 'standalone', { value: true })
    if (mode === 'ios' || mode === 'android') {
      const rating = location.search.includes('scene=news') ? { rate() {}, anywhere: { id: 'phone' }, haptic() {} } : {}
      Object.defineProperty(window, 'murmurNative', { value: { platform: mode, ...rating } })
    }
  })
  await page.route(/\/(Lisbon%2Etxt|map\.py)$/, (route) => route.fulfill({ contentType: 'text/plain', body: 'Walk to the river' }))
}, 60_000)
afterAll(() => page?.context().browser()?.close())

const open = (scene: string) => page.goto('https://murmur.test/?scene=' + scene)
const button = (name: string) => page.getByRole('button', { name, exact: true })
const key = (key: string) => page.keyboard.press(key)
const focus = () => page.evaluate(() => document.activeElement?.textContent)
/** Two frames on, the page has laid itself out and heard of a scroll. */
const frames = () => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
const notice = () => page.locator('[data-sonner-toast]:focus-within[data-expanded=true][data-visible=true]')
/** Whether all of a label can be seen. */
const inSight = (label: string) => page.getByText(label, { exact: true }).evaluate((el) => {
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

/** Opens the news on a phone that hasn't been asked for a rating, at its last slide. */
const readNews = async () => {
  await open('news&mode=ios')
  await page.evaluate(() => localStorage.clear())
  await page.getByRole('dialog').waitFor()
  while (await button('Next').count()) await button('Next').click()
}

inBrowser('releases the arrow keys during a rating and ignores a late reply during replay', async () => {
  await readNews()
  await button('Done').click()
  await button('Rate Murmur').waitFor()
  await page.evaluate(() => { document.documentElement.dir = 'rtl' })
  const reviews = page.getByRole('list')
  expect(await reviews.evaluate((el) => getComputedStyle(el).direction)).toBe('ltr')
  expect(await reviews.getByRole('listitem').count()).toBeGreaterThan(0)
  const free = await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', cancelable: true })))
  expect(free).toBe(true)
  await button('Rate Murmur').click()
  await key('Escape')
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  await button('Replay').click()
  await page.getByRole('dialog').waitFor()
  await page.evaluate(() => window.dispatchEvent(new Event('murmur:rate')))
  await key('ArrowRight')
  await expect.poll(() => page.locator('[aria-current=step][aria-label^="2 of "]').count()).toBe(1)
}, 15_000)

inBrowser('opens the rating on one whole review, with none so long that the news moves as it gives way', async () => {
  const before = page.viewportSize()!
  try {
    await page.setViewportSize({ width: 360, height: 780 })
    await readNews()
    await page.evaluate(() => document.fonts.ready)
    /** How far down the sheet its headline is, under the picture. */
    const headline = async () => {
      const sheet = page.getByRole('dialog')
      return (await sheet.getByRole('heading').last().boundingBox())!.y - (await sheet.boundingBox())!.y
    }
    const news = await headline()
    await button('Done').click()
    const first = page.getByRole('list').getByRole('figure').filter({ hasText: REVIEWS[0].by })
    const { x, width } = (await first.boundingBox())!
    expect(x).toBeGreaterThan(0)
    expect(x + width / 2).toBeCloseTo(360 / 2, 0)
    expect(await headline()).toBeCloseTo(news, 0)
  } finally {
    await page.setViewportSize(before)
  }
}, 15_000)

inBrowser('opens a new chat at the face and can reach the last starter at the largest size', async () => {
  const before = page.viewportSize()!
  try {
    for (const [width, height] of [[375, 667], [320, 568]]) {
      await page.setViewportSize({ width, height })
      await open('greeting')
      await page.evaluate(() => { document.documentElement.dataset.textSize = 'largest' })
      const log = page.getByRole('log')
      await log.locator('.buddy').waitFor()
      await frames()
      expect(await log.evaluate(el => el.scrollTop)).toBe(0)
      expect((await log.locator('.buddy').boundingBox())!.y).toBeGreaterThan(90)
      const last = log.getByRole('button').last()
      await last.scrollIntoViewIfNeeded()
      const box = (await last.boundingBox())!
      expect(box.y + box.height).toBeLessThanOrEqual(height - 90)
    }
  } finally {
    await page.setViewportSize(before)
  }
})

inBrowser.for(['picker', 'search', 'sidebar'])('keeps both servers in sight in %s even at the largest size', async (scene) => {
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
    for (const label of ['Home', 'Work']) expect(await inSight(label)).toBe(true)
  }
})

inBrowser('cuts a row’s detail short, never its title or what a tap does, even at the largest size', async () => {
  const before = page.viewportSize()!
  try {
    await page.setViewportSize({ width: 320, height: 568 })
    await open('rows')
    const rows = page.locator('.list-group > *')
    await rows.first().waitFor()
    for (const size of ['normal', 'largest']) {
      await page.evaluate((size) => { document.documentElement.dataset.textSize = size }, size)
      await page.evaluate(() => document.fonts.ready)
      for (const label of ['Username', 'Hermes', 'Disconnect']) expect(await inSight(label), `${label}, ${size}`).toBe(true)
      expect(await rows.evaluateAll((all) => all.every((row) => row.scrollWidth <= row.clientWidth))).toBe(true)
    }
  } finally {
    await page.setViewportSize(before)
  }
})

inBrowser('shows Undo behind an ordinary notice, including when the notice arrives during focus', async () => {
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
  await button('Before').evaluate((el) => (el as HTMLButtonElement).click())
  await expect.poll(() => page.locator('[data-sonner-toast]').count()).toBe(3)
  expect(await notice().count()).toBe(1)
  // Home also listens for Escape to leave a picked agent.
  await page.evaluate(() => {
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented) location.hash = 'left'
    }, { once: true })
  })
  await key('Escape')
  expect(await focus()).toBe('After')
  expect(new URL(page.url()).hash).toBe('')
})

inBrowser('visits both visible actions in either direction and returns from Alt+T', async () => {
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

inBrowser('returns focus when the action leaves even the expanded stack', async () => {
  await open('toast')
  await button('First').click()
  await button('Undo').waitFor()
  await button('Before').focus()
  await key('Tab')
  expect(await focus()).toBe('Undo')
  for (let i = 0; i < 3; i++) await button('Before').evaluate((el) => (el as HTMLButtonElement).click())
  await expect.poll(focus).toBe('Before')
  await key('Tab')
  expect(await focus()).toBe('After')
})

inBrowser('checks a saved file on its own server and never requests a path on the strength of a link', async () => {
  const files: string[] = []
  const checks: string[] = []
  const route = '**/hermes/api/**'
  await page.route(route, async request => {
    const url = new URL(request.request().url())
    if (url.pathname === '/hermes/api/sessions/saved/messages') {
      checks.push(request.request().headers()['x-murmur-hermes'])
      return request.fulfill({ json: { messages: [
        { role: 'tool', tool_name: 'write_file', content: JSON.stringify({ verified: true, resolved_path: '/home/plan.md' }) },
      ] } })
    }
    if (url.pathname === '/hermes/api/fs/download') {
      files.push(url.search)
      return request.fulfill({ contentType: 'text/plain', body: 'Meet at noon' })
    }
    return request.fallback()
  })
  try {
    await open('files')
    await button('Other').waitFor()
    expect(checks).toEqual([])
    const sheet = page.locator('[data-sheet]')
    await button('Other').click()
    await sheet.getByText('This file isn’t available in this chat.').waitFor()
    expect(files).toEqual([])
    await button('Close').click()
    await sheet.waitFor({ state: 'detached' })
    await button('Plan').click()
    await sheet.getByText('Meet at noon').waitFor()
    expect(checks).toEqual(['b', 'b'])
    expect(files).toHaveLength(1)
    expect(Object.fromEntries(new URLSearchParams(files[0]))).toEqual({
      path: '/home/plan.md', session_id: 'saved', profile: 'default', hermes: 'b',
    })
  } finally {
    await page.unroute(route)
  }
}, 20000)

inBrowser.for(['installed', 'ios', 'android', 'safari'])(
  'opens local text with a way back in %s',
  { timeout: 20000 },
  async (mode) => {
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
)

inBrowser.for(['search', 'sidebar'])('keeps %s focused and never opens a result that has left the list', async (scene) => {
  await open(scene)
  const field = page.locator('input')
  await field.focus()
  await key('ArrowDown')
  await key('ArrowDown')
  const selected = page.locator('[role=option][aria-selected=true]')
  expect(await selected.innerText()).toContain('Work')
  expect(await field.getAttribute('aria-activedescendant')).toBe(await selected.getAttribute('id'))
  expect(await field.getAttribute('aria-controls')).toBe(await page.getByRole('listbox').getAttribute('id'))
  expect(await page.locator('input:focus').count()).toBe(1)
  expect(
    await page
      .getByRole('option')
      .evaluateAll((rows) => rows.every((r) => r.tabIndex < 0 && !r.querySelector('a,button'))),
  ).toBe(true)
  await field.fill('s')
  await key('Enter')
  expect(await page.getByRole('option').count()).toBe(0)
  expect(await page.evaluate(() => location.hash)).toBe('')
  await field.fill('Saturday')
  await key('ArrowDown')
  await key('Enter')
  expect(await page.evaluate(() => location.hash)).toBe('#0')
})

inBrowser('keeps a current match offline and moves the sidebar keys to saved names on a new search', async () => {
  await open('sidebar')
  const field = page.locator('input')
  await field.focus()
  await key('ArrowDown')
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  const options = page.getByRole('option')
  expect(await options.count()).toBe(2)
  await field.fill('Sunday')
  await expect.poll(() => options.count()).toBe(1)
  expect(await options.innerText()).toContain('Work')
  expect(await field.getAttribute('aria-activedescendant')).toBeNull()
  await key('ArrowDown')
  expect(await field.getAttribute('aria-activedescendant')).toBe(await options.getAttribute('id'))
  await key('Enter')
  expect(await page.evaluate(() => location.hash)).toBe('#saved')
})

inBrowser('cycles through the open photo and returns to its button on Escape', async () => {
  await open('photo')
  await button('Open photo').focus()
  await key('Enter')
  await button('Close').waitFor()
  const active = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))
  expect(await active()).toBe('Close')
  for (const [press, target] of [
    ['Tab', 'Share'],
    ['Tab', 'Save'],
    ['Tab', 'Close'],
    ['Shift+Tab', 'Save'],
  ]) {
    await key(press)
    expect(await active()).toBe(target)
  }
  await key('Escape')
  await expect.poll(focus).toBe('Open photo')
})

inBrowser('opens a sheet or a photo without styling the page behind again, and gives the one in front the keyboard', async () => {
  await open('layers')
  await button('Sheet').waitFor()
  const sheet = page.locator('[data-sheet]')
  const photo = page.locator('[data-lightbox]')
  const opener = sheet.getByText('Photo')
  const close = photo.getByRole('button', { name: 'Close' })
  const save = photo.getByRole('button', { name: 'Save' })
  const click = (el: Locator) => el.evaluate((el: HTMLElement) => el.click())
  const focused = (el: Locator) => expect.poll(() => el.evaluate((el) => el === document.activeElement)).toBe(true)
  const gone = (el: Locator) => el.waitFor({ state: 'detached' })

  // Counts elements, not milliseconds: the long list must stay out of the style update.
  const trace = await page.context().newCDPSession(page)
  let most = 0
  trace.on('Tracing.dataCollected', ({ value }) => {
    for (const e of value as { name?: string; args?: { elementCount?: number } }[])
      if (e.name === 'UpdateLayoutTree') most = Math.max(most, e.args?.elementCount ?? 0)
  })
  const opens = async (name: string, front: Locator) => {
    most = 0
    await trace.send('Tracing.start', { categories: 'devtools.timeline,blink', transferMode: 'ReportEvents' })
    await click(button(name))
    await focused(front)
    const done = new Promise((resolve) => trace.once('Tracing.tracingComplete', resolve))
    await trace.send('Tracing.end')
    await done
    expect(most).toBeGreaterThan(0)
    expect(most).toBeLessThan(100)
  }

  await opens('Sheet', sheet)
  await opener.click()
  await focused(close)
  await key('Shift+Tab')
  await focused(save)
  await key('Tab')
  await focused(close)
  // A tap hides the photo's buttons, and Tab brings them back.
  for (const [press, target] of [['Tab', close], ['Shift+Tab', save]] as const) {
    await photo.locator('[data-photo]').click()
    await gone(close)
    await key(press)
    await focused(target)
  }
  await key('Escape')
  await gone(photo)
  await focused(opener)
  await key('Escape')
  await gone(sheet)

  // Now a sheet on top of a photo, then of a call: one Escape closes only the one in front.
  for (const layer of [photo, page.locator('.talk')]) {
    if (layer === photo) await opens('Album', close)
    else await button('Call').click()
    await layer.waitFor()
    await click(page.getByText('Sheet', { exact: true }))
    await focused(sheet)
    await key('ArrowRight')
    await opener.click({ trial: true })
    await key('Escape')
    await gone(sheet)
    expect(await layer.isVisible()).toBe(true)
    if (layer === photo) {
      await focused(close)
      expect(await photo.innerText()).toContain('First')
      await key('ArrowRight')
      await expect.poll(() => photo.innerText()).toContain('Second')
    }
    await key('Escape')
    await gone(layer)
  }
}, 20_000)

inBrowser('keeps the end of a focused draft in view when the window narrows', async () => {
  await page.setViewportSize({ width: 951, height: 669 })
  await open('long&bare')
  const field = page.locator('textarea[data-composer]')
  await field.fill('Walk by the river and visit the market. '.repeat(10))
  await page.evaluate(() => document.fonts.ready)
  // (All of it in view while the window is wide: it's the narrowing that hides the end.)
  await expect.poll(() => field.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
  await page.setViewportSize({ width: 375, height: 678 })
  await expect.poll(() => field.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(20)
  await expect.poll(() => field.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2)
})

inBrowser('keeps the scroll made between two window resizes', async () => {
  const resize = (width: number) => page.setViewportSize({ width, height: 600 })
  const thread = page.getByRole('log')
  const gap = () => thread.evaluate((e) => e.scrollHeight - e.clientHeight - e.scrollTop)
  await resize(1280)
  await open('long&bare')
  await thread.waitFor()
  await page.evaluate(() => document.fonts.ready)
  await expect.poll(gap).toBeLessThan(5)
  await resize(839)
  await page.mouse.move(420, 300)
  await page.mouse.wheel(0, -900)
  await expect.poll(gap).toBeGreaterThan(700)
  await frames()
  await resize(840)
  await frames()
  expect(await gap()).toBeGreaterThan(700)
}, 15000)
