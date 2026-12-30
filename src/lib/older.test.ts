// @vitest-environment node
import { globSync, readFileSync } from 'node:fs'
import type { Page } from 'playwright'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { features } from 'web-features'
import { inBrowser, openBrowser } from '@/ui/browser-page'
import config from '../../vite.config'

const { canParse } = URL
const any = AbortSignal.any.bind(AbortSignal)

/** Murmur's page in a browser that has neither. */
async function older() {
  vi.resetModules()
  vi.stubGlobal('URL', class extends URL {})
  vi.stubGlobal('AbortSignal', class extends AbortSignal {})
  vi.stubGlobal('CSS', { supports: () => true })
  vi.stubGlobal('document', { createElement: () => ({ focus: (options: FocusOptions) => ({ ...options }) }) })
  Object.assign(URL, { canParse: undefined })
  Object.assign(AbortSignal, { any: undefined })
  await import('./older')
}

afterEach(() => vi.unstubAllGlobals())

describe('in an older browser', () => {
  it('an address is told from what isn’t one, as newer browsers do', async () => {
    await older()
    expect(URL.canParse).not.toBe(canParse)
    const page = 'https://umbrel.local:8484/chat/main'
    for (const url of [
      'https://umbrel.local',
      'http://192.168.1.20/photos?q=Luke',
      'mailto:hello@umbrel.com',
      'umbrel.local',
      '/photos',
      '',
      'http://[',
      'https://',
    ]) {
      for (const base of [undefined, page, 'umbrel.local'])
        expect(URL.canParse(url, base), `${url} on ${base}`).toBe(canParse(url, base))
    }
  })

  it('what any of several things can stop, the first one does, and says why', async () => {
    await older()
    for (const either of [any, AbortSignal.any]) {
      const [left, late] = [new AbortController(), new AbortController()]
      const signal = either([left.signal, late.signal])
      const heard = vi.fn()
      signal.addEventListener('abort', heard)
      expect(signal.aborted).toBe(false)
      late.abort('too late')
      left.abort('left')
      expect(signal.reason).toBe('too late')
      expect(heard).toHaveBeenCalledTimes(1)
    }
  })

  it('what’s stopped already never starts', async () => {
    await older()
    for (const either of [any, AbortSignal.any]) {
      const signal = either([new AbortController().signal, AbortSignal.abort('left'), AbortSignal.abort('too late')])
      expect(signal.aborted).toBe(true)
      expect(signal.reason).toBe('left')
    }
  })
})

describe('in an older Chrome', () => {
  let page: Page
  beforeAll(async () => {
    page = await openBrowser(new URL('./older.page.tsx', import.meta.url))
  }, 60_000)
  afterAll(() => page?.context().browser()?.close())

  // (The Chromium these tests have reads its styles either way, and an older one only as they're written for it.)
  inBrowser('styles are written as it can read them, and look the same', async () => {
    const looks = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('#root *')].flatMap((el) =>
          ['', '::before', '::after'].map((part) => {
            const look = getComputedStyle(el, part)
            const names = [...look].filter((name) => !name.startsWith('--'))
            return Object.fromEntries(names.map((name) => [name, look.getPropertyValue(name)]))
          }),
        ),
      )
    const unread = () =>
      page.evaluate(() => {
        const rules = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules])
        return rules.filter((rule) => (rule as CSSPropertyRule).initialValue === null).length
      })
    await page.goto('https://murmur.test')
    await page.locator('#root i').first().waitFor()
    const today = await looks()
    expect(await unread()).toBeGreaterThan(0)
    await page.addInitScript(() => void (CSS.supports = () => false))
    await page.reload()
    await page.locator('#root i').first().waitFor()
    expect(await unread()).toBe(0)
    expect(await looks()).toEqual(today)
  })

  inBrowser('a button given the focus quietly has no ring until the focus moves on', async () => {
    const start = page.getByRole('button', { name: 'Start chatting' })
    const quietly = () => start.evaluate((button) => button.focus({ focusVisible: false }))
    const ring = () => page.evaluate(() => `${document.activeElement!.textContent}: ${getComputedStyle(document.activeElement!).outlineStyle}`)
    const rings = async () => {
      await page.goto('https://murmur.test')
      return [
        await quietly().then(ring),
        // The window is left: the button stays the one with the focus, for when it's back.
        await start.dispatchEvent('blur').then(ring),
        await page.keyboard.press('Tab').then(ring),
        await page.keyboard.press('Shift+Tab').then(ring),
        // It's there by keyboard now, and stays that way.
        await quietly().then(ring),
      ]
    }
    const today = await rings()
    expect(today).toEqual(['Start chatting: none', 'Start chatting: none', 'Not now: solid', 'Start chatting: solid', 'Start chatting: solid'])
    await page.addInitScript(() => {
      const { focus } = HTMLElement.prototype
      HTMLElement.prototype.focus = function () {
        focus.call(this)
      }
    })
    expect(await rings()).toEqual(today)
  })
})

const sources = globSync('{src,shared}/**/*.{ts,tsx,css}').filter((file) => !/\.(test|page)\.tsx?$/.test(file))

// Murmur is made and tried in the newest browsers, and TypeScript allows all they have. So a function that came after the
// oldest ones (`build.target` in vite.config.ts) is noticed by nobody, until someone who has one opens Murmur and it throws.
// An option that came after them doesn't even do that: they skip it, and do something else than they were asked to.
// (What JavaScript itself has is settled by `lib` in tsconfig.app.json. What some browser of today still lacks is noticed
// as soon as Murmur is tried in that one.)
it('calls nothing its oldest browsers lack, unless it’s filled in or asked about first', () => {
  // (Whether a browser reads an option says if it knows it.)
  const filled = [...readFileSync('src/lib/older.ts', 'utf8').matchAll(/^(\S+) \?\?=|\bget (\w+)\(\)/gm)].map((m) => m[1] ?? m[2])
  const asked = [
    'Highlight',
    'ClipboardItem',
    'CSS.registerProperty',
    '.readText',
    '.requestVideoFrameCallback',
    '.startViewTransition',
  ]
  // They all have these. In some they do a little less, which Murmur never sees.
  const alike = ['AbortSignal.timeout', '.enumerateDevices', 'keepalive', 'latencyHint']
  const fine = new Set([...filled, ...asked, ...alike])

  const oldest = (config.build!.target as string[]).map((one) => /^(\D+)(.+)$/.exec(one)!.slice(1))
  const known = Object.values(features).flatMap((one) =>
    one.kind === 'feature' ? Object.entries(one.status.by_compat_key ?? {}) : [],
  )
  /** Which of the oldest a thing is too new for, and since when there is one: '' when they all have it. */
  const lacking = new Map(
    known.map(([key, { support }]) => {
      const since = oldest.map(([browser, version]) => {
        const first = support[(browser === 'ios' ? 'safari_ios' : browser) as keyof typeof support]
        return Number(first?.replace('≤', '')) <= Number(version) ? '' : `${browser} ${first}`
      })
      return [key, since.filter(Boolean).join(', ')]
    }),
  )
  /** By how it's called: `URL.canParse`, `Highlight`, or `.checkVisibility` on anything that has one, which can be several things. */
  const calls = new Map<string, string[]>()
  for (const [key, { baseline }] of known) {
    const [, on, name, fixed] = /^((?:api|javascript\.builtins)(?:\..+)?)\.(\w+?)(_static)?$/.exec(key) ?? []
    // (What a newer thing can do is out of reach until there is one.)
    if (!name || !baseline || (!fixed && lacking.get(on))) continue
    const call = /^(api|api\.Window|javascript\.builtins)$/.test(on)
      ? name
      : `${fixed ? on.split('.').at(-1) : ''}.${name}`
    calls.set(call, [...(calls.get(call) ?? []), on.startsWith('api') ? lacking.get(key)! : ''])
  }

  /** What can be asked of a call that some of them skip. */
  const options = [...lacking].flatMap(([key, since]) => {
    const [, call, option] = /\.(\w+)\.options_(?:parameter\.)?(\w+?)(?:_parameter|_option)?$/.exec(key) ?? []
    return since && option && !fine.has(option) ? [{ call, option, since }] : []
  })

  const missing = sources.flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/(\w*)(\.?)\b(\w+)\((?=((?:[^()]|\([^()]*\))*))/g)].flatMap(([, on, dot, name, given]) => {
      const call = [on + dot + name, dot + name].find((call) => calls.has(call))
      const lacks = call && !fine.has(call) && calls.get(call)!.every(Boolean)
      const skipped = options.filter((one) => one.call === name && new RegExp(`\\b${one.option}\\s*[:,}]`).test(given))
      return [
        ...(lacks ? [`${call} in ${file} (since ${calls.get(call)![0]})`] : []),
        ...skipped.map(({ option, since }) => `${option} for ${name} in ${file} (since ${since})`),
      ]
    }),
  )
  expect(missing).toEqual([])
})

// Most newer styles are an extra that older browsers do without, or the build writes them the older way. A colour made
// from another takes all of its style with it, as it did the Buddy's eyes. `color-mix()` does the same in all of them.
it('makes no colour from another, which its oldest browsers can’t', () => {
  expect(sources.filter((file) => /\(\s*from[\s_]var\(/.test(readFileSync(file, 'utf8')))).toEqual([])
})
