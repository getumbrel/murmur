// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { writeFileSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright'
import type { Kind, Read, Spoil } from './scan-gate.page'

// The scan gate: whatever the code looks like, it has to read. The real
// drawing (flock-code.tsx, in headless Chromium) is photographed in both
// themes, at 1× and 2×, at the sheet's two sizes and at a few moments of the
// buddies' blinking, then spoiled the ways a camera spoils it (few pixels per
// module, blur, a tilt, low contrast, JPEG) and read three ways: by the app's
// own reader (`qr`, as features/native/decode.ts reads), which is the one that
// counts, and by jsQR and ZXing as a check. It must read wherever a plain black-
// on-white code of the same content reads, and in at least as many conditions
// as the drawing it replaced (the old, longer form in features/telegram's
// QrCode). No reader may ever see the wrong text. And the motion: once a code
// has landed, nothing in it moves but the buddies, no bird is left over it,
// and no frame of a landing reads as another code.
//
// It needs Playwright's Chromium; where there's none, it's skipped.

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const LETTERS = ['kbzhq4ea7xwpm2rdl5ncuv3tsgyj6oifb7k2lqmxe4hd5ruapnw3cvzt6sjyog2ib4kxf', 'r3m7nxq2wle5hdk4pcvzt6sjyog2ibuaf7xwp5m2rdl4nqcuv3tsgyj6okbzhq4ea7bkd']
const newForm = (l: string) => `MURMUR://ANYWHERE/${l.toUpperCase()}/FRA`
const oldForm = (l: string) => `murmur://anywhere/${l}?r=${encodeURIComponent('https://murmur-relay-fra.umbrel.com/')}`

const SPOILS: Spoil[] = [
  { name: 'clean' },
  { name: '4px', px: 4 },
  { name: '3px', px: 3 },
  { name: '2.5px', px: 2.5 },
  { name: '2px', px: 2 },
  { name: 'blur', px: 4, blur: 0.35 },
  { name: 'heavy blur', px: 5, blur: 0.6 },
  { name: 'low contrast', px: 4, contrast: 0.35 },
  { name: 'jpeg', px: 3, jpeg: 0.3 },
  { name: 'tilt', px: 4, tilt: true },
  { name: 'everything', px: 3, blur: 0.3, contrast: 0.5, jpeg: 0.5 },
  // From the same distance: the new drawing's modules are larger at the same size on screen.
  { name: 'far', far: 0.62 },
  { name: 'farther', far: 0.5 },
  { name: 'far, jpeg', far: 0.7, jpeg: 0.35 },
]
/** Moments of the buddies' blinking and glancing (ms), to photograph the new drawing at. */
const MOMENTS = [0, 2600, 6100]
const SIZES = { desktop: { new: 236, old: 248 }, narrow: { new: 204, old: 248 } }

let browser: Browser | null = null
let page = { js: '', css: '' }

beforeAll(async () => {
  browser = await chromium.launch().catch(() => null)
  if (!browser) return
  const out = await build({
    entryPoints: [path.join(SRC, 'features/anywhere/scan-gate.page.tsx')],
    bundle: true,
    format: 'iife',
    write: false,
    outdir: '/gate',
    jsx: 'automatic',
    loader: { '.css': 'css' },
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'silent',
    plugins: [
      {
        name: 'at',
        setup(b) {
          b.onResolve({ filter: /^@\// }, (args) => b.resolve('./' + args.path.slice(2), { resolveDir: SRC, kind: args.kind }))
        },
      },
    ],
  })
  for (const f of out.outputFiles) {
    if (f.path.endsWith('.js')) page.js = f.text
    if (f.path.endsWith('.css')) page.css = f.text
  }
}, 120_000)
afterAll(async () => {
  await browser?.close()
})

/** The few Tailwind classes the old drawing leans on, as they are in the app. */
const SHIM = `
.block{display:block}.absolute{position:absolute}.inset-0{inset:0}.flex{display:flex}.items-center{align-items:center}.justify-center{justify-content:center}
.bg-white{background:#fff}.rounded-\\[18px\\]{border-radius:18px}.rounded-\\[22\\%\\]{border-radius:22%}.p-\\[3px\\]{padding:3px}
:root{--ease-out:cubic-bezier(0.16,1,0.3,1)} body{margin:0} #frame{display:inline-block;padding:40px}`

async function open(dsf: number) {
  const context = await browser!.newContext({ deviceScaleFactor: dsf, viewport: { width: 520, height: 640 } })
  const p = await context.newPage()
  await p.setContent(`<!doctype html><style>${page.css}${SHIM}</style><div id="frame"><div id="root"></div></div><script>${page.js.replace(/<\/script/g, '<\\/script')}</script>`)
  return p
}

type Gate = {
  mount(o: { kind: Kind; text: string; size: number; theme: 'light' | 'dark'; tilt?: boolean }): { module: number; n: number }
  at(ms: number): void
  read(png: string, spoil: Spoil, module: number): Promise<Read>
  land(o: { text: string; from?: string; size: number; theme: 'light' | 'dark' }): Promise<void>
  lift(o: { text: string; size: number; theme: 'light' | 'dark' }): Promise<{ frames: number; mean: number; worst: number }>
  flying(): boolean
  pace(v: number): void
}
declare const gate: Gate

const shoot = async (p: Page, selector = '#frame') => 'data:image/png;base64,' + (await p.locator(selector).screenshot({ animations: 'allow' })).toString('base64')

type Row = { kind: Kind; code: number; theme: string; dsf: number; size: string; moment: number; spoil: string; read: Read }

describe('the scan gate', () => {
  it('reads the new code wherever a plain one reads, and at least as often as the old one', async (ctx) => {
    if (!browser) return ctx.skip()
    const rows: Row[] = []
    for (const dsf of [1, 2]) {
      const p = await open(dsf)
      for (const theme of ['light', 'dark'] as const) {
        for (const [code, l] of LETTERS.entries()) {
          for (const [size, px] of Object.entries(SIZES)) {
            for (const kind of ['new', 'plain', 'old'] as Kind[]) {
              const text = kind === 'old' ? oldForm(l) : newForm(l)
              const moments = kind === 'new' ? MOMENTS : [0]
              for (const tilt of [false, true]) {
                const { module } = await p.evaluate((o) => gate.mount(o), { kind, text, size: kind === 'old' ? px.old : px.new, theme, tilt })
                // (The old drawing comes in with a reveal.)
                await p.waitForTimeout(kind === 'old' ? 900 : 60)
                for (const moment of moments) {
                  await p.evaluate((ms) => gate.at(ms), moment)
                  const png = await shoot(p)
                  for (const spoil of SPOILS.filter((s) => !!s.tilt === tilt)) {
                    rows.push({ kind, code, theme, dsf, size, moment, spoil: spoil.name, read: await p.evaluate(([png, spoil, module]) => gate.read(png, spoil, module), [png, spoil, module] as const) })
                  }
                }
              }
            }
          }
        }
      }
      await p.context().close()
    }

    // No reader ever sees another code.
    for (const r of rows) {
      const want = r.kind === 'old' ? oldForm(LETTERS[r.code]) : newForm(LETTERS[r.code])
      for (const got of Object.values(r.read)) if (got !== undefined) expect(got).toBe(want)
    }
    const key = (r: Row) => [r.code, r.theme, r.dsf, r.size, r.spoil].join('|')
    const reads = (kind: Kind, reader: keyof Read) => {
      const m = new Map<string, boolean>()
      for (const r of rows.filter((r) => r.kind === kind)) m.set(key(r), (m.get(key(r)) ?? true) && !!r.read[reader])
      return m
    }
    // The table, for the record: conditions read, of all, per drawing and reader. (The new drawing only counts as read when every moment reads.)
    const table: Record<string, Record<string, string>> = {}
    for (const kind of ['plain', 'new', 'old'] as Kind[]) {
      table[kind] = {}
      for (const reader of ['qr', 'jsqr', 'zxing'] as const) {
        const m = reads(kind, reader)
        table[kind][reader] = `${[...m.values()].filter(Boolean).length}/${m.size}`
      }
    }
    const bySpoil: Record<string, string> = {}
    for (const s of SPOILS) bySpoil[s.name] = (['plain', 'new', 'old'] as Kind[]).map((k) => `${k} ${[...reads(k, 'qr')].filter(([k2, ok]) => k2.endsWith('|' + s.name) && ok).length}`).join(', ')
    console.log('scan gate (conditions read):', JSON.stringify(table), '\napp reader, by spoil (of 16 each):', JSON.stringify(bySpoil, null, 1))
    if (process.env.GATE_REPORT) writeFileSync(process.env.GATE_REPORT, JSON.stringify({ table, bySpoil, rows }, null, 1))

    // The app's own reader: wherever the plain code reads, the new drawing reads…
    const plain = reads('plain', 'qr')
    const drawn = reads('new', 'qr')
    const missed = [...plain].filter(([k, ok]) => ok && !drawn.get(k)).map(([k]) => k)
    expect(missed).toEqual([])
    // …and it reads in at least as many conditions as the old drawing did.
    const old = reads('old', 'qr')
    expect([...drawn.values()].filter(Boolean).length).toBeGreaterThanOrEqual([...old.values()].filter(Boolean).length)
  }, 600_000)

  it('holds perfectly still once landed, with no bird left over it', async (ctx) => {
    if (!browser) return ctx.skip()
    for (const theme of ['light', 'dark'] as const) {
      const p = await open(2)
      await p.evaluate((o) => gate.land(o), { text: newForm(LETTERS[0]), size: 236, theme })
      await p.waitForTimeout(100)
      expect(await p.evaluate(() => gate.flying())).toBe(false)
      // Three seconds of frames: the code and its quiet zone identical in every one (the buddies, who blink and glance, are masked).
      const frames: Buffer[] = []
      for (let i = 0; i < 4; i++) {
        frames.push(await p.locator('.flock-code').screenshot({ animations: 'allow', mask: [p.locator('.flock-code-mark')] }))
        if (i < 3) await p.waitForTimeout(1000)
      }
      for (const f of frames.slice(1)) expect(f.equals(frames[0])).toBe(true)
      await p.context().close()
    }
  }, 120_000)

  it('never shows the wrong code on the way in', async (ctx) => {
    if (!browser) return ctx.skip()
    for (const from of [undefined, newForm(LETTERS[1])]) {
      const p = await open(2)
      const text = newForm(LETTERS[0])
      // Slowed down a dozen times, so plenty of frames are caught.
      await p.evaluate(() => gate.pace(1 / 12))
      let done = false
      void p.evaluate((o) => gate.land(o), { text, from, size: 236, theme: 'light' as const }).then(() => (done = true))
      // Every frame that can be caught on the way in (a screenshot takes a while), each read three ways.
      const seen: (string | undefined)[] = []
      for (let i = 0; i < 80 && !done; i++) {
        const png = await shoot(p)
        const read = await p.evaluate(([png]) => gate.read(png, { name: 'frame' }, 4), [png] as const)
        seen.push(read.qr, read.jsqr, read.zxing)
      }
      // (Fewer on a busy machine, where each screenshot takes longer.)
      expect(seen.length).toBeGreaterThan(9)
      for (const s of seen) if (s !== undefined) expect(s).toBe(text)
      await p.context().close()
    }
  }, 120_000)

  it('lifts off within a few milliseconds a frame', async (ctx) => {
    if (!browser) return ctx.skip()
    const p = await open(2)
    const cost = await p.evaluate((o) => gate.lift(o), { text: newForm(LETTERS[0]), size: 236, theme: 'light' as const })
    console.log('lift-off, script per frame (ms):', JSON.stringify(cost))
    if (process.env.GATE_REPORT) writeFileSync(process.env.GATE_REPORT + '.lift.json', JSON.stringify(cost))
    expect(cost.frames).toBeGreaterThan(30)
    // (Headless Chromium draws in software: the budget here is looser than on a device.)
    expect(cost.mean).toBeLessThan(8)
    await p.context().close()
  }, 60_000)
})
