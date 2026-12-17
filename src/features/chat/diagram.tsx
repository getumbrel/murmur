import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Lightbox } from '@/features/media/lightbox'
import { canShareFiles, downloadBlob, savesByShare, shareBlob } from '@/features/media/files'
import { keepRoom, roomOf } from '@/lib/room'
import { usePrefersReducedMotion } from '@/lib/use-media'
import type { Fonts, Model, Picture } from './diagram-draw'

// A Mermaid diagram in a reply, drawn as the picture it describes. It sits in
// the reply the way a photo does: framed, and a tap opens it full screen to
// zoom, save or share. While the agent is still writing it, it's drawn as far
// as it goes, line by line; whatever can't be drawn stays the code block it
// always was.

type Engine = typeof import('./diagram-draw')
let engine: Engine | undefined
let loading: Promise<Engine> | undefined
const loadEngine = () =>
  (loading ??= import('./diagram-draw').then(
    (m) => (engine = m),
    (e) => {
      loading = undefined
      throw e
    },
  ))

/** The frame's padding (markdown.css), which the picture keeps too. */
const PAD = 16
const NAME = 'Diagram.png'
const EASE = 'cubic-bezier(.16,1,.3,1)'

function fontsOf(el: HTMLElement): Fonts {
  const style = getComputedStyle(el)
  return {
    sans: style.getPropertyValue('--pele-font').trim() || style.fontFamily,
    mono: style.getPropertyValue('--pele-font-mono').trim() || 'monospace',
    size: parseFloat(style.fontSize) || 14,
  }
}

/** How long what's moved takes to glide, or bend, to where it is now. */
const MOVE = 380
/** Gentler at the start than EASE, so the move is seen. */
const glide = (t: number) => 1 - (1 - t) ** 3

/**
 * A fade in under way, carried on from as far as it's got when its part is
 * drawn again mid-fade: by the clock, not the animation's own (with the page
 * busy, a fade can be further on screen than the page has heard).
 */
type Fade = { delay: number; born: number; waited: number; redrawn?: boolean }
const fading = new WeakMap<Element, Fade>()
function fadeIn(el: Element, delay: number, waited = 0, elapsed = 0, redrawn = false) {
  const a = el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, delay, easing: EASE, fill: 'backwards' })
  a.currentTime = elapsed
  fading.set(el, { delay, waited, born: performance.now() - elapsed, redrawn })
}

/**
 * A drawing's parts, each by a name of its own: whatever it names (a box, an
 * arrow, a label, a group of them), and whatever else it draws on its own
 * (a title, an axis).
 */
function partsOf(svg: SVGSVGElement) {
  const parts = new Map<Element, string>()
  const seen = new Map<string, number>()
  for (const el of svg.querySelectorAll('[data-id], [class]')) {
    if (el.closest('[data-ghost]')) continue
    if (!el.hasAttribute('data-id') && (el.querySelector('[data-id]') || inPart(el, svg, parts))) continue
    const key = `${el.getAttribute('class')}|${el.getAttribute('data-id') ?? ''}`
    const n = seen.get(key) ?? 0
    seen.set(key, n + 1)
    parts.set(el, `${key}|${n}`)
  }
  return parts
}
const inPart = (el: Element, top: Element, parts: Map<Element, string>) => {
  for (let up = el.parentElement; up && up !== top; up = up.parentElement) if (parts.has(up)) return true
  return false
}
/** A part's own elements (not a part's inside it): what it's drawn with, and its words. */
const ownOf = (el: Element, parts: Map<Element, string>) => {
  const own = [
    el,
    ...[...el.querySelectorAll('*')].filter(
      (e) => !inPart(e, el, parts) && !parts.has(e) && !e.closest('[data-ghost]'),
    ),
  ]
  const words = (e: Element) => !!e.closest('text') && el.contains(e.closest('text'))
  return { shapes: own.filter((e) => !words(e)), words: own.filter(words) }
}

/** What an element is drawn with: where it sits, where its lines run, how big it is. */
const GEOMETRY = 'transform d points x y width height cx cy r rx ry x1 y1 x2 y2'.split(' ')
const NUM = /-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi
const shapeOf = (own: Element[]) => own.map((e) => [e.localName, ...GEOMETRY.map((a) => e.getAttribute(a) ?? '')])
/**
 * How to bend a part from what it was drawn with into what it's drawn with
 * now, a step at a time: each number goes from what it was to what it is.
 * Null when it's drawn too differently for that (a line that was straight
 * and now curves, words that now take two lines).
 */
function bend(was: string[][], own: Element[]) {
  if (own.length !== was.length) return null
  const steps: ((e: number) => void)[] = []
  for (const [i, el] of own.entries()) {
    const [kind, ...then] = was[i]
    if (el.localName !== kind) return null
    for (const [j, name] of GEOMETRY.entries()) {
      const a = then[j]
      const b = el.getAttribute(name) ?? ''
      if (a === b) continue
      const from = a.match(NUM)?.map(Number)
      const to = b.match(NUM)?.map(Number)
      // (An arc's flags aren't amounts: one that flips can't be drawn half way.)
      if (
        !from ||
        !to ||
        from.length !== to.length ||
        a.replace(NUM, '') !== b.replace(NUM, '') ||
        (name === 'd' && /a/i.test(b))
      )
        return null
      const around = b.split(NUM)
      steps.push((e) =>
        el.setAttribute(
          name,
          around.map((s, k) => (k < to.length ? s + +(from[k] + (to[k] - from[k]) * e).toFixed(2) : s)).join(''),
        ),
      )
    }
  }
  return steps
}

type Mark = {
  el: Element
  shape: string[][]
  words: string[][]
  texts: Element[]
  /** How strongly it shows, and its words do. */
  opacity: number
  said: number
  fade: Faded
  saying: Faded
  /** Where its words sit (by the side they're set from, and halfway down). */
  at: Point | null
  /** Old copies of it, or of its words, still fading out. */
  ghosts: Element[]
  unsaid: Element[]
}
type Point = { x: number; y: number }
/** Where words sit in their part: the side they're set from (their start, middle or end), halfway down. */
function anchorOf(texts: Element[]): Point | null {
  let box: { l: number; t: number; r: number; b: number } | null = null
  try {
    for (const t of texts) {
      const b = (t as SVGGraphicsElement).getBBox()
      box = box
        ? {
            l: Math.min(box.l, b.x),
            t: Math.min(box.t, b.y),
            r: Math.max(box.r, b.x + b.width),
            b: Math.max(box.b, b.y + b.height),
          }
        : { l: b.x, t: b.y, r: b.x + b.width, b: b.y + b.height }
    }
  } catch {
    return null // (Not laid out: in a part of the page that's hidden.)
  }
  if (!box) return null
  const side = texts[0].getAttribute('text-anchor') ?? getComputedStyle(texts[0]).textAnchor
  return { x: side === 'middle' ? (box.l + box.r) / 2 : side === 'end' ? box.r : box.l, y: (box.t + box.b) / 2 }
}
/** Old copies of words, moved along with where the words are now going, so they never fade out somewhere else. */
function follow(copies: Element[], from: Point | null, to: Point | null, steps: ((e: number) => void)[]) {
  if (!copies.length || !from || !to || (Math.abs(to.x - from.x) < 0.5 && Math.abs(to.y - from.y) < 0.5)) return
  for (const c of copies) {
    const el = c as SVGElement
    // (From wherever an earlier line had moved it to.)
    const [x = 0, y = 0] = (el.style.translate.match(NUM) ?? []).map(Number)
    steps.push((e) => (el.style.translate = `${x + (to.x - from.x) * e}px ${y + (to.y - from.y) * e}px`))
  }
}
type Faded = (Fade & { elapsed: number }) | null
type Marks = Map<string, Mark>
/** How far along a fade in is, by the clock: whether it's still under way, and how strongly it shows (near enough EASE). */
function faded(el: Element | undefined, now: number): [Faded, number | null] {
  const f = el && fading.get(el)
  if (!f) return [null, null]
  const elapsed = now - f.born
  return [
    elapsed < f.delay + 320 ? { ...f, elapsed } : null,
    1 - (1 - Math.min(1, Math.max(0, (elapsed - f.delay) / 320))) ** 4,
  ]
}
/** What each part of a drawing is drawn with, how strongly it shows, and how far along its fade in is. */
function marksOf(svg: SVGSVGElement): Marks {
  const marks: Marks = new Map()
  const parts = partsOf(svg)
  const now = performance.now()
  for (const [el, key] of parts) {
    const own = ownOf(el, parts)
    const texts = own.words.filter((w) => w.localName === 'text')
    const [fade, shows] = faded(el, now)
    const [saying, says] = faded(texts[0], now)
    marks.set(key, {
      el,
      shape: shapeOf(own.shapes),
      words: shapeOf(own.words),
      texts,
      opacity: shows ?? (parseFloat(getComputedStyle(el).opacity) || 0),
      said: says ?? 1,
      at: anchorOf(texts),
      fade,
      saying,
      ghosts: [],
      unsaid: [],
    })
  }
  // (And the old copies still fading out, to carry on fading out.)
  for (const ghost of svg.querySelectorAll('[data-ghost]')) {
    if (ghost.parentElement?.closest('[data-ghost]')) continue
    const [kind, key] = ghost.getAttribute('data-ghost')!.split(/:(.*)/)
    marks.get(key)?.[kind === 'w' ? 'unsaid' : 'ghosts'].push(ghost)
  }
  return marks
}

/** A copy of what was, left where it was to fade out from as strongly as it showed. */
function ghost(of: Element, name: string, opacity: number, keyframes: (o: number) => Keyframe[], duration: number) {
  const copy = of.cloneNode(true) as Element
  copy.setAttribute('data-ghost', name)
  for (const e of [copy, ...copy.querySelectorAll('[data-id]')]) e.removeAttribute('data-id')
  copy.animate(keyframes(opacity), { duration, fill: 'forwards' }).onfinish = () => copy.remove()
  return copy
}

/**
 * One line more of a diagram being written. The frame eases to its new
 * height (and its new width, when that's narrower: never so a part is cut
 * off). What was there already bends, grows and glides into what it is now,
 * all on one clock, so an arrow stays joined to what it joins; what's drawn
 * too differently for that (or a drawing laid out afresh) fades from the
 * old into the new; anything new fades in where it lands once that's
 * settled; and whatever was still fading in or out carries on.
 */
function ease(box: HTMLElement, was: DOMRect, marks: Marks, after: SVGSVGElement, art: { at: DOMRect; scale: number }) {
  // (From wherever the last line's easing had got to.)
  for (const a of box.getAnimations()) a.cancel()
  const now = box.getBoundingClientRect()
  const size = after.getBoundingClientRect()
  const wide = Math.max(was.width, now.width)
  const resized = wide !== now.width || was.height !== now.height
  if (resized) {
    // The drawing keeps its size while the frame eases around it (rather than shrink and swell with it).
    Object.assign(after.style, { width: `${size.width}px`, height: `${size.height}px`, maxWidth: 'none' })
    const easing = box.animate(
      [
        { width: `${wide}px`, height: `${was.height}px` },
        { width: `${now.width}px`, height: `${now.height}px` },
      ],
      { duration: 320, easing: EASE },
    )
    easing.onfinish = easing.oncancel = () => Object.assign(after.style, { width: '', height: '', maxWidth: '' })
  }
  const parts = partsOf(after)
  /** What's new, and how long it's waited already (since the line that brought it). */
  const fresh: [Element, number][] = []
  const kept: [Element, string, Mark, ReturnType<typeof ownOf>, ReturnType<typeof bend>][] = []
  for (const [el, key] of parts) {
    const then = marks.get(key)
    // (One not yet seen, or only just (a frame, faintly), is new still: it waits again for what's moving now.)
    if (!then || (then.fade && !then.fade.redrawn && then.fade.elapsed < then.fade.delay + 20))
      fresh.push([el, then?.fade ? then.fade.waited + then.fade.elapsed : 0])
    else {
      const own = ownOf(el, parts)
      kept.push([el, key, then, own, bend(then.shape, own.shapes)])
    }
  }
  // Laid out afresh (a timeline turned to run down): all of it fades from the old to the new, rather than some of it
  // bending across the rest.
  const afresh = kept.filter((k) => !k[4]).length * 3 >= kept.length && kept.length > 1
  const steps: ((e: number) => void)[] = []
  const redrawn: Element[] = []
  for (const [el, key, then, own, bends] of kept) {
    el.before(...then.ghosts)
    // (Words on their own, like a title, still glide: there are no lines of theirs to cross the rest.)
    if (bends && (!afresh || !own.shapes.length)) {
      steps.push(...bends)
      const words = bend(then.words, own.words)
      const texts = own.words.filter((t) => t.localName === 'text')
      if (words) {
        steps.push(...words)
        el.append(...then.unsaid)
        follow(then.unsaid, then.at, anchorOf(texts), steps)
        if (then.saying)
          for (const t of own.words)
            if (t.localName === 'text') fadeIn(t, then.saying.delay, 0, then.saying.elapsed, true)
      } else {
        // Its words set out another way (on two lines now): they go, and come back as they are now.
        if (then.said > 0.05) {
          const copies = then.texts.map((t) =>
            ghost(t, `w:${key}`, then.said, (o) => [{ opacity: o }, { opacity: 0 }], 140),
          )
          el.append(...copies)
          follow(copies, then.at, anchorOf(texts), steps)
        }
        for (const t of texts) fadeIn(t, 140, 0, 0, true)
      }
    } else if (then.fade?.redrawn) {
      // Drawn afresh again before it had come through: it carries on coming through (its old copy is fading still).
      fadeIn(el, then.fade.delay, 0, then.fade.elapsed, true)
      continue
    } else {
      // Drawn too differently to bend: the old fades out where it was as the new fades in. (It stays till the new is
      // coming through, so there's never a moment with neither.)
      if (then.opacity > 0.05)
        el.before(
          ghost(
            then.el,
            `p:${key}`,
            then.opacity,
            (o) => [{ opacity: o }, { opacity: o, offset: 0.3 }, { opacity: 0 }],
            300,
          ),
        )
      redrawn.push(el)
      continue
    }
    if (then.fade) fadeIn(el, then.fade.delay, then.fade.waited, then.fade.elapsed, then.fade.redrawn)
  }
  // The drawing as a whole: from where it sat, and how big it was drawn, to where and how big it is now.
  const scale = scaleOf(after, size)
  const dx = art.at.left - size.left
  const dy = art.at.top - size.top
  const grow = art.scale / scale - 1
  const moving = steps.length > 0 || Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5 || Math.abs(grow) > 0.01
  if (moving) {
    after.style.transformOrigin = 'top left'
    const start = performance.now()
    const step = (t: number) => {
      const e = glide(Math.min(1, Math.max(0, (t - start) / MOVE)))
      for (const s of steps) s(e)
      after.style.translate = e < 1 ? `${dx * (1 - e)}px ${dy * (1 - e)}px` : ''
      after.style.scale = e < 1 ? `${1 + grow * (1 - e)}` : ''
      // (Frame by frame, on one clock, rather than as animations: browsers can't all animate the shape of a line.)
      if (e < 1 && after.isConnected) requestAnimationFrame(step)
    }
    step(start)
  }
  for (const el of redrawn) fadeIn(el, moving ? 140 : 0, 0, 0, true)
  // What's new shows once what makes room for it is all but there, the frame too (an arrow to a box still on its way
  // would look loose, one at the frame's edge cut off); but it's never kept waiting long while lines keep coming.
  for (const [el, waited] of fresh) fadeIn(el, moving || resized ? Math.min(280, Math.max(0, 700 - waited)) : 0, waited)
}

/** A drawing's scale on screen: its pixels per unit of its own. */
const scaleOf = (svg: SVGSVGElement, at: DOMRect) => at.width / (svg.viewBox.baseVal?.width || at.width) || 1

/** Narrower than this (a phone), a diagram being written runs down from the start, the way it most likely ends. */
const NARROW = 640

/** What's written so far, up to the last line that's ended (one that hasn't may be half a word). */
const linesSoFar = (code: string) => code.slice(0, code.lastIndexOf('\n') + 1).trimEnd()

/** A ```mermaid fence. `fallback` is the code block, for while it can't be drawn. */
export function Diagram({ code, incomplete, fallback }: { code: string; incomplete: boolean; fallback: ReactNode }) {
  const reduced = usePrefersReducedMotion()
  // Its own names for what the drawing refers to inside itself.
  const ids = `d${useId().replace(/\W/g, '')}`
  const wrap = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLButtonElement>(null)
  const art = useRef<HTMLSpanElement>(null)
  const svg = useRef<SVGSVGElement | null>(null)
  // What's drawn, and what couldn't be: by the text, so a diagram written again is tried again.
  const [drawn, setDrawn] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  /** Drawn as far as it's been written, while it still is. */
  const [sketched, setSketched] = useState(false)
  // How big it came out when last shown here: the empty frame is that big already.
  const what = `diagram|${Math.round(Math.min(window.innerWidth, 736) / 16)}|${code}`
  const [room] = useState(() => (incomplete ? undefined : roomOf(what)))
  const state = failed === code ? 'failed' : drawn !== null ? 'drawn' : sketched ? 'writing' : 'drawing'
  /** Seen being written: the frame grows with it. One that was only waited for is simply the size it is. */
  const grows = useRef(false)
  const from = useRef<DOMRect | null>(null)
  /** The frame's size while it was written, which it eases from to fit the finished drawing. */
  const was = useRef<DOMRect | null>(null)
  /** The text it was last laid out from, read once; the markup on screen; the width it was drawn for; whether it runs down. */
  const read = useRef<{ code: string; model: Model } | null>(null)
  const shown = useRef('')
  const width = useRef(0)
  const down = useRef(false)
  /** Something of it has been on screen (drawn as far as it was written, or drawn whole). */
  const started = useRef(false)
  /** The lines last drawn from while it's written (the rest of a line changes nothing until it ends). */
  const tried = useRef('')

  /**
   * Draws `source` for the room the reply has now: true once it's on screen,
   * false when Pele can't, null when there's no room to draw in yet (in a
   * part of the page that's hidden). While it's written, it keeps to one
   * direction rather than turn back and forth, and each change eases in.
   */
  const paint = useCallback(
    (source: string, writing = false, eases = writing): boolean | null => {
      const room = wrap.current
      const into = art.current
      const box = frame.current
      if (!engine || !room || !into || !box) return false
      if (!room.clientWidth) return svg.current?.parentNode === into ? true : null
      try {
        const e = engine
        const model = (text: string) =>
          (read.current?.code === text ? read.current : (read.current = { code: text, model: e.read(text) })).model
        const fit = Math.max(120, room.clientWidth - PAD * 2)
        const fonts = fontsOf(box)
        const turned = writing && (down.current || room.clientWidth < NARROW)
        const drawing = e.draw(model(turned ? e.runningDown(source) : source), fit, fonts, ids, turned)
        width.current = room.clientWidth
        down.current = drawing.down
        // Laid out the same for this width (a pie, or a flow with room to spare): nothing to do.
        if (drawing.svg === shown.current && svg.current?.parentNode === into) return true
        const clean = engine.clean(drawing.svg)
        if (!clean) return false
        const before = eases && !reduced && svg.current?.parentNode === into ? svg.current : null
        const was = before && box.getBoundingClientRect()
        const marks = before && marksOf(before)
        const beforeAt = before?.getBoundingClientRect()
        const drew =
          beforeAt && before
            ? { at: beforeAt, scale: beforeAt.width / (before.viewBox.baseVal?.width || beforeAt.width) || 1 }
            : null
        into.replaceChildren(clean)
        svg.current = clean
        shown.current = drawing.svg
        if (was && marks && drew) ease(box, was, marks, clean, drew)
        return true
      } catch {
        return false
      }
    },
    [ids, reduced],
  )

  /** Over to the drawing, or back to the code block if it can't be drawn. */
  const settle = useCallback(
    (ok: boolean | null) => {
      if (ok === null) return // No room yet: drawn once there is (below).
      if (!ok) {
        // Nothing of it is kept, so a diagram that can be drawn after all starts again from the empty frame.
        setDrawn(null)
        setSketched(false)
        started.current = false
        svg.current = null
        shown.current = ''
        down.current = false
        tried.current = ''
        return setFailed(code)
      }
      // The first drawing grows out of the empty frame; one drawn again over it just changes.
      if (!started.current) from.current = frame.current?.getBoundingClientRect() ?? null
      else was.current = frame.current?.getBoundingClientRect() ?? null
      started.current = true
      setDrawn(code)
    },
    [code],
  )

  useLayoutEffect(() => {
    if (incomplete) {
      grows.current = true
      // While it's written, what draws it loads; once it has, it's drawn as far as it goes, a line at a time.
      if (!engine?.ready(code)) {
        void loadEngine()
          .then((e) => e.prepare(code))
          .catch(() => {})
        return
      }
      const sofar = linesSoFar(code)
      if (!sofar.includes('\n') || sofar === tried.current) return
      // (A line that doesn't read yet, like one that opens a group, leaves what's drawn as it is.)
      const sketch = paint(sofar, true)
      // (With no room to draw in yet, the next bit of the line tries again.)
      if (sketch !== null) tried.current = sofar
      if (sketch && !started.current) {
        from.current = frame.current?.getBoundingClientRect() ?? null
        started.current = true
        setSketched(true)
      }
      return
    }
    // Ready already (a chat opened again): drawn before it's ever on screen.
    if (engine?.ready(code) && (!document.fonts || document.fonts.status === 'loaded'))
      return settle(paint(code, false, started.current))
    let live = true
    loadEngine()
      .then(async (e) => {
        const known = await e.prepare(code)
        // The labels are measured in the reply's own font, so that has to be here first.
        await e.fontsSettled()
        if (!live) return
        settle(known && paint(code, false, started.current))
      })
      .catch(() => live && settle(false))
    return () => {
      live = false
    }
  }, [code, incomplete, paint, settle])

  // From the empty frame to the drawing: the frame grows to fit, and the drawing rises into it.
  // (And from the frame it was written in, to fit it finished.)
  useLayoutEffect(() => {
    const box = frame.current
    const then = from.current ?? was.current
    const empty = !!from.current
    from.current = was.current = null
    if ((state !== 'drawn' && state !== 'writing') || !box || !then || reduced) return
    // (Measured as it is now it's finished, not as the last line's easing still holds it.)
    for (const a of box.getAnimations()) a.cancel()
    const now = box.getBoundingClientRect()
    if (!empty && then.width === now.width && then.height === now.height) return
    if (grows.current)
      box.animate(
        [
          { width: `${then.width}px`, height: `${then.height}px` },
          { width: `${now.width}px`, height: `${now.height}px` },
        ],
        { duration: 420, easing: EASE },
      )
    if (!empty) return
    art.current?.animate(
      [
        { opacity: 0, transform: 'translateY(6px) scale(0.985)' },
        { opacity: 1, transform: 'none' },
      ],
      {
        duration: 460,
        delay: 90,
        easing: EASE,
        fill: 'backwards',
      },
    )
  }, [state, reduced])

  useLayoutEffect(() => {
    if (state === 'drawn' && !incomplete && frame.current) keepRoom(what, frame.current.offsetWidth, frame.current.offsetHeight)
  }, [state, incomplete, what])

  // A phone turned, a window resized: laid out again for the new room (a flow may turn to run down, or back across).
  // And one that had no room to be drawn in (a hidden part of the page) is drawn once it has.
  useEffect(() => {
    const room = wrap.current
    if (state === 'failed' || incomplete || !room) return
    let frameId = 0
    let live = true
    const ro = new ResizeObserver(() => {
      if (!room.clientWidth || room.clientWidth === width.current) return
      cancelAnimationFrame(frameId)
      frameId = requestAnimationFrame(() => {
        if (state === 'drawn') return void (paint(code) === false && settle(false))
        // (Measured in the reply's own font, as above: once it's here.)
        if (engine?.ready(code)) void engine.fontsSettled().then(() => live && settle(paint(code)))
      })
    })
    ro.observe(room)
    return () => {
      live = false
      ro.disconnect()
      cancelAnimationFrame(frameId)
    }
  }, [state, incomplete, paint, settle, code])

  // ── Full screen ──
  // The picture is made on the tap, as it looks then (theme, agent), never ahead of it.
  const [open, setOpen] = useState<(Picture & { url: string; radius: number }) | null>(null)
  const opening = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => void (mounted.current = false)
  }, [])
  const show = () => {
    const box = frame.current
    if (state !== 'drawn' || open || opening.current || !engine || !svg.current || !box) return
    opening.current = true
    engine
      .picture(svg.current, box, PAD)
      .then((p) => {
        if (!mounted.current) return
        setOpen({
          ...p,
          url: URL.createObjectURL(p.blob),
          radius: parseFloat(getComputedStyle(box).borderTopLeftRadius) || 12,
        })
      })
      .catch(() => {})
      .finally(() => (opening.current = false))
  }
  // (Let go of the picture once it's put away.)
  useEffect(() => () => void (open && URL.revokeObjectURL(open.url)), [open])

  if (state === 'failed') return fallback

  return (
    <div ref={wrap} className="md-diagram" data-state={state}>
      <button
        ref={frame}
        type="button"
        className="md-diagram-frame"
        aria-label={state === 'drawn' ? 'Open diagram' : 'Drawing a diagram'}
        aria-busy={state !== 'drawn'}
        style={room && state === 'drawing' ? { width: room.w, height: room.h } : undefined}
        disabled={state !== 'drawn'}
        onClick={show}
      >
        <span ref={art} className="md-diagram-art" />
        {state !== 'drawn' && (
          <span className="md-diagram-wait" aria-hidden>
            <span className="text-shimmer">Drawing a diagram</span>
          </span>
        )}
      </button>
      {open && frame.current && (
        <Lightbox
          src={open.url}
          alt="Diagram"
          origin={frame.current}
          radius={open.radius}
          fixedSize={open.size}
          onClose={() => setOpen(null)}
          onShare={canShareFiles() ? () => void shareBlob(open.blob, NAME) : undefined}
          onDownload={savesByShare() ? undefined : () => downloadBlob(open.blob, NAME)}
        />
      )}
    </div>
  )
}
