import { encode } from 'uqr'
import { seedOf } from '@/lib/flock'

// The code Add a device shows, as one plan that everything draws from: which
// modules are dark, where each one sits, the shapes they're drawn as, and the
// order they land and lift off in. The still picture (flock-code.tsx) and the
// flock on the canvas (flight.ts) both read it, so the hand-over between them
// is the same shapes in the same places.
//
// Whatever a camera reads is a standard QR code, still, dark on light: the
// drawing changes how the dots look, never what they say.
//
//   - Each dark module is a soft pebble, a touch smaller than its cell.
//   - Two dark modules side by side, or one above the other, are joined, so a
//     run reads as one plump shape. Ink is only ever added between two dark
//     modules, never into a light one.
//   - The finder patterns are a rounded ring and a rounded core, keeping their
//     1:1:3:1:1.
//   - The middle is cleared for the mark, within what error correction can
//     spare, with a module of clear space round it.
//   - The quiet zone, four modules all round, is left alone.

/** The clear margin round the code, in modules: the four cameras are promised. */
export const QUIET = 4
/** How much of a cell a pebble fills, and how round it is. */
const PEBBLE = 0.96
const RADIUS = 0.34
/** The cleared middle, in modules (wide, because the mark is): chosen by the scan gate (anywhere/scan-gate.test.ts). */
export const HOLE = { w: 15, h: 11 }

export type Module = {
  x: number
  y: number
  /** Which finder pattern it's part of (0 top-left, 1 top-right, 2 bottom-left), or -1 for the rest. */
  finder: number
}

export type Layout = {
  /** What the code says. */
  text: string
  /** Modules across, without the quiet zone. */
  n: number
  version: number
  /** Whether each module is dark, as drawn (the hole cleared). */
  dark: boolean[][]
  /** The cleared middle, in modules: where it starts and how big it is. */
  hole: { x: number; y: number; w: number; h: number }
  /** Every dark module that's drawn, the finder patterns' too. */
  modules: Module[]
  /** The data's pebbles and the joins between them, as one path in module units. */
  ink: string
  /** The three finder patterns, ring and core, as one even-odd path. */
  finders: string
  /** The finder patterns' top-left corners. */
  eyes: [number, number][]
  /** What the choreography is seeded from: the code's own letters, so it's the same every time for the same code. */
  seed: number
}

/** The plan for a code: everything the drawing and the flock need. */
export function layout(text: string, { hole = HOLE, pebble = PEBBLE }: { hole?: { w: number; h: number }; pebble?: number } = {}): Layout {
  const qr = encode(text, { ecc: 'H', border: 0 })
  const n = qr.size
  // Odd on odd: the hole centred on the middle module.
  const hw = hole.w % 2 === n % 2 ? hole.w : hole.w + 1
  const hh = hole.h % 2 === n % 2 ? hole.h : hole.h + 1
  const hx = (n - hw) / 2
  const hy = (n - hh) / 2
  const inHole = (x: number, y: number) => x >= hx && x < hx + hw && y >= hy && y < hy + hh
  const finderOf = (x: number, y: number) => (x < 7 && y < 7 ? 0 : x >= n - 7 && y < 7 ? 1 : x < 7 && y >= n - 7 ? 2 : -1)

  const dark = qr.data.map((row, y) => row.map((on, x) => on && !inHole(x, y)))
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < n && y < n && dark[y][x]
  const data = (x: number, y: number) => at(x, y) && finderOf(x, y) < 0

  const modules: Module[] = []
  let ink = ''
  const m = (1 - pebble) / 2
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (!dark[y][x]) continue
      const finder = finderOf(x, y)
      modules.push({ x, y, finder })
      if (finder >= 0) continue
      ink += roundRect(x + m, y + m, pebble, pebble, RADIUS)
      // Joins: only ever between two dark modules (centre to centre), so no light module takes any ink.
      if (data(x + 1, y)) ink += rect(x + 0.5, y + m, 1, pebble)
      if (data(x, y + 1)) ink += rect(x + m, y + 0.5, pebble, 1)
      // Four in a square: the gap where their joins cross is theirs too.
      if (data(x + 1, y) && data(x, y + 1) && data(x + 1, y + 1)) ink += rect(x + 0.5, y + 0.5, 1, 1)
    }
  }
  const eyes: [number, number][] = [
    [0, 0],
    [n - 7, 0],
    [0, n - 7],
  ]
  const finders = eyes.map(([x, y]) => `${roundRect(x, y, 7, 7, 2.2)}${roundRect(x + 1, y + 1, 5, 5, 1.5)}${roundRect(x + 2, y + 2, 3, 3, 1)}`).join('')
  return { text, n, version: qr.version, dark, hole: { x: hx, y: hy, w: hw, h: hh }, modules, ink, finders, eyes, seed: seedOf(lettersOf(text)) }
}

/** A code's own letters, lowercase: the choreography is seeded from these, so a code's case never changes it. */
export const lettersOf = (text: string) => (/anywhere\/([a-z2-7]{69})/i.exec(text)?.[1] ?? text).toLowerCase()

// ── The order things move in ──

/** For each module, when it lands (0–1 of the landing): the finder patterns first, then the data rippling out from them. */
export function landingOrder(l: Layout, random: () => number) {
  const centres = l.eyes.map(([x, y]) => [x + 3, y + 3])
  const far = Math.hypot(l.n, l.n)
  return l.modules.map((m) => {
    if (m.finder >= 0) return 0.06 * random()
    const d = Math.min(...centres.map(([cx, cy]) => Math.hypot(m.x - cx, m.y - cy)))
    return 0.12 + 0.82 * (d / far) * 1.25 + 0.06 * random()
  })
}

/** For each module, when it lifts off (0–1 of the lift): from the middle out, the finder patterns last. */
export function liftOrder(l: Layout, random: () => number) {
  const c = (l.n - 1) / 2
  const far = Math.hypot(c, c)
  return l.modules.map((m) => {
    if (m.finder >= 0) return 0.86 + 0.08 * (m.finder / 2) + 0.06 * random()
    return 0.78 * (Math.hypot(m.x - c, m.y - c) / far) + 0.06 * random()
  })
}

const f = (v: number) => +v.toFixed(3)

export function roundRect(x: number, y: number, w: number, h: number, r: number) {
  return (
    `M${f(x + r)} ${f(y)}h${f(w - 2 * r)}a${r} ${r} 0 0 1 ${r} ${r}v${f(h - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${r}` +
    `h${f(-(w - 2 * r))}a${r} ${r} 0 0 1 ${-r} ${-r}v${f(-(h - 2 * r))}a${r} ${r} 0 0 1 ${r} ${-r}z`
  )
}

const rect = (x: number, y: number, w: number, h: number) => `M${f(x)} ${f(y)}h${f(w)}v${f(h)}h${f(-w)}z`

// ── Colours ──
// The tile is paper in both themes: a code is never drawn inverted. In the dark it's a shade dimmer, on a soft
// halo, so it doesn't glare. The ink is Murmur's own violet-black (BRAND.ink), well past 10:1 on either paper.

export const PAPER = { light: '#FFFCF4', dark: '#EEEAE1' }
export const INK = '#1D1626'
