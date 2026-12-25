import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { animate } from 'motion/react'
import { Check, ChevronLeft } from 'lucide-react'
import { Rail } from '@/ui/rail'
import { cn } from '@/lib/cn'
import { haptic } from '@/lib/haptics'
import type { MurmurNative } from '@/lib/native'
import { usePrefersReducedMotion } from '@/lib/use-media'
import { isCode, type Camera } from './flow'
import { reader, release, type Reader, type Region, type Seen } from './decode'
import { scanWords } from './words'
import './shell.css'

// Scan a code: the camera, edge to edge and dimmed, with one clear rounded
// window in the middle, "Scan the code" and where to find it over it, and a
// way back. Nothing else. When Murmur's code comes into view the corners close
// onto it, the picture holds still and the camera goes off, and it goes on as
// a pasted code does. Someone else's code is said so quietly under the window,
// and it keeps looking. The camera is on only while this screen is up and the
// app is in front; nothing it sees is kept.

/**
 * How the reader goes round the picture: mostly the window, at the camera's own sharpness and every so often
 * enlarged (a code held further off), and now and then everything on screen.
 */
type Pass = 'window' | 'window-closer' | 'all'
const PASSES: Pass[] = ['window', 'window-closer', 'window', 'all']

/** What's asked of the camera: the one facing away, as sharp as it will give, so a code across a desk still reads. No sound. */
const ASK: MediaStreamConstraints = {
  video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  audio: false,
}

/** The page's shimmer, in white: over the camera the page's own inks would be dark on dark. */
const WHITE_SHIMMER = { '--ink': '#fff', '--ink-2': 'rgb(255 255 255 / 0.75)', '--ink-3': 'rgb(255 255 255 / 0.55)' } as CSSProperties

/** A picture with nothing in it: a video's poster, so the web view never draws one of its own. */
const CLEAR = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

/** Murmur's code, held still with the corners on it, this long before it goes on: a beat to see it was taken. */
export const HOLD_MS = 650
/** How long "That isn't a Murmur code." stays after the code that wasn't is out of view. */
const NOT_OURS_MS = 2400

/**
 * Whether to offer scanning: the app lets its page use the camera, and the
 * device has one. Before the device has said, and where it won't say until
 * asked, a phone is taken to have one; one that turns out not to
 * (`gone`) isn't offered it again.
 */
export function useCanScan(bridge: MurmurNative | undefined, gone: boolean) {
  const allowed = !!bridge?.camera && typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia
  const [has, setHas] = useState<boolean>()
  useEffect(() => {
    if (!allowed) return
    let live = true
    navigator.mediaDevices.enumerateDevices().then(
      (all) => live && setHas(!all.length || all.some((d) => d.kind === 'videoinput')),
      () => live && setHas(true),
    )
    return () => {
      live = false
    }
  }, [allowed])
  return allowed && has === true && !gone
}

/**
 * The camera, while `on`: asked for as the screen opens (that's when the
 * device puts its question), let go of the moment the screen goes, the app
 * goes to the background or the page is put away, and asked for again when
 * the app comes back with the screen still up (from Settings, say, where the
 * camera may just have been allowed).
 */
export function useCamera(on: boolean) {
  const [stream, setStream] = useState<MediaStream>()
  const [camera, setCamera] = useState<Camera>('starting')
  const [tries, setTries] = useState(0)

  useEffect(() => {
    if (!on) return
    let live = true
    let held: MediaStream | undefined
    let asking = false
    const stop = () => {
      const closing = held
      held = undefined
      closing?.getTracks().forEach((track) => track.stop())
      if (live) setStream(undefined)
    }
    const start = async () => {
      if (held || asking || away()) return
      asking = true
      try {
        const got = await navigator.mediaDevices.getUserMedia(ASK)
        // Left, or put away, while the device was asking: it goes straight off again.
        if (!live || held || away()) return got.getTracks().forEach((track) => track.stop())
        held = got
        const onEnded = () => {
          if (!live || held !== got) return
          stop()
          if (!away()) setCamera('unavailable')
        }
        got.getTracks().forEach((track) => track.addEventListener('ended', onEnded, { once: true }))
        setStream(got)
        setCamera('on')
      } catch (e) {
        if (live) setCamera(why(e))
      } finally {
        asking = false
      }
    }
    const onVisibility = () => (away() ? stop() : void start())
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', stop)
    setCamera('starting')
    void start()
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', stop)
      stop()
      live = false
      // Asked afresh next time: an old answer mustn't show for a frame when the screen opens again.
      setCamera('starting')
    }
  }, [on, tries])

  return { stream, camera, again: () => setTries((n) => n + 1) }
}

/** The app's in the background (or the page is). */
const away = () => document.visibilityState === 'hidden'

/** Why the camera didn't start, from what the device said. */
function why(error: unknown): Camera {
  const name = error instanceof DOMException || error instanceof Error ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied'
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'TypeError') return 'none'
  return 'unavailable'
}

type Box = { x: number; y: number; size: number }

/**
 * The window's four corners, clockwise from top-left: each on the window's own edge, round its own 28px curve, so
 * they stay on it as it closes onto a code (they're scaled with it, their line staying the same weight).
 */
const CORNERS = [
  'M0 42V28A28 28 0 0 1 28 0H42',
  'M2 0H16A28 28 0 0 1 44 28V42',
  'M44 2V16A28 28 0 0 1 16 44H2',
  'M42 44H28A28 28 0 0 1 0 16V2',
]

export type ScannerProps = {
  stream?: MediaStream
  /** Back to where scanning began. */
  onBack: () => void
  /** Murmur's code, seen: the picture has been held, the corners are closing, and the camera can go. */
  onCode: (code: string) => void
  /** Fallback when the reader fails: type or paste the code instead. */
  onTypeInstead?: () => void
  /** The app's bridge, for haptics. */
  bridge?: MurmurNative
  /** The code is being shown to its Murmur, here, over the held picture. */
  connecting?: boolean
  /** And its Murmur has been a while answering: said in the line under the window, which keeps its place. */
  slow?: boolean
  /** It let this device in: the window says so for a beat before Murmur takes over. */
  joined?: boolean
  /** On its way out: it fades, and takes no more taps or keys. */
  leaving?: boolean
}

export function Scanner({ stream, onBack, onCode, onTypeInstead, bridge, connecting, slow, joined, leaving }: ScannerProps) {
  const reduced = usePrefersReducedMotion()
  const video = useRef<HTMLVideoElement>(null)
  const still = useRef<HTMLCanvasElement>(null)
  const window_ = useRef<HTMLDivElement>(null)
  const wordsBox = useRef<HTMLDivElement>(null)
  const clear = useRef<HTMLDivElement>(null)
  const corners = useRef<(SVGSVGElement | null)[]>([])
  const [playing, setPlaying] = useState(false)
  // A real frame of the picture has been put on screen since it last started: only then is the video shown.
  const [presented, setPresented] = useState(false)
  const [held, setHeld] = useState(false)
  // Its way in is over: from here on it's simply there, black.
  const [inside, setInside] = useState(false)
  // Where the code was caught, on screen: the middle of the window once it has closed onto it, where a check settles.
  const [caughtAt, setCaughtAt] = useState<{ x: number; y: number; size: number }>()
  const [notOurs, setNotOurs] = useState(false)
  const [readerFailed, setReaderFailed] = useState(false)
  const done = useRef(false)
  const pendingPresent = useRef<(() => void) | undefined>(undefined)

  const cancelPresent = () => {
    pendingPresent.current?.()
    pendingPresent.current = undefined
  }

  // This screen is dark whatever the theme: the app is told, so the clock and battery over it turn light
  // (<html data-chrome="dark">, which the apps watch as they watch the theme).
  useLayoutEffect(() => {
    const html = document.documentElement
    html.dataset.chrome = 'dark'
    return () => {
      delete html.dataset.chrome
    }
  }, [])

  // Once it's in, black is all there is: the page behind isn't drawn and the document's own ground is black
  // (<html data-scanning>, shell.css), until it starts on its way out. A web view back from the background can show a
  // frame before it has drawn this screen again, and then there's nothing light for it to show.
  useLayoutEffect(() => {
    const html = document.documentElement
    if (inside && !leaving) html.dataset.scanning = ''
    else delete html.dataset.scanning
    return () => {
      delete html.dataset.scanning
    }
  }, [inside, leaving])

  /**
   * Shows the picture once a real frame of it is on screen. "playing" can come before any is, when a web view may show
   * a blank surface of its own; where the web view can't say when a frame is presented, two frames after.
   */
  const present = () => {
    cancelPresent()
    const v = video.current as (HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number
      cancelVideoFrameCallback?: (id: number) => void
    }) | null
    if (!v) return
    if (v.requestVideoFrameCallback) {
      const id = v.requestVideoFrameCallback(() => {
        pendingPresent.current = undefined
        if (!away()) setPresented(true)
      })
      pendingPresent.current = () => v.cancelVideoFrameCallback?.(id)
    } else {
      let id2 = 0
      const id1 = requestAnimationFrame(() => {
        id2 = requestAnimationFrame(() => {
          pendingPresent.current = undefined
          if (!away()) setPresented(true)
        })
      })
      pendingPresent.current = () => {
        cancelAnimationFrame(id1)
        cancelAnimationFrame(id2)
      }
    }
  }

  // Put away, the picture is hidden at once, before the camera has even stopped; back, it's shown with its first real
  // frame (a new one if the camera started again, or the same picture's next).
  useEffect(() => {
    const hide = () => {
      cancelPresent()
      setPresented(false)
    }
    const onVisibility = () => {
      if (away()) return hide()
      const v = video.current
      if (v && !v.paused && v.srcObject) present()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', hide)
    return () => {
      cancelPresent()
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', hide)
    }
  }, [])

  // The picture, as the camera gives it.
  useLayoutEffect(() => {
    cancelPresent()
    const v = video.current
    // A new picture, or none: nothing of the video shows until it's playing again.
    setPlaying(false)
    setPresented(false)
    if (!v || !stream) return
    v.srcObject = stream
    void v.play().catch(() => {})
    return () => {
      cancelPresent()
      v.srcObject = null
    }
  }, [stream])

  /** The frame on screen, kept where the picture was: what's left showing as the camera goes off. */
  const hold = () => {
    const v = video.current
    const c = still.current
    if (!v || !c || !v.videoWidth) return
    const { width, height } = c.getBoundingClientRect()
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    c.width = Math.round(width * dpr)
    c.height = Math.round(height * dpr)
    const fit = cover(v, width, height)
    c.getContext('2d')?.drawImage(v, fit.x * dpr, fit.y * dpr, v.videoWidth * fit.scale * dpr, v.videoHeight * fit.scale * dpr)
    setHeld(true)
  }

  const back = () => {
    if (done.current || leaving) return
    done.current = true
    hold()
    onBack()
  }

  // Escape is Back here too (and only here, while the camera's up over the screen it came from).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      back()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  /** The corners close onto the code: the clear window goes to where it is, and each corner to its corner. */
  const closeOn = (seen: Seen) => {
    const v = video.current
    const w = window_.current
    if (!v || !w || seen.corners.length < 4) return
    const page = v.getBoundingClientRect()
    const fit = cover(v, page.width, page.height)
    const xs = seen.corners.map((p) => page.left + fit.x + p.x * fit.scale)
    const ys = seen.corners.map((p) => page.top + fit.y + p.y * fit.scale)
    const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * 1.12
    const to: Box = { x: (Math.max(...xs) + Math.min(...xs)) / 2, y: (Math.max(...ys) + Math.min(...ys)) / 2, size: Math.max(size, 48) }
    // (Never up over the words: a code caught high in the picture is closed onto from just under them.)
    const words = wordsBox.current?.getBoundingClientRect()
    if (words && to.y - to.size / 2 < words.bottom + 10) to.y = words.bottom + 10 + to.size / 2
    setCaughtAt(to)
    const from = w.getBoundingClientRect()
    const scale = to.size / from.width
    const dx = to.x - (from.left + from.width / 2)
    const dy = to.y - (from.top + from.height / 2)
    const spring = reduced ? { duration: 0 } : { type: 'spring' as const, duration: 0.42, bounce: 0.18 }
    if (clear.current) void animate(clear.current, { x: dx, y: dy, scale }, spring)
    const half = (from.width * (1 - scale)) / 2
    corners.current.forEach((el, i) => {
      if (!el) return
      const sx = i === 0 || i === 3 ? 1 : -1
      const sy = i < 2 ? 1 : -1
      void animate(el, { x: dx + sx * half, y: dy + sy * half, scale }, spring)
    })
  }

  /** Which part of the picture a pass reads, in the video's own pixels: the window (with room round it), or all that's on screen. */
  const where = (pass: Pass): Region => {
    const v = video.current!
    const page = v.getBoundingClientRect()
    if (!page.width || !page.height || !v.videoWidth || !v.videoHeight) return { x: 0, y: 0, width: 0, height: 0, zoom: 1 }
    const fit = cover(v, page.width, page.height)
    const toVideo = (x: number, y: number) => ({ x: (x - page.left - fit.x) / fit.scale, y: (y - page.top - fit.y) / fit.scale })
    const box = pass === 'all' ? page : window_.current?.getBoundingClientRect() ?? page
    const grow = pass === 'all' ? 1 : 1.35
    const cx = box.left + box.width / 2
    const cy = box.top + box.height / 2
    const a = toVideo(cx - (box.width * grow) / 2, cy - (box.height * grow) / 2)
    const b = toVideo(cx + (box.width * grow) / 2, cy + (box.height * grow) / 2)
    const x = Math.max(0, a.x)
    const y = Math.max(0, a.y)
    return {
      x,
      y,
      width: Math.max(0, Math.min(v.videoWidth, b.x) - x),
      height: Math.max(0, Math.min(v.videoHeight, b.y) - y),
      zoom: pass === 'window-closer' ? 2 : 1,
    }
  }

  // Reading: a frame at a time, never two at once, while the picture's live.
  useEffect(() => {
    const v = video.current
    if (!v || !stream || !playing) return
    let live = true
    let acquired = false
    let read: Reader | undefined
    let lastNotOurs = 0
    let timer = 0
    let quiet = 0
    let pass = 0
    setReaderFailed(false)
    reader().then(
      (r) => {
        if (!live) {
          release()
          return
        }
        acquired = true
        read = r
        next()
      },
      () => {
        if (live) setReaderFailed(true)
      },
    )
    const next = () => {
      if (!live) return
      timer = window.setTimeout(look, 90)
    }
    const look = async () => {
      if (!live || !read || done.current) return
      let seen: Seen | undefined
      try {
        seen = await read(v, where(PASSES[pass++ % PASSES.length]))
      } catch {
        if (live && !done.current) setReaderFailed(true)
        return
      }
      if (!live || done.current) return
      if (seen && isCode(seen.text)) {
        done.current = true
        if (bridge) {
          try {
            if (!away()) bridge.haptic('tick')
          } catch {}
        } else {
          haptic('tick')
        }
        hold()
        closeOn(seen)
        setNotOurs(false)
        onCode(seen.text.trim())
        return
      }
      if (seen) {
        lastNotOurs = performance.now()
        setNotOurs(true)
        window.clearTimeout(quiet)
        quiet = window.setTimeout(() => live && performance.now() - lastNotOurs >= NOT_OURS_MS && setNotOurs(false), NOT_OURS_MS)
      }
      next()
    }
    return () => {
      live = false
      window.clearTimeout(timer)
      window.clearTimeout(quiet)
      if (acquired) release()
    }
  }, [stream, playing])

  return (
    // The screen is black, as a plain fact of it: whatever the picture and the held frame are doing (waiting for the first
    // frame, coming back from the background, the camera starting again), black is what's under the window. The one
    // thing that ever fades it is its own way in and out (shell.css, scan-in and scan-out), and once in, not even that.
    <div
      className={cn('fixed inset-0 z-40 overflow-hidden bg-black text-white select-none', leaving ? 'scan-out' : !inside && 'scan-in')}
      onAnimationEnd={(e) => e.target === e.currentTarget && !leaving && setInside(true)}
      inert={leaving || undefined}
    >
      {/* The picture comes up once there is one: no black frame, no flash. */}
      <video
        ref={video}
        playsInline
        muted
        autoPlay
        disablePictureInPicture
        controls={false}
        // A clear picture to show before the first frame, so no web view draws its own (Android's grey box, its play button).
        poster={CLEAR}
        aria-hidden
        onPlaying={() => {
          setPlaying(true)
          present()
        }}
        className={cn(
          // (On black, so even a stray frame of its own is black.)
          'absolute inset-0 size-full bg-black object-cover transition-opacity duration-300',
          presented && stream ? 'opacity-100' : 'invisible opacity-0',
        )}
      />
      <canvas ref={still} aria-hidden className={cn('absolute inset-0 size-full bg-black', !held && 'invisible')} />

      {/* Under the status bar and clear of the home indicator, like every other screen. */}
      <div data-scan-stage className="absolute inset-0 flex flex-col items-center justify-center px-[max(1.5rem,var(--edge-left),var(--edge-right))] safe-top pb-[env(safe-area-inset-bottom)]">
        {/* Once the code's taken, the line under the title says what's happening now, with the light that sweeps across
            what's going on everywhere in Murmur (in white here, over a picture that's always dark). */}
        {/* (A soft shadow under them, so they read over a bright code held up close as well as over the dim.) */}
        <div ref={wordsBox} data-scan-words className="relative z-10 max-w-[22rem] text-center portrait:-mt-[6vh] [filter:drop-shadow(0_1px_6px_rgb(0_0_0/0.55))]">
          <h1 className="text-large font-semibold tracking-[-0.02em] text-balance">{scanWords.title}</h1>
          <p aria-live="polite" className="mx-auto mt-2 max-w-[19rem] text-body text-balance text-white/75">
            <span key={connecting ? 'now' : 'how'} className="block animate-rise">
              {connecting ? (
                <span className="text-shimmer" style={WHITE_SHIMMER}>
                  {scanWords.connecting}
                </span>
              ) : (
                scanWords.body
              )}
            </span>
          </p>
        </div>

        {/* The window: everything round it is dimmed by its own shadow, so it's the one clear place. */}
        <div ref={window_} data-scan-window className="scan-window-in relative mt-[min(2.25rem,5dvh)] size-[min(70vw,17.5rem,max(6rem,100dvh-12rem))] shrink-0">
          <div ref={clear} className="absolute inset-0 rounded-[28px] shadow-[0_0_0_200vmax_rgb(0_0_0/0.52)]" />
          {CORNERS.map((d, i) => (
            <svg
              key={i}
              ref={(el) => {
                corners.current[i] = el
              }}
              viewBox="0 0 44 44"
              className={cn(
                'absolute size-11 overflow-visible transition-colors duration-300',
                // (One or the other: with both, the stylesheet's order would choose, and it chose white.)
                joined ? 'text-success' : 'text-white',
                i === 0 && 'top-0 left-0 origin-top-left',
                i === 1 && 'top-0 right-0 origin-top-right',
                i === 2 && 'right-0 bottom-0 origin-bottom-right',
                i === 3 && 'bottom-0 left-0 origin-bottom-left',
              )}
              aria-hidden
            >
              <path d={d} fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            </svg>
          ))}
        </div>

        {/* A line box that's always there, so nothing moves when it speaks. */}
        <div className="relative z-10 mt-6 flex min-h-5 flex-col items-center gap-2 text-center" aria-live="polite">
          {readerFailed && !held ? (
            <>
              <p key="failed" className="animate-rise text-subhead font-medium text-white/85">
                Couldn’t scan right now.
              </p>
              {onTypeInstead && (
                <button
                  type="button"
                  onClick={() => {
                    if (done.current || leaving) return
                    done.current = true
                    hold()
                    onTypeInstead()
                  }}
                  className="pressable animate-rise rounded-full bg-white/18 px-4 py-1.5 text-footnote font-medium text-white backdrop-blur-md"
                >
                  {scanWords.type}
                </button>
              )}
            </>
          ) : notOurs && !held ? (
            <p key="not" className="animate-rise text-subhead font-medium text-white/85">
              {scanWords.notOurs}
            </p>
          ) : (
            connecting &&
            slow &&
            !joined && (
              <p key="still" className="animate-rise text-subhead font-medium text-white/85">
                {scanWords.stillScan}
              </p>
            )
          )}
        </div>
      </div>

      {/* In: a check settles in the middle of the held code, the corners round it turned green. The beat is the hop. */}
      {joined && caughtAt && (
        <span
          aria-label={scanWords.joined}
          role="img"
          className="scan-check pointer-events-none fixed z-30 grid size-14 place-items-center rounded-full bg-success text-white shadow-[0_6px_24px_-6px_rgb(0_0_0/0.5)]"
          style={{ left: caughtAt.x - 28, top: caughtAt.y - 28 }}
        >
          <Check size={28} strokeWidth={3} aria-hidden />
        </span>
      )}

      {/* The way back, top-left, where every screen keeps it. Over a picture that's always dark, it's always light. */}
      <div
        data-scan-back
        data-over=""
        className={cn(
          'absolute inset-x-0 top-[max(8px,env(safe-area-inset-top))] z-20 mx-auto flex w-full max-w-[30rem] px-0.5 transition-opacity duration-200 md:top-[max(1.5rem,env(safe-area-inset-top))]',
          held && 'pointer-events-none opacity-0',
        )}
      >
        <Rail lead>
          <button
            type="button"
            onClick={back}
            className={cn(
              'pressable relative ml-4 inline-flex h-8 items-center gap-0.5 rounded-full bg-white/18 pr-3 pl-1.5 text-footnote font-medium text-white backdrop-blur-md select-none',
              "before:absolute before:-inset-x-1 before:-inset-y-1.5 before:content-['']",
            )}
          >
            <ChevronLeft size={16} strokeWidth={2.25} className="rail:size-6" />
            <span className="rail:sr-only">Back</span>
          </button>
        </Rail>
      </div>
    </div>
  )
}

/** Where the video's picture lands on a box it covers (object-fit: cover): its offset and scale. */
function cover(v: HTMLVideoElement, width: number, height: number) {
  const scale = Math.max(width / v.videoWidth, height / v.videoHeight)
  return { scale, x: (width - v.videoWidth * scale) / 2, y: (height - v.videoHeight * scale) / 2 }
}
