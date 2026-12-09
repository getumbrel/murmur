// The flock's own toolkit: easing, springs, colour, 2D matrices, and reading
// the mark's two buddies off its rendered SVG as silhouettes with a seat for
// each bird. Shared by the welcome's murmuration (features/onboarding/
// murmuration.ts) and the code that lands and lifts off as a flock
// (features/anywhere/flight.ts), so both are one flock.

export const TAU = Math.PI * 2

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
export const smooth = (v: number, lo: number, hi: number) => {
  const x = clamp((v - lo) / (hi - lo), 0, 1)
  return x * x * (3 - 2 * x)
}
export const easeInOutCubic = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2)
export const easeOutCubic = (x: number) => 1 - (1 - x) ** 3
/** A spring's step response, 0 → 1, `t` seconds in. */
export const spring = (t: number, omega: number, zeta: number) => {
  if (t <= 0) return 0
  const wd = omega * Math.sqrt(1 - zeta * zeta)
  return 1 - Math.exp(-zeta * omega * t) * (Math.cos(wd * t) + ((zeta * omega) / wd) * Math.sin(wd * t))
}
/** A struck spring: 0, out to about ±1, back to 0. */
export const ring = (t: number, omega: number, zeta: number) => {
  if (t <= 0) return 0
  const wd = omega * Math.sqrt(1 - zeta * zeta)
  return Math.exp(-zeta * omega * t) * Math.sin(wd * t)
}

export type RGB = [number, number, number]
export const hex = (s: string): RGB => {
  const n = parseInt(s.replace('#', '').slice(0, 6), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
export const mix = (a: RGB, b: RGB, k: number): RGB => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]
export const css = (c: RGB) => `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`

export type Pt = [number, number]
/** A 2D affine matrix, [a b c d e f] as in DOMMatrix. */
export type Mat = [number, number, number, number, number, number]
export const mul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
]
export const apply = (m: Mat, [x, y]: Pt): Pt => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]

export type Stop = { at: number; color: RGB }
export type Body = {
  path: Path2D
  /** The body's own gradient, in mark units, so the dots are lit the way the mark is. */
  from: Pt
  to: Pt
  stops: Stop[]
  /** Its flat colour in flight: the middle of its gradient. */
  flight: RGB
  /** Feet, centre: where it squashes from. */
  foot: Pt
  side: -1 | 1
  seats: { x: number; y: number; color: RGB }[]
  spacing: number
  /** This buddy alone, drawn by the mark itself (light, volume, eyes shut), once it's ready. */
  image: { bitmap: HTMLCanvasElement | null }
}

/**
 * One buddy on its own, rendered by the real mark: the other buddy, the seam
 * where they touch and the floor shadow taken out, eyes shut. The swelling
 * dots reveal this, so the buddy the flock makes is already the real one,
 * lit and shaded, and the hand-over to the live mark is only the seam
 * melting as they touch (and the shadow, as they land).
 */
export function portrait(svg: SVGSVGElement, side: 0 | 1, scale: number) {
  const clone = svg.cloneNode(true) as SVGSVGElement
  const vb = svg.viewBox.baseVal
  clone.setAttribute('width', String(Math.ceil(vb.width * scale)))
  clone.setAttribute('height', String(Math.ceil(vb.height * scale)))
  clone.removeAttribute('style')
  clone.querySelectorAll('g[filter] > path')[1 - side]?.remove()
  clone.querySelectorAll('rect[mask], ellipse[fill*="sh)"]').forEach((el) => el.remove())
  const eyes = clone.querySelectorAll('.mm-eyes')
  eyes[1 - side]?.remove()
  const live = svg.querySelectorAll<SVGGElement>('.mm-eyes')[side]
  if (live && eyes[side]) {
    // Shut, around the same point the blink squeezes to (brand.css).
    const bb = live.getBBox()
    const y = bb.y + bb.height * 0.55
    eyes[side].setAttribute('transform', `translate(0 ${y}) scale(1 0.1) translate(0 ${-y})`)
  }
  const img = new Image()
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(clone))
  // Painted once into a bitmap: drawn straight from the SVG, the browser
  // would run its filter again every frame the scale changes.
  const out: { bitmap: HTMLCanvasElement | null } = { bitmap: null }
  img
    .decode()
    .then(() => {
      const c = document.createElement('canvas')
      c.width = Math.ceil(vb.width * scale)
      c.height = Math.ceil(vb.height * scale)
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
      out.bitmap = c
    })
    .catch(() => {})
  return out
}

/** Where on a gradient (0–1) a point falls, and the colour there. */
export function shade(b: Pick<Body, 'from' | 'to' | 'stops'>, x: number, y: number): RGB {
  const [dx, dy] = [b.to[0] - b.from[0], b.to[1] - b.from[1]]
  const k = clamp(((x - b.from[0]) * dx + (y - b.from[1]) * dy) / (dx * dx + dy * dy), 0, 1)
  const s = b.stops
  for (let i = 1; i < s.length; i++) {
    if (k <= s[i].at) return mix(s[i - 1].color, s[i].color, (k - s[i - 1].at) / (s[i].at - s[i - 1].at || 1))
  }
  return s[s.length - 1].color
}

/** '0.3' or '30%' → 0.3. */
const frac = (v: string | null | undefined, d: number) => (v == null ? d : v.endsWith('%') ? parseFloat(v) / 100 : parseFloat(v))

/** Read the two buddies off the rendered mark: outline, gradient, and seats for the birds. */
export function readBodies(svg: SVGSVGElement, ctx: CanvasRenderingContext2D, perBody: number, scale: number, random: () => number = Math.random): Body[] {
  // The mark draws its two bodies, left then right, inside its volume filter.
  const paths = [...svg.querySelectorAll<SVGPathElement>('g[filter] > path')]
  return paths.slice(0, 2).map((el, i) => {
    const path = new Path2D(el.getAttribute('d')!)
    const box = el.getBBox()
    const grad = svg.querySelector(`#${CSS.escape(/#([^)]+)/.exec(el.getAttribute('fill') ?? '')?.[1] ?? '')}`)
    const num = (a: string, d: number) => frac(grad?.getAttribute(a), d)
    const stops: Stop[] = [...(grad?.querySelectorAll('stop') ?? [])].map((s) => ({
      at: frac(s.getAttribute('offset'), 0),
      color: hex(s.getAttribute('stop-color') ?? '#888'),
    }))
    if (!stops.length) stops.push({ at: 0, color: hex('#888') }, { at: 1, color: hex('#888') })
    const from: Pt = [box.x + num('x1', 0) * box.width, box.y + num('y1', 0) * box.height]
    const to: Pt = [box.x + num('x2', 1) * box.width, box.y + num('y2', 0) * box.height]
    const lit = { from, to, stops }

    // Seats: a jittered hex grid inside the silhouette, plus a ring along its
    // edge so the dotted buddy already reads as a buddy. Sized so there's
    // about one bird per seat.
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    let area = 0
    for (let y = box.y; y < box.y + box.height; y += 2)
      for (let x = box.x; x < box.x + box.width; x += 2) if (ctx.isPointInPath(path, x + 1, y + 1)) area += 4
    const len = el.getTotalLength()
    // Seats at spacing d: area / (0.866 d²) inside plus len / (1.1 d) on the
    // edge should come to about perBody. Solve for 1/d.
    const qa = area / 0.866
    const qb = len / 1.1
    const d = (2 * qa) / (-qb + Math.sqrt(qb * qb + 4 * qa * perBody))
    const seats: Body['seats'] = []
    const edge = Math.round(len / (d * 1.1))
    for (let n = 0; n < edge; n++) {
      const p = el.getPointAtLength((n / edge) * len)
      seats.push({ x: p.x, y: p.y, color: shade(lit, p.x, p.y) })
    }
    for (let row = 0, y = box.y + d * 0.6; y < box.y + box.height; y += d * 0.866, row++) {
      for (let x = box.x + (row % 2 ? d / 2 : 0) + d * 0.4; x < box.x + box.width; x += d) {
        const jx = x + (random() - 0.5) * d * 0.3
        const jy = y + (random() - 0.5) * d * 0.3
        if (ctx.isPointInPath(path, jx, jy)) seats.push({ x: jx, y: jy, color: shade(lit, jx, jy) })
      }
    }
    const side = i ? 1 : -1
    return {
      path,
      ...lit,
      flight: shade(lit, (from[0] + to[0]) / 2, (from[1] + to[1]) / 2),
      foot: [box.x + box.width / 2, box.y + box.height],
      side,
      seats,
      spacing: d,
      image: portrait(svg, i ? 1 : 0, scale),
    }
  })
}


/** A repeatable stream of numbers in [0, 1) from a seed (mulberry32): the same choreography every time for the same seed. */
export function seeded(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A seed from some text (FNV-1a). */
export function seedOf(text: string) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return h >>> 0
}
