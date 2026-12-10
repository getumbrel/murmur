import { BRAND } from '@/ui/brand'
import {
  TAU,
  clamp,
  css,
  easeInOutCubic,
  easeOutCubic,
  hex,
  mix,
  readBodies,
  seeded,
  smooth,
  type Body,
  type RGB,
} from '@/lib/flock'
import { INK, QUIET, landingOrder, liftOrder, type Layout } from './code-art'

// The code as a flock: one canvas, one clock (docs/MOTION.md, "The code").
//
//   wheel   while the code is on its way, a few hundred birds wheel inside the tile
//   land    each dark module takes its seat, the finder patterns first, the data
//           rippling out from them; then the still drawing takes over, the same
//           shapes in the same places
//   reseat  a new code: the old one's birds take the new one's seats
//   lift    the device is in: the modules lift off from the middle out, round into
//           dots, turn once as a tight murmuration while the paper wipes away,
//           and pour into the two buddies of a larger mark, which takes over
//
// The canvas is laid over the whole window only while something is flying, and
// goes the moment nothing is. Nothing here is ever drawn over a code that can
// be scanned: while one is live there's no canvas at all. It pauses with the tab.
// In a sheet, the lift keeps to the sheet: it's drawn only on the sheet's own
// surface, and once the code has gone it rides with the sheet as it settles to
// its new height, so no bird is ever over what's behind it.

type Rect = { left: number; top: number; width: number; height: number }
type Bird = { x: number; y: number; vx: number; vy: number; r: number; u: number; v: number; w: number; ph: number }

/** The landing, start to still (s): never later to a scannable code than the reveal it replaced. */
export const LAND_S = 0.56
const LAND_FADE_S = 0.1
const RESEAT_S = 0.5
/**
 * The lift's beats (s), from the moment the device is known. The paper folds away (`fold`) as the view changes under
 * it (`swap`); only once it's gone (`clear`) may anything new come up where it was.
 */
export const LIFT = { ring: 0.14, lifted: 0.6, small: [0.4, 0.58], swap: 0.6, fold: [0.57, 0.86], clear: 0.86, gather: [0.7, 1.3], pour: [1.3, 1.62], swell: [1.6, 1.75], land: 1.75, end: 1.95 }

const VIOLET = hex(BRAND.violet)
const CORAL = hex(BRAND.coral)
const INK_RGB = hex(INK)
const GREY: RGB = [150, 146, 156]

export type Beat = 'wide' | 'swap' | 'clear' | 'landed'

export type Flight = ReturnType<typeof createFlight>

export function createFlight() {
  let canvas: HTMLCanvasElement | null = null
  let ctx: CanvasRenderingContext2D | null = null
  let dpr = 1
  let raf = 0
  let last = 0
  let birds: Bird[] = []
  let scene: ((t: number, dt: number) => boolean) | null = null
  let t = 0
  /** How fast the clock runs: 1, but for the scan gate, which slows a landing down to read every frame of it. */
  let pace = 1
  /** The whole page's frame cost, for measuring (ms of script per frame). */
  const stats = { frames: 0, total: 0, worst: 0 }

  const ensure = () => {
    if (canvas) return
    canvas = document.createElement('canvas')
    canvas.setAttribute('aria-hidden', 'true')
    canvas.dataset.flight = ''
    Object.assign(canvas.style, { position: 'fixed', inset: '0', width: '100vw', height: '100vh', pointerEvents: 'none', zIndex: '2147483000' })
    document.body.append(canvas)
    ctx = canvas.getContext('2d')
    size()
  }
  const size = () => {
    if (!canvas) return
    dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = Math.round(window.innerWidth * dpr)
    const h = Math.round(window.innerHeight * dpr)
    if (canvas.width !== w) canvas.width = w
    if (canvas.height !== h) canvas.height = h
  }
  /** What a scene puts back if it's stopped part way (the still drawing it was fading in, say). */
  let undo: (() => void) | null = null
  const drop = () => {
    cancelAnimationFrame(raf)
    raf = 0
    canvas?.remove()
    canvas = null
    ctx = null
    scene = null
    undo?.()
    undo = null
    document.removeEventListener('visibilitychange', onVisibility)
  }
  /** A new scene takes over from whatever was playing: that one puts back what it had changed first. */
  const takeOver = () => {
    undo?.()
    undo = null
  }

  const frame = (now: number) => {
    raf = 0
    if (!scene || !ctx) return
    const began = performance.now()
    const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60
    last = now
    t += dt * pace
    size()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, canvas!.width, canvas!.height)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    let going = false
    try {
      going = scene(t, dt)
    } catch {
      going = false
    }
    const spent = performance.now() - began
    stats.frames += 1
    stats.total += spent
    stats.worst = Math.max(stats.worst, spent)
    if (going) raf = requestAnimationFrame(frame)
    else drop()
  }
  const play = (next: (t: number, dt: number) => boolean, restore?: () => void) => {
    ensure()
    undo = restore ?? null
    document.addEventListener('visibilitychange', onVisibility)
    scene = next
    t = 0
    last = 0
    if (!raf && !document.hidden) raf = requestAnimationFrame(frame)
  }
  const onVisibility = () => {
    if (!scene) return
    cancelAnimationFrame(raf)
    raf = 0
    if (!document.hidden) {
      last = 0
      raf = requestAnimationFrame(frame)
    }
  }

  // ── Drawing ──

  /** Dots, batched by colour: one path per colour bucket. */
  const dots = (list: { x: number; y: number; r: number; c: RGB; a: number }[]) => {
    const buckets = new Map<string, typeof list>()
    for (const d of list) {
      if (d.a <= 0.01 || d.r <= 0.05) continue
      const key = `${(d.c[0] / 8) | 0},${(d.c[1] / 8) | 0},${(d.c[2] / 8) | 0},${Math.round(d.a * 8)}`
      const b = buckets.get(key)
      if (b) b.push(d)
      else buckets.set(key, [d])
    }
    for (const list of buckets.values()) {
      ctx!.globalAlpha = list[0].a
      ctx!.fillStyle = css(list[0].c)
      ctx!.beginPath()
      for (const d of list) {
        ctx!.moveTo(d.x + d.r, d.y)
        ctx!.arc(d.x, d.y, d.r, 0, TAU)
      }
      ctx!.fill()
    }
    ctx!.globalAlpha = 1
  }

  const rectOf = (el: Element): Rect => {
    const r = el.getBoundingClientRect()
    return { left: r.left, top: r.top, width: r.width, height: r.height }
  }
  /** Where module (x, y)'s middle is on screen. */
  const seatOf = (tile: Rect, l: Layout, x: number, y: number) => {
    const u = tile.width / (l.n + QUIET * 2)
    return { x: tile.left + (QUIET + x + 0.5) * u, y: tile.top + (QUIET + y + 0.5) * u, u }
  }
  /** The tile's own rounded shape, to keep the wheeling birds inside it. */
  const clipTo = (tile: Rect, radius: number) => {
    ctx!.beginPath()
    ctx!.roundRect(tile.left, tile.top, tile.width, tile.height, radius)
    ctx!.clip()
  }

  /** A point on the flock's turning sheet, for a bird, at `t`, around (cx, cy) at scale A. */
  const sheet = (b: Bird, t: number, cx: number, cy: number, A: number, turn: number) => {
    const ay = turn
    const ax = 0.4 + 0.3 * Math.sin(t * 0.7)
    const az = -0.3 + 0.25 * Math.sin(t * 0.5)
    const u = b.u + 0.12 * Math.sin(t * 1.3 + b.ph)
    let x = u * A
    let y = b.v * A * (0.8 + 0.25 * Math.sin(u * 3 - t * 1.2)) * (1 - 0.5 * u * u)
    let z = A * (0.45 * Math.sin(u * 2.4 + t * 1.6) + 0.2 * Math.sin(b.v * 2.2 + t * 1.1) + 0.06 * b.w)
    ;[x, z] = [x * Math.cos(ay) + z * Math.sin(ay), -x * Math.sin(ay) + z * Math.cos(ay)]
    ;[y, z] = [y * Math.cos(ax) - z * Math.sin(ax), y * Math.sin(ax) + z * Math.cos(ax)]
    ;[x, y] = [x * Math.cos(az) - y * Math.sin(az), x * Math.sin(az) + y * Math.cos(az)]
    return { x: cx + x, y: cy + y, depth: A > 1 ? clamp(z / A, -1, 1) * 0.5 + 0.5 : 0.5 }
  }
  /** A bird chasing a point on a spring, stiffer as `k` rises. */
  const chase = (b: Bird, tx: number, ty: number, k: number, dt: number, zeta = 0.66) => {
    const damp = 2 * Math.sqrt(k) * zeta
    b.vx += ((tx - b.x) * k - b.vx * damp) * dt
    b.vy += ((ty - b.y) * k - b.vy * damp) * dt
    b.x += b.vx * dt
    b.y += b.vy * dt
  }
  const g = (random: () => number) => (random() + random() + random() - 1.5) / 1.5
  const newBird = (random: () => number, x: number, y: number): Bird => ({
    x,
    y,
    vx: 0,
    vy: 0,
    r: 0.8 + random() * 0.8,
    u: random() * 2 - 1,
    v: g(random),
    w: g(random),
    ph: random() * TAU,
  })

  // ── The scenes ──

  /** While the code is on its way: birds wheel inside the tile. Goes on until it's told what to land as. */
  function wheel(tile: Element, seed = 1) {
    const random = seeded(seed)
    const r0 = rectOf(tile)
    const count = 240
    takeOver()
    birds = Array.from({ length: count }, () => newBird(random, r0.left + r0.width * (0.3 + 0.4 * random()), r0.top + r0.height * (0.3 + 0.4 * random())))
    play((t, dt) => {
      if (!tile.isConnected) return false
      const r = rectOf(tile)
      const cx = r.left + r.width / 2
      const cy = r.top + r.height / 2
      const A = r.width * 0.36
      const fade = smooth(t, 0, 0.35)
      ctx!.save()
      clipTo(r, r.width * 0.09)
      const list = birds.map((b) => {
        const p = sheet(b, t + 0.6, cx, cy, A, t * 0.55 + 0.3)
        chase(b, p.x, p.y, 34, dt)
        return { x: b.x, y: b.y, r: b.r * (0.8 + 0.7 * p.depth), c: INK_RGB, a: fade * (0.3 + 0.55 * p.depth) }
      })
      dots(list)
      ctx!.restore()
      return true
    })
  }

  /**
   * The code takes its seats: from wherever the birds are (or the middle of the tile, or another code's seats), each
   * dark module flies to its own, and the still drawing (`ink`, `mark`) comes up as the last of them land.
   */
  function land(tile: Element, l: Layout, { ink, mark, from, done }: { ink: HTMLElement | SVGElement; mark?: HTMLElement | null; from?: Layout; done?: () => void }) {
    const random = seeded(l.seed)
    const r0 = rectOf(tile)
    const order = landingOrder(l, random)
    const cx0 = r0.left + r0.width / 2
    const cy0 = r0.top + r0.height / 2
    // Where each module sets off from: the birds (paired by angle round the middle, so no paths cross), the old code's
    // seats, or a little burst at the middle when there were none.
    const angle = (x: number, y: number) => Math.atan2(y - cy0, x - cx0)
    const seats = l.modules.map((m) => seatOf(r0, l, m.x, m.y))
    const byAngle = seats.map((s, i) => ({ i, a: angle(s.x, s.y) })).sort((a, b) => a.a - b.a)
    const sources: { x: number; y: number; r: number; c: RGB }[] = from
      ? from.modules.map((m) => ({ ...seatOf(r0, from, m.x, m.y), r: seatOf(r0, from, 0, 0).u * 0.45, c: GREY }))
      : birds.length
        ? birds.map((b) => ({ x: b.x, y: b.y, r: b.r, c: INK_RGB }))
        : Array.from({ length: 160 }, () => ({ x: cx0 + (random() - 0.5) * r0.width * 0.2, y: cy0 + (random() - 0.5) * r0.height * 0.2, r: 1, c: INK_RGB }))
    const srcByAngle = sources.map((s, i) => ({ i, a: angle(s.x, s.y) })).sort((a, b) => a.a - b.a)
    const start: { x: number; y: number; r: number; c: RGB }[] = new Array(seats.length)
    byAngle.forEach(({ i }, rank) => {
      const s = sources[srcByAngle[Math.floor((rank / byAngle.length) * srcByAngle.length)].i]
      start[i] = { x: s.x + (random() - 0.5) * 2, y: s.y + (random() - 0.5) * 2, r: s.r, c: s.c }
    })
    // Each one curls a little on its way, its own way.
    const curl = seats.map(() => (random() - 0.5) * 0.5)
    const total = from ? RESEAT_S : LAND_S
    const flight = from ? 0.24 : 0.26
    const spread = total - flight
    takeOver()
    ink.style.opacity = '0'
    ink.style.transition = 'none'
    if (mark) {
      mark.style.transition = 'none'
      mark.style.opacity = '0'
    }
    birds = []
    play((t) => {
      if (!tile.isConnected) {
        ink.style.opacity = ''
        return false
      }
      const r = rectOf(tile)
      const list = seats.map((_, i) => {
        const m = l.modules[i]
        const s = seatOf(r, l, m.x, m.y)
        const p = easeOutCubic(clamp((t - order[i] * spread) / flight, 0, 1))
        const a = start[i]
        // Moved by where the tile is now (a sheet still settling), so they land where the code is.
        const dx = s.x - a.x
        const dy = s.y - a.y
        const bend = Math.sin(Math.PI * p) * curl[i]
        return {
          x: a.x + dx * p - dy * bend,
          y: a.y + dy * p + dx * bend,
          r: a.r + (s.u * 0.47 - a.r) * p,
          c: mix(a.c, INK_RGB, p),
          a: 1,
        }
      })
      const handover = smooth(t, total - 0.02, total + LAND_FADE_S)
      ctx!.globalAlpha = 1
      if (handover < 1) {
        ctx!.save()
        ctx!.globalAlpha = 1 - handover
        dots(list.map((d) => ({ ...d, a: 1 - handover })))
        ctx!.restore()
      }
      ink.style.opacity = String(handover)
      if (mark) {
        const k = smooth(t, total * 0.45, total + LAND_FADE_S)
        mark.style.opacity = String(k)
        mark.style.transform = `scale(${(0.86 + 0.14 * easeOutCubic(k)).toFixed(4)})`
      }
      if (handover >= 1) {
        // Settled before its own transitions come back, so nothing eases on after it's landed.
        ink.style.opacity = ''
        if (mark) {
          mark.style.opacity = ''
          mark.style.transform = ''
        }
        void getComputedStyle(ink).opacity
        if (mark) void getComputedStyle(mark).opacity
        ink.style.transition = ''
        if (mark) mark.style.transition = ''
        done?.()
        return false
      }
      return true
    }, () => {
      ink.style.opacity = ''
      ink.style.transition = ''
      if (mark) {
        mark.style.opacity = ''
        mark.style.transform = ''
        mark.style.transition = ''
      }
    })
  }

  type LiftOptions = {
    ink: HTMLElement | SVGElement
    /** The tile's paper, the halo and the small mark in the code: they go as the flock takes over. */
    paper: HTMLElement
    small?: HTMLElement | null
    /** The larger mark the flock pours into: there once the view has changed (beat 'swap'). */
    mark: () => HTMLElement | null
    onBeat: (beat: Beat) => void
    /** Shorter: for a moment that happened while nobody was looking. */
    short?: boolean
  }

  /** The device is in: the code lifts off, turns once as a murmuration, and pours into the larger mark. */
  function lift(tile: Element, l: Layout, { ink, paper, small, mark, onBeat, short }: LiftOptions) {
    takeOver()
    const random = seeded(l.seed ^ 0x9e3779b9)
    const speed = short ? 1.7 : 1
    const r0 = rectOf(tile)
    const order = liftOrder(l, random)
    const c = (l.n - 1) / 2
    const paperColour = hex(rgbToHex(getComputedStyle(paper).backgroundColor))
    const radius = r0.width * 0.09
    const accent = BRAND.violet
    // Every dark module is a bird: its sheet position comes from where it was in the code (left modules make the left
    // wing, and the left buddy).
    const flock = l.modules.map((m, i) => {
      const s = seatOf(r0, l, m.x, m.y)
      const b = newBird(random, s.x, s.y)
      b.u = clamp((m.x - c) / c, -1, 1) * 0.9 + (random() - 0.5) * 0.1
      b.v = clamp((m.y - c) / c, -1, 1) * 0.55 + g(random) * 0.25
      return { b, m, side: m.x < c ? 0 : 1, liftAt: LIFT.ring + 0.05 + order[i] * (LIFT.lifted - LIFT.ring - 0.17), seat: -1, delay: random() * 0.1, spare: false }
    })
    let bodies: Body[] | null = null
    let at = { x: 0, y: 0, s: 1 }
    let swapped = false
    let wide = false
    let landed = false
    let swapCentre = { x: r0.left + r0.width / 2, y: r0.top + r0.height / 2 }
    let vb: DOMRect | null = null
    let clear = false
    // The sheet it's in, if any: the flock is drawn only on its surface, and rides with it once the code has gone.
    const sheetEl = tile.closest<HTMLElement>('[data-sheet]')
    const corners = sheetEl
      ? (() => {
          const s = getComputedStyle(sheetEl)
          return [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius].map((v) => parseFloat(v) || 0)
        })()
      : null
    /** The code's middle, from the sheet's corner. */
    let fromSheet: { x: number; y: number } | null = null
    /** Where the sheet was last frame. */
    let sheetAt: Rect | null = null

    const place = (el: HTMLElement) => {
      const svg = el.querySelector('svg')!
      const box = svg.getBoundingClientRect()
      vb = svg.viewBox.baseVal as unknown as DOMRect
      const s = box.height / vb.height
      return { x: box.left - vb.x * s, y: box.top - vb.y * s, s }
    }

    play((T, dt) => {
      const t = T * speed
      const step = dt * speed
      const r = swapped ? null : rectOf(tile)
      const surface = sheetEl?.isConnected ? rectOf(sheetEl) : null
      if (r) {
        swapCentre = { x: r.left + r.width / 2, y: r.top + r.height / 2 }
        if (surface) fromSheet = { x: swapCentre.x - surface.left, y: swapCentre.y - surface.top }
      } else if (surface && fromSheet) swapCentre = { x: surface.left + fromSheet.x, y: surface.top + fromSheet.y }
      // As the sheet moves (settling to its new height), the flock is carried with it, as one: its springs only ever
      // pull the birds about within the sheet, never after it.
      if (surface && sheetAt) {
        const dx = surface.left - sheetAt.left
        const dy = surface.top - sheetAt.top
        if (dx || dy)
          for (const f of flock) {
            f.b.x += dx
            f.b.y += dy
          }
      }
      if (surface) sheetAt = surface
      if (surface && corners) {
        ctx!.save()
        ctx!.beginPath()
        ctx!.roundRect(surface.left, surface.top, surface.width, surface.height, corners)
        ctx!.clip()
      }
      if (!wide) {
        wide = true
        onBeat('wide')
      }
      // The still drawing gives way to the dots over a few frames, so the joins between modules melt rather than snap.
      if (t >= LIFT.ring && ink.style.opacity !== '0') {
        ink.style.transition = 'none'
        ink.style.opacity = String(1 - smooth(t, LIFT.ring, LIFT.ring + 0.1))
      }
      if (!swapped && t >= LIFT.swap) {
        swapped = true
        onBeat('swap')
      }
      const big = swapped ? mark() : null
      if (big && !bodies) {
        const svg = big.querySelector('svg')
        if (svg) {
          at = place(big)
          const perBody = Math.min(150, Math.ceil(flock.length / 2))
          bodies = readBodies(svg, ctx!, perBody, (big.offsetHeight / (vb?.height || 58)) * dpr * 1.25, random)
          ctx!.setTransform(dpr, 0, 0, dpr, 0, 0)
          if (bodies.length < 2 || bodies.some((b) => !b.seats.length)) bodies = null
          else assign(bodies)
        }
      }
      if (big && bodies) at = place(big)
      const markCentre = big ? { x: big.getBoundingClientRect().left + big.offsetWidth / 2, y: big.getBoundingClientRect().top + big.offsetHeight / 2 } : swapCentre

      // The small buddies in the middle step back as the birds round them, so nothing is left there to vanish.
      if (small && t >= LIFT.small[0]) {
        const k = easeOutCubic(clamp((t - LIFT.small[0]) / (LIFT.small[1] - LIFT.small[0]), 0, 1))
        small.style.transition = 'none'
        small.style.opacity = String(1 - k)
        small.style.transform = `scale(${(1 - 0.12 * k).toFixed(4)})`
      }
      if (!clear && t >= LIFT.clear) {
        clear = true
        onBeat('clear')
      }

      // A ring sweeps out from the middle as it's known.
      const ringK = clamp(t / 0.5, 0, 1)
      if (ringK < 1) {
        const rr = r ?? r0
        ctx!.save()
        ctx!.globalAlpha = 0.55 * (1 - easeOutCubic(ringK))
        ctx!.strokeStyle = accent
        ctx!.lineWidth = 2.5 + 3 * (1 - ringK)
        ctx!.beginPath()
        ctx!.arc(swapCentre.x, swapCentre.y, rr.width * (0.1 + 0.62 * easeOutCubic(ringK)), 0, TAU)
        ctx!.stroke()
        ctx!.restore()
      }

      // The flock's centre and size: the code's middle, then the mark's, as the sheet settles.
      const k = smooth(t, LIFT.gather[0], LIFT.gather[1])
      const cx = swapCentre.x + (markCentre.x - swapCentre.x) * k
      const cy = swapCentre.y + (markCentre.y - swapCentre.y) * k
      const A = r0.width * (0.4 - 0.18 * k)
      const turn = 0.4 + 2.4 * easeInOutCubic(smooth(t, LIFT.lifted - 0.1, LIFT.gather[1]))
      const swell = easeOutCubic(clamp((t - LIFT.swell[0]) / (LIFT.swell[1] - LIFT.swell[0]), 0, 1))
      // The paper: in the DOM until the canvas has it, then it folds away into the flock, the same rounded tile
      // going with the birds as they gather, smaller and fainter, so every frame is one deliberate shape (and in the
      // dark it only ever dims, never flashes).
      if (t >= LIFT.fold[0]) paper.style.opacity = '0'
      const foldK = clamp((t - LIFT.fold[0]) / (LIFT.fold[1] - LIFT.fold[0]), 0, 1)
      if (t >= LIFT.fold[0] && foldK < 1) {
        const s = 1 - 0.45 * easeInOutCubic(foldK)
        const w = r0.width * s
        ctx!.save()
        ctx!.globalAlpha = (1 - easeOutCubic(foldK)) * (1 - foldK)
        ctx!.fillStyle = css(paperColour)
        ctx!.beginPath()
        ctx!.roundRect(cx - w / 2, cy - w / 2, w, w, radius * s)
        ctx!.fill()
        ctx!.restore()
      }

      if (t < LIFT.ring) {
        // (The still drawing is still up: nothing of the flock shows yet.)
      } else {
        const list: { x: number; y: number; r: number; c: RGB; a: number }[] = []
        const u = r0.width / (l.n + QUIET * 2)
        for (const f of flock) {
          const b = f.b
          const s = r ? seatOf(r, l, f.m.x, f.m.y) : null
          const up = t - f.liftAt
          const wing = f.side ? CORAL : VIOLET
          const warm = smooth(t, 0.52, 0.95)
          let colour = mix(INK_RGB, wing, warm)
          let alpha = 1
          let rad = u * 0.47
          if (up < 0 && s) {
            // Still in its seat, rounding into a dot.
            b.x = s.x
            b.y = s.y
          } else {
            const p = sheet(b, t, cx, cy, A, turn)
            const body = bodies && f.seat >= 0 ? bodies[f.side] : null
            const ci = body ? easeInOutCubic(clamp((t - LIFT.pour[0] - f.delay) / (LIFT.pour[1] - LIFT.pour[0] - 0.1), 0, 1)) : 0
            let tx = p.x
            let ty = p.y
            if (body) {
              const seat = body.seats[f.seat]
              const sx = at.x + seat.x * at.s
              const sy = at.y + seat.y * at.s
              tx = p.x + (sx - p.x) * ci
              ty = p.y + (sy - p.y) * ci
              colour = mix(colour, seat.color, ci)
              rad = rad * (1 - ci) + body.spacing * at.s * 0.32 * ci
            }
            if (f.spare) alpha = 1 - smooth(t, LIFT.pour[0] - 0.05, LIFT.pour[0] + 0.25)
            // Leaving its seat: a springy lift, stiffer as it nears where it's going.
            const kk = 30 + 520 * ci * ci + 60 * smooth(up, 0, 0.3)
            chase(b, tx, ty, kk, step)
            if (!body) rad = u * (0.47 - 0.17 * smooth(up, 0, 0.3)) * (0.75 + 0.5 * p.depth)
            alpha *= 1 - smooth(swell, 0.1, 0.55)
          }
          list.push({ x: b.x, y: b.y, r: rad, c: colour, a: alpha })
        }
        dots(list)
      }

      // The dots swell inside each buddy, middle first, until they run together into the buddy itself.
      // The real mark comes up under the canvas's buddies, the same shapes in the same place (the seam melting, the
      // shadow landing), and the canvas's go before the landing: from then on it's the real mark alone that hops.
      const handOver = 1 - smooth(t, LIFT.land - 0.05, LIFT.land)
      if (big && bodies && swell > 0 && handOver > 0) {
        for (const [i, body] of bodies.entries()) {
          ctx!.save()
          ctx!.globalAlpha = handOver
          ctx!.setTransform(dpr * at.s, 0, 0, dpr * at.s, dpr * at.x, dpr * at.y)
          ctx!.clip(body.path)
          if (swell < 1) {
            ctx!.setTransform(dpr, 0, 0, dpr, 0, 0)
            ctx!.beginPath()
            const unit = body.spacing * at.s
            for (const f of flock) {
              if (f.side !== i || f.seat < 0) continue
              const rr = unit * (0.32 + 0.85 * swell)
              ctx!.moveTo(f.b.x + rr, f.b.y)
              ctx!.arc(f.b.x, f.b.y, rr, 0, TAU)
            }
            ctx!.clip()
            ctx!.setTransform(dpr * at.s, 0, 0, dpr * at.s, dpr * at.x, dpr * at.y)
          }
          if (body.image.bitmap && vb) ctx!.drawImage(body.image.bitmap, vb.x, vb.y, vb.width, vb.height)
          else {
            ctx!.fillStyle = css(body.flight)
            ctx!.fill(body.path)
          }
          ctx!.restore()
        }
      }

      if (surface && corners) ctx!.restore()

      if (!landed && t >= LIFT.land) {
        landed = true
        onBeat('landed')
      }
      if (big) big.style.opacity = String(smooth(t, LIFT.land - 0.11, LIFT.land - 0.03))
      if (t >= LIFT.end || (swapped && !bodies && t >= LIFT.pour[1])) {
        if (big) big.style.opacity = ''
        if (!clear) {
          clear = true
          onBeat('clear')
        }
        if (!landed) {
          landed = true
          onBeat('landed')
        }
        return false
      }
      return true
    }, () => {
      // Stopped part way (Done, unmount, or a frame error): restore the mark and invoke any missing beats so Joined is never stranded hidden.
      const big = mark()
      if (big) big.style.opacity = ''
      if (!swapped) {
        swapped = true
        onBeat('swap')
      }
      if (!clear) {
        clear = true
        onBeat('clear')
      }
      if (!landed) {
        landed = true
        onBeat('landed')
      }
    })

    /** Seats for the birds, by angle round each buddy's middle, so their paths don't cross. Spares fade on the way. */
    function assign(bodies: Body[]) {
      for (const [side, body] of bodies.entries()) {
        const mine = flock.filter((f) => f.side === side)
        const mx = body.seats.reduce((s, p) => s + p.x, 0) / body.seats.length
        const my = body.seats.reduce((s, p) => s + p.y, 0) / body.seats.length
        const seats = body.seats.map((p, i) => ({ i, a: Math.atan2(p.y - my, p.x - mx) })).sort((a, b) => a.a - b.a)
        const keep = [...mine].sort((a, b) => a.m.y * 1000 + a.m.x - (b.m.y * 1000 + b.m.x))
        // Every seat gets a bird; the rest are spares. Which are kept is spread evenly through the flock.
        const step = keep.length / seats.length
        const chosen = new Set<number>()
        for (let n = 0; n < seats.length && n * step < keep.length; n++) chosen.add(Math.floor(n * step))
        const kept = keep.filter((_, i) => chosen.has(i))
        keep.forEach((f, i) => (f.spare = !chosen.has(i)))
        // Paired by angle: the bird's from the flock's middle, the seat's from the buddy's.
        const fx = kept.reduce((s, f) => s + f.b.x, 0) / Math.max(1, kept.length)
        const fy = kept.reduce((s, f) => s + f.b.y, 0) / Math.max(1, kept.length)
        kept
          .map((f) => ({ f, a: Math.atan2(f.b.y - fy, f.b.x - fx) }))
          .sort((a, b) => a.a - b.a)
          .forEach(({ f }, n) => (f.seat = seats[n % seats.length].i))
      }
    }
  }

  return {
    wheel,
    land,
    reseat: (tile: Element, from: Layout, to: Layout, options: { ink: HTMLElement | SVGElement; mark?: HTMLElement | null; done?: () => void }) => land(tile, to, { ...options, from }),
    lift,
    /** Whether anything is flying. */
    get flying() {
      return !!scene
    },
    stats,
    set pace(v: number) {
      pace = v
    },
    /** Stops wherever it is and takes the canvas away. */
    stop: drop,
    dispose: () => {
      drop()
    },
  }
}

/** `rgb(…)` as the browser gives a computed colour → `#rrggbb`. */
function rgbToHex(rgb: string) {
  const m = /rgba?\(([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/.exec(rgb)
  if (!m) return '#ffffff'
  return '#' + [m[1], m[2], m[3]].map((v) => Math.round(+v).toString(16).padStart(2, '0')).join('')
}
