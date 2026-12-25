import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { flushSync } from 'react-dom'
import * as Dialog from '@radix-ui/react-dialog'
import { AnimatePresence, animate, cancelFrame, frame as nextFrame, motion, useMotionValue, useTransform, type MotionValue } from 'motion/react'
import { ArrowUpRight, ChevronLeft, ChevronRight, Download, Share, X } from 'lucide-react'
import { usePrefersReducedMotion } from '@/lib/use-media'
import { PageBehind } from '@/ui/sheet'
import { carried, edges, fitPicture } from '@/lib/shape'
import { taken } from '@/lib/taken'
import { cn } from '@/lib/cn'
import { BAR_ROUND, GlassGroup, glassControl } from '@/ui/glass'
import { Rail } from '@/ui/rail'
import { WindowControlsGap } from '@/ui/titlebar'

// A photo, full screen, the way Photos does it: it grows out of the thumbnail
// you tapped, pinches and double-taps to zoom, pans when zoomed, flicks down to
// shrink back into place, and swipes on to the next one in an album. (A video
// in the album takes its turn the same way, and plays there.)
//
// Everything visual is driven by motion values (no React renders while you
// drag): `p` runs 0 (sitting on the thumbnail) → 1 (fitted on screen), and the
// gesture values layer on top of that.

export type AlbumPhoto = {
  src: string
  name?: string
  size?: Size
  /** A video: it plays where a photo would stand, with its own controls, and doesn't zoom. */
  video?: boolean
  /** When it was made, under its name ("Today, 16:05"), in place of where it is in the album. */
  when?: string
  /** What asked for it, at the foot: a tap goes to where that was said. `quoted` when they're the person's own words. */
  from?: { words: string; quoted?: boolean; onOpen: () => void }
  /** Its own Share and Save, where the photos aren't all from one place. */
  onShare?: () => void
  onDownload?: () => void
}

export type LightboxProps = {
  src: string
  alt?: string
  name?: string
  /** It's a video: opened from its own first frame, it starts playing. */
  video?: boolean
  /** The thumbnail it grows from and returns to. */
  origin: HTMLElement
  /** The thumbnail's corner radius, so the morph starts from its exact shape. */
  radius?: number
  /**
   * How big the picture is, whatever its pixels say: one drawn several times
   * over to stay sharp when zoomed opens at this size. (Unlike an album
   * photo's `size`, a guess until it loads, this one stands.)
   */
  fixedSize?: Size
  /** Photos to swipe through, this one among them, starting at `start`. */
  album?: AlbumPhoto[]
  start?: number
  /** How many there are, when the album holds only some. */
  total?: number
  /** Where a photo in the album sits on the page, to close back into it. */
  thumbnail?: (index: number) => HTMLElement | undefined
  onClose: () => void
  onDownload?: () => void
  onShare?: () => void
  /** Where the photo in view lives, when it can be opened there (umbrelOS's Photos, say): a link and what to call it. */
  openIn?: (index: number) => { label: string; href: string; target?: string; rel?: string } | undefined
}

type Size = { w: number; h: number }
type Rect = { x: number; y: number; w: number; h: number }

const open = { type: 'spring', duration: 0.44, bounce: 0.12 } as const
const settle = { type: 'spring', duration: 0.38, bounce: 0 } as const
const MAX_ZOOM = 5
/** Between one photo and the next as they slide. */
const PAGE_GAP = 24
/** The foot of a video, where its own controls are: a touch that starts there is theirs. */
const VIDEO_CONTROLS = 72
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

function rectOf(el: HTMLElement): Rect {
  const r = el.getBoundingClientRect()
  return { x: r.left, y: r.top, w: r.width, h: r.height }
}

function viewport() {
  return { w: window.innerWidth, h: window.innerHeight }
}

/** The screen a photo is fitted to, and the sides that aren't the page's. */
type View = Size & { side: { left: number; right: number; top: number } }

/**
 * The screen as the lightbox is laid out on it, not `innerWidth`: on an iPhone
 * that's opened or closed, the page can be told of the new shape before
 * `innerWidth` has caught up, and not told again after.
 */
function viewOf(el: HTMLElement | null): View {
  return { w: el?.clientWidth || window.innerWidth, h: el?.clientHeight || window.innerHeight, side: edges() }
}

const sameView = (a: View, b: View) =>
  a.w === b.w && a.h === b.h && a.side.left === b.side.left && a.side.right === b.side.right && a.side.top === b.side.top

/**
 * The image fitted to the screen (never blown up past 2× its real size): beside the camera on an iPhone that folds,
 * or below it where that's bigger (`fitPicture`), the dark behind running edge to edge either way.
 */
function fit(natural: Size, vp: View) {
  // Phones go edge to edge; big screens leave room for the controls.
  const mx = vp.w >= 640 ? 72 : 0
  const my = vp.w >= 640 ? 76 : 0
  return fitPicture(natural, vp, vp.side, { x: mx, top: my, bottom: my }, 2)
}

/** What a zoomed photo pans within: the room its resting place is centred in (the column beside the camera, or the whole screen). */
function roomOf(frame: Rect, vp: View) {
  const middle = frame.x + frame.w / 2
  const half = Math.min(middle, vp.w - middle)
  return { x: middle - half, w: half * 2, h: vp.h }
}

/** How big the picture is, as far as its thumbnail knows. */
function sizeAt(origin: HTMLElement): Size {
  if (origin instanceof HTMLVideoElement && origin.videoWidth) return { w: origin.videoWidth, h: origin.videoHeight }
  const img = origin instanceof HTMLImageElement ? origin : origin.querySelector('img')
  return { w: img?.naturalWidth || 1200, h: img?.naturalHeight || 900 }
}

export function Lightbox(props: LightboxProps) {
  // Share the sheet's focus and Escape stack, whichever one opens first.
  return (
    <Dialog.Root open>
      <Dialog.Portal>
        <Viewer {...props} />
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function Viewer({ src, alt = '', name, video, origin, radius = 12, fixedSize, album, start = 0, total, thumbnail, onClose, onDownload, onShare, openIn }: LightboxProps) {
  const reduced = usePrefersReducedMotion()
  const photos = album ?? [{ src, name, video }]
  const [at, setAt] = useState(start)
  const here = photos[at]
  const opens = openIn?.(at)
  const there = opens && { label: opens.label, link: { href: opens.href, target: opens.target, rel: opens.rel } }
  const [sizes, setSizes] = useState<Record<string, Size>>({ [src]: fixedSize ?? sizeAt(origin) })
  const sizeOf = (p: AlbumPhoto) => sizes[p.src] ?? p.size ?? { w: 1200, h: 900 }
  const [view, setView] = useState(() => viewOf(null))
  const frame = fit(sizeOf(here), view)
  // Where it was drawn when the window last changed, to be carried on from (`moving` below: how much of the way it
  // still has to go, 1 to 0).
  const was = useRef<Rect>(frame)
  const rest = useRef(frame)
  rest.current = frame
  const viewNow = useRef(view)
  viewNow.current = view
  // What it closes back into: the thumbnail of the photo you're on, if it has one showing.
  const home = at === start ? origin : thumbnail?.(at)
  const from = useRef<Rect>(rectOf(origin))
  const closing = useRef(false)
  const [chrome, setChrome] = useState(true)
  const closeButton = useRef<HTMLButtonElement>(null)

  const p = useMotionValue(reduced ? 1 : 0)
  const fade = useMotionValue(reduced ? 0 : 1)
  const share = here.onShare ?? onShare
  const save = here.onDownload ?? onDownload
  const dragX = useMotionValue(0)
  const dragY = useMotionValue(0)
  const zoom = useMotionValue(1)
  const panX = useMotionValue(0)
  const panY = useMotionValue(0)
  const moving = useMotionValue(0)

  const opener = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    opener.current = document.activeElement as HTMLElement | null
  }, [])

  // The thumbnail steps aside while its big self is out.
  useLayoutEffect(() => {
    if (!home) return
    // (A video on the page stops for the one out here.)
    if (home instanceof HTMLVideoElement) home.pause()
    home.style.visibility = 'hidden'
    return () => {
      home.style.visibility = ''
    }
  }, [home])

  useEffect(() => {
    if (reduced) animate(fade, 1, { duration: 0.15 })
    else animate(p, 1, open)
  }, [p, fade, reduced])

  // ── Geometry: thumbnail ⇄ screen, plus gestures ──
  const geometry = (pv: number, dx: number, dy: number, z: number, px: number, py: number, left: number) => {
    const t = from.current
    const f = frame
    const s0 = Math.max(t.w / f.w, t.h / f.h)
    const dismiss = z <= 1.001 ? 1 - clamp(Math.abs(dy) / viewport().h, 0, 1) * 0.4 : 1
    // On its way from where it rested before the window changed.
    const c = carried(was.current, f, left)
    const scale = lerp(s0, 1, pv) * dismiss * z * c.scale
    const x = lerp(t.x + t.w / 2 - (f.x + f.w / 2), 0, pv) + dx + px + c.x
    const y = lerp(t.y + t.h / 2 - (f.y + f.h / 2), 0, pv) + dy + py + c.y
    // Crop to the thumbnail's shape at the start (it may be a square crop).
    const ix = lerp(Math.max(0, (f.w - t.w / s0) / 2), 0, pv)
    const iy = lerp(Math.max(0, (f.h - t.h / s0) / 2), 0, pv)
    const r = lerp(radius / s0, 0, pv)
    return { scale, x, y, clip: `inset(${iy}px ${ix}px ${iy}px ${ix}px round ${r}px)` }
  }
  const inputs: MotionValue<number>[] = [p, dragX, dragY, zoom, panX, panY, moving]
  const backdrop = useTransform([p, dragY, fade], ([pv, dy, fv]: number[]) => {
    return pv * fv * (1 - clamp(Math.abs(dy) / (viewport().h * 0.35), 0, 1) * 0.9)
  })
  const chromeOpacity = useTransform(
    [p, dragY, fade],
    ([pv, dy, fv]: number[]) => clamp((pv - 0.6) / 0.4, 0, 1) * fv * (1 - clamp(Math.abs(dy) / 80, 0, 1)),
  )
  const imageOpacity = reduced ? fade : undefined

  // ── Closing ──
  const close = useCallback(
    (velocityY = 0) => {
      if (closing.current) return
      closing.current = true
      setChrome(false)
      const done = () => onClose()
      if (reduced) {
        animate(fade, 0, { duration: 0.12 }).then(done)
        return
      }
      const r = home?.isConnected ? rectOf(home) : null
      const vp = viewport()
      const visible = r && r.w > 0 && r.y + r.h > 0 && r.y < vp.h
      if (!visible) {
        // The thumbnail scrolled away: fade out where we are.
        animate(fade, 0, { duration: 0.2 }).then(done)
        return
      }
      from.current = r
      const springBack = { ...settle, velocity: 0 }
      animate(zoom, 1, settle)
      animate(panX, 0, settle)
      animate(panY, 0, settle)
      animate(dragX, 0, settle)
      animate(dragY, 0, { ...settle, velocity: velocityY })
      animate(p, 0, springBack).then(done)
    },
    [dragX, dragY, fade, home, onClose, p, panX, panY, reduced, zoom],
  )

  // ── Paging through an album ──
  const turning = useRef(false)
  const turn = useCallback(
    (by: 1 | -1, velocity = 0) => {
      const next = at + by
      if (turning.current || closing.current || !photos[next] || zoom.get() > 1.01) {
        animate(dragX, 0, settle)
        return
      }
      turning.current = true
      animate(dragX, -by * (viewport().w + PAGE_GAP), { ...settle, velocity }).then(() => {
        // (Still on its way to a new fit, it arrives: the next photo has its own.)
        moving.jump(0)
        flushSync(() => setAt(next))
        dragX.set(0)
        turning.current = false
      })
    },
    [at, dragX, moving, photos, zoom],
  )

  // ── Gestures ──
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const gesture = useRef<{
    mode: 'none' | 'pending' | 'dismiss' | 'pan' | 'pinch' | 'page'
    start: { x: number; y: number; t: number }
    pan0: { x: number; y: number }
    zoom0: number
    dist0: number
    mid0: { x: number; y: number }
    track: { x: number; y: number; t: number }[]
    moved: boolean
    /** It began on a video, whose taps are its own. */
    video: boolean
  }>({
    mode: 'none',
    start: { x: 0, y: 0, t: 0 },
    pan0: { x: 0, y: 0 },
    zoom0: 1,
    dist0: 1,
    mid0: { x: 0, y: 0 },
    track: [],
    moved: false,
    video: false,
  })
  const lastTap = useRef<{ x: number; y: number; t: number } | null>(null)
  const tapTimer = useRef<number | undefined>(undefined)

  /** How far the zoomed image may pan before it shows an edge. */
  const bounds = (z: number) => {
    const vp = roomOf(frame, view)
    return { x: Math.max(0, (frame.w * z - vp.w) / 2), y: Math.max(0, (frame.h * z - vp.h) / 2) }
  }
  const rubber = (v: number, limit: number) => {
    if (Math.abs(v) <= limit) return v
    const over = Math.abs(v) - limit
    return Math.sign(v) * (limit + over * 0.35)
  }
  /** Screen point relative to the centre of the room the image is centred in. */
  const centred = (pt: { x: number; y: number }) => {
    const vp = roomOf(frame, view)
    return { x: pt.x - (vp.x + vp.w / 2), y: pt.y - vp.h / 2 }
  }

  const zoomTo = (z: number, at?: { x: number; y: number }) => {
    const target = here.video ? 1 : clamp(z, 1, MAX_ZOOM)
    let px = 0
    let py = 0
    if (target > 1 && at) {
      // Keep the tapped point under the finger.
      const q = centred(at)
      const local = { x: (q.x - panX.get()) / zoom.get(), y: (q.y - panY.get()) / zoom.get() }
      const b = bounds(target)
      px = clamp(q.x - target * local.x, -b.x, b.x)
      py = clamp(q.y - target * local.y, -b.y, b.y)
    }
    animate(zoom, target, settle)
    animate(panX, px, settle)
    animate(panY, py, settle)
  }

  const settlePan = () => {
    const z = zoom.get()
    if (z < 1) return zoomTo(1)
    if (z > MAX_ZOOM) return zoomTo(MAX_ZOOM)
    const b = bounds(z)
    animate(panX, clamp(panX.get(), -b.x, b.x), settle)
    animate(panY, clamp(panY.get(), -b.y, b.y), settle)
  }

  const onPointerDown = (e: ReactPointerEvent) => {
    if (closing.current || (e.target as HTMLElement).closest('[data-chrome]')) return
    // A video keeps its own taps and the strip of controls along its foot; a drag across the rest of it still
    // turns the page or flicks it away. (Not captured, so its taps reach it.)
    const video = (e.target as HTMLElement).closest('video')
    if (video && e.clientY > video.getBoundingClientRect().bottom - VIDEO_CONTROLS) return
    if (!video) e.currentTarget.setPointerCapture(e.pointerId)
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const g = gesture.current
    g.video = !!video
    const pts = [...pointers.current.values()]
    if (here.video && pts.length > 1) {
      // (Nothing to pinch.)
      g.mode = 'none'
      g.moved = true
    } else if (pts.length === 1) {
      g.mode = 'pending'
      g.start = { x: e.clientX, y: e.clientY, t: performance.now() }
      g.pan0 = { x: panX.get(), y: panY.get() }
      g.track = [{ x: e.clientX, y: e.clientY, t: performance.now() }]
      g.moved = false
    } else if (pts.length === 2) {
      const [a, b] = pts
      g.mode = 'pinch'
      g.moved = true
      g.zoom0 = zoom.get()
      g.dist0 = Math.hypot(a.x - b.x, a.y - b.y) || 1
      g.mid0 = centred({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
      g.pan0 = { x: panX.get(), y: panY.get() }
      // A pinch that starts mid-dismiss takes over from it.
      animate(dragX, 0, settle)
      animate(dragY, 0, settle)
    }
  }

  const onPointerMove = (e: ReactPointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const g = gesture.current
    const pts = [...pointers.current.values()]

    if (g.mode === 'pinch' && pts.length >= 2) {
      const [a, b] = pts
      const dist = Math.hypot(a.x - b.x, a.y - b.y)
      const raw = g.zoom0 * (dist / g.dist0)
      // Resist past the limits, like a rubber band.
      const z = raw < 1 ? 1 - (1 - raw) * 0.4 : raw > MAX_ZOOM ? MAX_ZOOM + (raw - MAX_ZOOM) * 0.25 : raw
      const mid = centred({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
      const local = { x: (g.mid0.x - g.pan0.x) / g.zoom0, y: (g.mid0.y - g.pan0.y) / g.zoom0 }
      zoom.set(z)
      panX.set(mid.x - z * local.x)
      panY.set(mid.y - z * local.y)
      return
    }
    if (pts.length !== 1) return

    const dx = e.clientX - g.start.x
    const dy = e.clientY - g.start.y
    g.track.push({ x: e.clientX, y: e.clientY, t: performance.now() })
    if (g.track.length > 6) g.track.shift()

    if (g.mode === 'pending') {
      if (Math.hypot(dx, dy) < 6) return
      g.moved = true
      if (zoom.get() > 1.01) g.mode = 'pan'
      else if (photos.length > 1 && Math.abs(dx) > Math.abs(dy)) g.mode = 'page'
      else g.mode = 'dismiss'
    }
    if (g.mode === 'pan') {
      const b = bounds(zoom.get())
      panX.set(rubber(g.pan0.x + dx, b.x))
      panY.set(rubber(g.pan0.y + dy, b.y))
    } else if (g.mode === 'page') {
      // The first and last photos give a little, and no further.
      dragX.set(photos[at - Math.sign(dx)] ? dx : dx * 0.3)
    } else if (g.mode === 'dismiss') {
      dragX.set(dx)
      dragY.set(dy)
    }
  }

  const onPointerUp = (e: ReactPointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return
    pointers.current.delete(e.pointerId)
    const g = gesture.current
    const left = pointers.current.size

    if (g.mode === 'pinch') {
      if (left === 1) {
        // One finger stays down: carry on as a pan from here.
        const [pt] = [...pointers.current.values()]
        g.mode = zoom.get() > 1.01 ? 'pan' : 'none'
        g.start = { x: pt.x, y: pt.y, t: performance.now() }
        g.pan0 = { x: panX.get(), y: panY.get() }
      } else if (left === 0) {
        g.mode = 'none'
        settlePan()
      }
      return
    }
    if (left > 0) return
    if (taken(e)) {
      g.mode = 'none'
      if (!g.moved) return
      animate(dragX, 0, settle)
      animate(dragY, 0, settle)
      return settlePan()
    }

    if (g.mode === 'page') {
      g.mode = 'none'
      const first = g.track[0]
      const last = g.track.at(-1)!
      const vx = first && last.t > first.t ? ((last.x - first.x) / (last.t - first.t)) * 1000 : 0
      const dx = dragX.get()
      const by = dx < 0 ? 1 : -1
      if (Math.abs(dx) > viewport().w * 0.22 || (Math.abs(vx) > 500 && Math.sign(vx) === Math.sign(dx))) turn(by, vx)
      else animate(dragX, 0, settle)
      return
    }
    if (g.mode === 'dismiss') {
      g.mode = 'none'
      const first = g.track[0]
      const last = g.track.at(-1)!
      const vy = first && last.t > first.t ? ((last.y - first.y) / (last.t - first.t)) * 1000 : 0
      const dy = dragY.get()
      if (Math.abs(dy) > 110 || (Math.abs(vy) > 650 && Math.sign(vy) === Math.sign(dy))) close(vy)
      else {
        animate(dragX, 0, settle)
        animate(dragY, 0, { ...settle, velocity: vy })
      }
      return
    }
    if (g.mode === 'pan') {
      g.mode = 'none'
      settlePan()
      return
    }

    // A tap: two in a row zoom; one alone toggles the controls (or, with a
    // mouse, a click beside the photo closes it).
    g.mode = 'none'
    if (g.moved || g.video || performance.now() - g.start.t > 400) return
    const now = performance.now()
    const tap = { x: e.clientX, y: e.clientY, t: now }
    const prev = lastTap.current
    if (prev && now - prev.t < 300 && Math.hypot(prev.x - tap.x, prev.y - tap.y) < 30) {
      window.clearTimeout(tapTimer.current)
      lastTap.current = null
      zoomTo(zoom.get() > 1.01 ? 1 : 2.5, tap)
      return
    }
    lastTap.current = tap
    // (Pointer capture makes the surface the target; ask what's really under the pointer.)
    const onPhoto = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-photo]')
    const mouse = e.pointerType === 'mouse'
    window.clearTimeout(tapTimer.current)
    tapTimer.current = window.setTimeout(
      () => {
        if (mouse && !onPhoto) close()
        else setChrome((c) => !c)
      },
      mouse && !onPhoto ? 0 : 260,
    )
  }

  // Trackpad pinch (ctrl+wheel) and scroll-to-pan when zoomed.
  const surface = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = surface.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      if (closing.current || here.video) return
      if (e.ctrlKey) {
        const z = clamp(zoom.get() * Math.exp(-e.deltaY / 100), 1, MAX_ZOOM)
        const q = centred({ x: e.clientX, y: e.clientY })
        const local = { x: (q.x - panX.get()) / zoom.get(), y: (q.y - panY.get()) / zoom.get() }
        const b = bounds(z)
        zoom.set(z)
        panX.set(clamp(q.x - z * local.x, -b.x, b.x))
        panY.set(clamp(q.y - z * local.y, -b.y, b.y))
      } else if (zoom.get() > 1.01) {
        const b = bounds(zoom.get())
        panX.set(clamp(panX.get() - e.deltaX, -b.x, b.x))
        panY.set(clamp(panY.get() - e.deltaY, -b.y, b.y))
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [frame])

  // The window changed under it (an iPhone opened, closed or turned, a window resized, the strip gone to the other
  // side): it's fitted again from the lightbox's own box and carried to its new place. Zoomed or held, it's let go
  // and settles at its new fit, since what the fingers had was worked out for the old one.
  useLayoutEffect(() => {
    const el = surface.current
    if (!el) return
    // (Before the first paint, so it opens where it rests.)
    setView((v) => {
      const now = viewOf(el)
      return sameView(v, now) ? v : now
    })
    const refit = () => {
      const now = viewOf(el)
      if (sameView(viewNow.current, now)) return
      const carry = !reduced && !closing.current
      if (carry) {
        // From where it is now, which is part way from the last place if the window changed twice in a row.
        const [f, w, k] = [rest.current, was.current, moving.get()]
        was.current = { x: lerp(f.x, w.x, k), y: lerp(f.y, w.y, k), w: lerp(f.w, w.w, k), h: lerp(f.h, w.h, k) }
        moving.jump(1)
      }
      flushSync(() => setView(now))
      if (closing.current) return
      if (carry) animate(moving, 0, settle)
      pointers.current.clear()
      gesture.current.mode = 'none'
      animate(zoom, 1, settle)
      animate(panX, 0, settle)
      animate(panY, 0, settle)
      animate(dragY, 0, settle)
      if (!turning.current) animate(dragX, 0, settle)
    }
    // (In the frame's update step, so its new place and the carry that starts it there are drawn in the same frame.)
    const soon = () => nextFrame.update(refit)
    const ro = new ResizeObserver(soon)
    ro.observe(el)
    window.addEventListener('resize', soon)
    window.addEventListener('murmur:shape', soon)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', soon)
      window.removeEventListener('murmur:shape', soon)
      cancelFrame(refit)
    }
  }, [reduced, moving, zoom, panX, panY, dragX, dragY])

  useEffect(() => () => window.clearTimeout(tapTimer.current), [])

  // What floats over a photo is the app's soft glass: the same rounds, in the same places, as any screen's bar.
  // (As big as a bar's: a little smaller in the desktop app's shorter title bar.)
  const button = glassControl('glass', BAR_ROUND)
  // Down the camera's side on an iPhone that folds, where one can stand over a photo's corner: the ground they have on
  // the lightbox's own (its glass over the dark is the dark), made solid, so a photo under them never tints them.
  // (There they keep a hairline of their own: a photo can be the ground's colour.)
  const solid = 'rail:bg-bg! rail:shadow-[inset_0_0_0_0.5px_var(--line-strong)]!'
  const inStrip = cn(button, 'pointer-events-auto', solid)
  // Several things to do with a photo share one capsule, as a chat's Call and New chat do: the capsule is the
  // glass, and each is a plain round in it. (At the side they stand apart, each on that solid ground.)
  const inGroup = cn(
    'pressable touch-target pointer-events-auto relative flex h-(--group-size) w-[var(--group-width,var(--group-size))] flex-none items-center justify-center rounded-full text-ink select-none hover:bg-fill-1 active:bg-fill-2',
    solid,
  )
  const several = [share, save, there].filter(Boolean).length > 1
  const action = several ? inGroup : inStrip

  // Its box is the stylesheet's alone, and never short of the screen: on an iPhone that's opened, iOS still places
  // what's fixed against the closed screen for a moment after the page itself (and 100vw, 100dvh) has the open one.
  // Contained, so the strip's buttons (fixed too) stand on it rather than on the old screen.
  return (
    <Dialog.Content
      ref={surface}
      aria-modal="true"
      aria-label={alt || name || 'Photo'}
      aria-describedby={undefined}
      onOpenAutoFocus={(e) => {
        e.preventDefault()
        closeButton.current?.focus({ preventScroll: true, focusVisible: false })
      }}
      onCloseAutoFocus={(e) => {
        e.preventDefault()
        const target = opener.current
        if (!target?.isConnected || document.activeElement !== document.body) return
        // When the thumbnail is the button, even the 1ms reduced-motion
        // transition can leave it hidden when focus comes back.
        if (target === home) {
          for (const a of target.getAnimations()) if (a instanceof CSSTransition && a.transitionProperty === 'visibility') a.finish()
        }
        target.focus({ preventScroll: true })
      }}
      onEscapeKeyDown={(e) => {
        e.preventDefault()
        close()
      }}
      onKeyDown={(e) => {
        if (e.defaultPrevented) return
        if (e.key === 'Tab' && !chrome && !closing.current) {
          e.preventDefault()
          flushSync(() => setChrome(true))
          // Rejoin the same Tab loop from either direction after hiding the controls.
          const last = e.shiftKey && Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:enabled, a[href]'))
            .filter((el) => el.getClientRects().length).at(-1)
          const target = last || closeButton.current
          target?.focus({ preventScroll: true })
        }
        if (e.key === 'ArrowRight') turn(1)
        if (e.key === 'ArrowLeft') turn(-1)
      }}
      data-lightbox
      className="pointer-events-auto fixed inset-0 z-[60] min-h-dvh min-w-screen touch-none select-none outline-none contain-layout"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onContextMenu={(e) => e.preventDefault()}
    >
      <PageBehind />
      {/* (Well past the window on every side: for a frame as a folding iPhone opens, iOS still places this by the closed screen.) */}
      <motion.div aria-hidden className="absolute -inset-[100vmax] bg-bg" style={{ opacity: backdrop }} />

      {[at - 1, at, at + 1].map(
        (i) =>
          photos[i] && (
            <Slide
              key={photos[i].src}
              photo={photos[i]}
              alt={i === at ? alt : ''}
              beside={i - at}
              play={photos[i].src === src && origin instanceof HTMLVideoElement}
              frame={fit(sizeOf(photos[i]), view)}
              inputs={inputs}
              geometry={geometry}
              opacity={imageOpacity}
              onSize={(natural) => {
                if (fixedSize && photos[i].src === src) return
                setSizes((all) => ({ ...all, [photos[i].src]: natural }))
              }}
            />
          ),
      )}

      <AnimatePresence>
        {chrome && (
          <motion.div
            key="chrome"
            data-chrome
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="pointer-events-none absolute inset-y-0 inset-x-safe"
          >
            {/* Close stands where every screen keeps its way back, 16px in and 6px under the status bar, at every
                width short of the sidebar's: a photo opened from a chat on a tablet has its Close where the chat's
                way back was (src/ui/bar.tsx). In the desktop app the row is the window's title bar, as every bar
                is there, and keeps clear of the window's own buttons, which float over a photo as over any screen.
                Wide in a browser, where no screen has a way back to line up with, the buttons stand a little
                further in from the corners. On an iPhone that folds they stand down the camera's side (Rail), and
                the row keeps its height for the name.
                (A header, as every bar is: it's how the buttons at the side know to stand under Close.) */}
            <motion.header
              style={{ opacity: chromeOpacity }}
              className="flex items-center gap-2 px-4 pt-[calc(env(safe-area-inset-top)+0.375rem)] rail:box-content rail:h-11 not-desktop:wide:px-5 not-desktop:wide:pt-5 desktop:h-(--titlebar-h) desktop:pt-0"
            >
              {/* (The two sides take equal shares, so the name is in the middle whatever stands on each.) */}
              <div className="flex flex-1 basis-0">
                <WindowControlsGap side="start" />
                <Rail lead>
                  <button
                    ref={closeButton}
                    type="button"
                    onClick={() => close()}
                    aria-label="Close"
                    title="Close"
                    className={inStrip}
                  >
                    <X size={20} strokeWidth={2} />
                  </button>
                </Rail>
              </div>
              {here.when ? (
                <div className="min-w-0 px-2 text-center">
                  <p className="truncate text-footnote font-semibold text-ink">{here.name ?? name}</p>
                  <p className="truncate text-caption text-ink-2 tabular-nums">{here.when}</p>
                </div>
              ) : (
                <div className="min-w-0 truncate px-2 text-center text-footnote font-medium text-ink-2">
                  {here.name ?? name}
                  {photos.length > 1 && <span className="text-ink-3"> · {at + 1} of {total ?? photos.length}</span>}
                </div>
              )}
              <div className="flex flex-1 basis-0 justify-end">
                <Rail>
                  <Several on={several}>
                    {share && (
                      <button type="button" onClick={share} aria-label="Share" title="Share" className={action}>
                        <Share size={19} strokeWidth={1.9} />
                      </button>
                    )}
                    {save && (
                      <button type="button" onClick={save} aria-label="Save" title="Save" className={action}>
                        <Download size={19} strokeWidth={1.9} />
                      </button>
                    )}
                    {there && (
                      <a {...there.link} aria-label={there.label} title={there.label} className={action}>
                        <ArrowUpRight size={20} strokeWidth={2} />
                      </a>
                    )}
                  </Several>
                </Rail>
                <WindowControlsGap side="end" />
              </div>
            </motion.header>
            {here.from && (
              <motion.div
                style={{ opacity: chromeOpacity }}
                className="absolute inset-x-0 bottom-0 flex justify-center px-4 pb-[max(env(safe-area-inset-bottom),16px)] sm:pb-6"
              >
                {/* Where it came from: what you asked for it, and a way to that reply. */}
                <button
                  type="button"
                  onClick={here.from.onOpen}
                  title="Go to the chat"
                  className="pressable soft-glass pointer-events-auto flex h-11 max-w-[min(34rem,100%)] min-w-0 items-center gap-1 rounded-full pr-2.5 pl-4 text-subhead text-ink"
                >
                  <span className="min-w-0 truncate">
                    {here.from.quoted ? `“${here.from.words}”` : here.from.words}
                  </span>
                  <ChevronRight size={18} strokeWidth={2.2} aria-hidden className="flex-none text-ink-3" />
                </button>
              </motion.div>
            )}
            {/* A mouse has no swipe. */}
            {photos[at - 1] && (
              <motion.span
                style={{ opacity: chromeOpacity }}
                className="pointer-events-auto absolute top-1/2 left-5 flex -translate-y-1/2 [@media(hover:none)]:hidden"
              >
                <button type="button" onClick={() => turn(-1)} aria-label="Previous photo" title="Previous photo" className={button}>
                  <ChevronLeft size={22} strokeWidth={2} />
                </button>
              </motion.span>
            )}
            {photos[at + 1] && (
              <motion.span
                style={{ opacity: chromeOpacity }}
                className="pointer-events-auto absolute top-1/2 right-5 flex -translate-y-1/2 [@media(hover:none)]:hidden"
              >
                <button type="button" onClick={() => turn(1)} aria-label="Next photo" title="Next photo" className={button}>
                  <ChevronRight size={22} strokeWidth={2} />
                </button>
              </motion.span>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </Dialog.Content>
  )
}

/** One capsule around a photo's buttons when there's more than one. */
function Several({ on, children }: { on: boolean; children: ReactNode }) {
  return on ? <GlassGroup className="pointer-events-auto">{children}</GlassGroup> : children
}

type Geometry = (p: number, dx: number, dy: number, z: number, px: number, py: number, left: number) => { scale: number; x: number; y: number; clip: string }

type SlideProps = {
  photo: AlbumPhoto
  alt: string
  /** 0 for the photo you're on; -1 and 1 wait either side of it. */
  beside: number
  /** A video that was opened by its own play mark: it starts as it arrives. */
  play?: boolean
  frame: Rect
  inputs: MotionValue<number>[]
  geometry: Geometry
  opacity?: MotionValue<number>
  onSize: (size: Size) => void
}

/** One photo of the album. The same element carries it from waiting at the side to centre stage. */
function Slide({ photo, alt, beside, play, frame, inputs, geometry, opacity, onSize }: SlideProps) {
  const transform = useTransform(inputs, (v) => {
    const [pv, dx, dy, z, px, py, left] = v as number[]
    if (beside) return `translate3d(${dx + beside * (viewport().w + PAGE_GAP)}px, 0, 0)`
    const g = geometry(pv, dx, dy, z, px, py, left)
    return `translate3d(${g.x}px, ${g.y}px, 0) scale(${g.scale})`
  })
  const clipPath = useTransform(inputs, (v) => {
    const [pv, dx, dy, z, px, py, left] = v as number[]
    return beside ? 'none' : geometry(pv, dx, dy, z, px, py, left).clip
  })
  // A video that's slid aside stops.
  const video = useRef<HTMLVideoElement>(null)
  // (In the tap that opened it, which is what lets it play with its sound.)
  useLayoutEffect(() => {
    if (play) void video.current?.play().catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    if (beside) video.current?.pause()
  }, [beside])
  const className = 'absolute max-w-none origin-center will-change-transform'
  const style = { left: frame.x, top: frame.y, width: frame.w, height: frame.h, transform, clipPath, opacity }
  if (photo.video) {
    return (
      <motion.video
        ref={video}
        data-photo
        src={photo.src}
        aria-label={alt || photo.name}
        controls
        playsInline
        preload="metadata"
        onLoadedMetadata={(e) => {
          const { videoWidth: w, videoHeight: h } = e.currentTarget
          if (w && h) onSize({ w, h })
        }}
        className={cn(className, 'bg-black')}
        style={style}
      />
    )
  }
  return (
    <motion.img
      data-photo
      src={photo.src}
      alt={alt}
      draggable={false}
      onLoad={(e) => {
        const { naturalWidth: w, naturalHeight: h } = e.currentTarget
        if (w && h) onSize({ w, h })
      }}
      className={className}
      style={style}
    />
  )
}
