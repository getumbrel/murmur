// What something an agent made looks like, small: a picture as itself, a
// video at its first frame, a page as a little version of itself, and a file
// as a sheet of paper with its first lines on it, the way Quick Look shows one.
// Each fills the square it's put in, and only reads its file once it's near
// the screen.

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AudioLines, ImageOff, Play } from 'lucide-react'
import { cn } from '@/lib/cn'
import { fileUrl, readText } from '@/features/media/files'
import { extOf, isTextFile } from '@/lib/text-file'
import { fileGlyph } from '@/features/media/blocks'
import { themedPage } from '@/features/media/preview-frame'
import { THEME_EVENT } from '@/features/settings/theme'
import type { Thing } from '@/state/made'
import { sketchOf, type Line } from './shape'

/** Where the browser reads it from (an image, a video). */
export const thingUrl = (thing: Thing) => fileUrl({ path: thing.path, profile: thing.agentId })

export const Face = memo(function Face({ thing }: { thing: Thing }) {
  switch (thing.face) {
    case 'picture':
      return <PictureFace thing={thing} />
    case 'video':
      return <VideoFace thing={thing} />
    case 'audio':
      return <AudioFace />
    case 'page':
      return <PageFace thing={thing} />
    default:
      return <PaperFace thing={thing} />
  }
})

// ── Near the screen ─────────────────────────────────────────────────────────

/** True once the element has come near the screen, and from then on. */
function useNear<T extends Element>() {
  const ref = useRef<T>(null)
  const [near, setNear] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || near) return
    const io = new IntersectionObserver((seen) => seen.some((e) => e.isIntersecting) && setNear(true), {
      rootMargin: '240px',
    })
    io.observe(el)
    return () => io.disconnect()
  }, [near])
  return [ref, near] as const
}

/** A file's words, read once it's wanted and kept a while (a wall of pages shouldn't read them all again). */
function useWords(thing: Thing, enabled: boolean) {
  const q = useQuery({
    queryKey: ['made-words', thing.agentId, thing.path],
    queryFn: () => readText(thing.path, thing.agentId),
    enabled,
    staleTime: 5 * 60_000,
    retry: false,
  })
  return { file: q.data, failed: q.isLoadingError }
}

// ── Pictures and videos ─────────────────────────────────────────────────────

function PictureFace({ thing }: { thing: Thing }) {
  const [state, setState] = useState<'loading' | 'ready' | 'gone'>('loading')
  if (state === 'gone') return <Gone />
  return (
    <>
      {state === 'loading' && <span aria-hidden className="media-skeleton absolute inset-0" />}
      <img
        src={thingUrl(thing)}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        onLoad={() => setState('ready')}
        onError={() => setState('gone')}
        className={cn(
          'absolute inset-0 size-full object-cover transition-[opacity,scale] duration-[420ms] ease-(--ease-out)',
          state === 'ready' ? 'scale-100 opacity-100' : 'scale-[1.03] opacity-0',
        )}
      />
    </>
  )
}

/** "0:07", "12:40", "1:02:09". */
const length = (s: number) => {
  const t = Math.round(s)
  const hms = [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60]
  const [h, m, sec] = hms
  return h
    ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
    : `${m}:${String(sec).padStart(2, '0')}`
}

function VideoFace({ thing }: { thing: Thing }) {
  const [ref, near] = useNear<HTMLSpanElement>()
  const [seconds, setSeconds] = useState<number>()
  const [state, setState] = useState<'loading' | 'ready' | 'gone'>('loading')
  if (state === 'gone') return <Gone />
  return (
    <span ref={ref} className="absolute inset-0 bg-black">
      {state === 'loading' && <span aria-hidden className="media-skeleton absolute inset-0" />}
      {near && (
        // A little way in: the very first frame is often black.
        <video
          src={`${thingUrl(thing)}#t=0.1`}
          preload="metadata"
          muted
          playsInline
          disablePictureInPicture
          tabIndex={-1}
          aria-hidden
          onLoadedData={() => setState('ready')}
          onLoadedMetadata={(e) => Number.isFinite(e.currentTarget.duration) && setSeconds(e.currentTarget.duration)}
          onError={() => setState('gone')}
          className={cn(
            'pointer-events-none absolute inset-0 size-full object-cover transition-opacity duration-300',
            state === 'ready' ? 'opacity-100' : 'opacity-0',
          )}
        />
      )}
      {/* As Photos marks one: how long it runs, in the corner. */}
      <span className="absolute right-2 bottom-1.5 flex items-center gap-1 text-[0.6875rem] font-semibold text-white tabular-nums [text-shadow:0_0.5px_2px_rgb(0_0_0/0.6)]">
        <Play aria-hidden size={9} fill="currentColor" strokeWidth={0} className="drop-shadow" />
        {seconds != null && length(seconds)}
      </span>
    </span>
  )
}

function AudioFace() {
  return (
    <span className="absolute inset-0 grid place-items-center bg-accent-soft text-accent">
      <AudioLines aria-hidden className="size-[34%]" strokeWidth={1.6} />
    </span>
  )
}

/** A file that isn't there anymore (the list catches up within the hour). */
function Gone() {
  return (
    <span className="absolute inset-0 grid place-items-center bg-fill-1 text-ink-3">
      <ImageOff aria-hidden className="size-[26%]" strokeWidth={1.5} />
    </span>
  )
}

// ── Pages ───────────────────────────────────────────────────────────────────

/** How wide a page is drawn before it's shrunk to the tile: about a phone's. */
const PAGE = 400

const readScheme = () =>
  getComputedStyle(document.documentElement).colorScheme === 'dark' ? ('dark' as const) : ('light' as const)

/** The app's light or dark, as it changes (the system's, or the one Appearance forces). */
function useScheme() {
  const [scheme, setScheme] = useState(readScheme)
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)')
    // Once the page's own tokens have flipped.
    const update = () => requestAnimationFrame(() => setScheme(readScheme()))
    media.addEventListener('change', update)
    window.addEventListener(THEME_EVENT, update)
    return () => {
      media.removeEventListener('change', update)
      window.removeEventListener(THEME_EVENT, update)
    }
  }, [])
  return scheme
}

function PageFace({ thing }: { thing: Thing }) {
  const [ref, near] = useNear<HTMLSpanElement>()
  const { file, failed } = useWords(thing, near)
  const scheme = useScheme()
  const [scale, setScale] = useState(0)
  const [drawn, setDrawn] = useState<string>()
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setScale(el.clientWidth / PAGE))
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  // Themed like the app around it (its agent's colour included), as it'd be in
  // the chat; drawn again when that turns light or dark.
  const blank = !!file && (file.binary || !file.text.trim())
  const [doc, setDoc] = useState<string>()
  useLayoutEffect(() => {
    if (ref.current && file && !blank) setDoc(themedPage(file.text, ref.current))
  }, [ref, file, blank, scheme])
  // Not a page after all (or not there): its paper says what it is.
  if (failed || blank) return <PaperFace thing={thing} />
  return (
    <span ref={ref} className="absolute inset-0 overflow-hidden bg-bg">
      {drawn !== doc && <span aria-hidden className="media-skeleton absolute inset-0" />}
      {doc && scale > 0 && (
        // Scripts run (a chart draws itself), sealed off as in the chat: no origin, nothing to reach.
        <iframe
          title=""
          aria-hidden
          tabIndex={-1}
          sandbox="allow-scripts"
          srcDoc={doc}
          referrerPolicy="no-referrer"
          onLoad={() => setDrawn(doc)}
          className={cn(
            'pointer-events-none absolute top-0 left-0 origin-top-left border-0 transition-opacity duration-300',
            drawn === doc ? 'opacity-100' : 'opacity-0',
          )}
          style={{ width: PAGE, height: PAGE, transform: `scale(${scale})`, colorScheme: scheme }}
        />
      )}
    </span>
  )
}

// ── Paper ───────────────────────────────────────────────────────────────────

function PaperFace({ thing }: { thing: Thing }) {
  const [ref, near] = useNear<HTMLSpanElement>()
  const ext = extOf(thing.path)
  const { file } = useWords(thing, near && isTextFile(thing.path))
  const sketch = useMemo(() => (file && !file.binary ? sketchOf(file.text, ext) : undefined), [file, ext])
  const Glyph = fileGlyph(thing.path)
  return (
    <span ref={ref} className="absolute inset-0 grid place-items-center bg-fill-1">
      {/* A letter-sized sheet; what's on it is sized to it (cqw), so it reads the same small or large. */}
      <span className="@container relative flex aspect-[17/22] h-[78%] flex-col overflow-hidden rounded-[3px] bg-elevated shadow-[0_0.5px_1px_rgb(0_0_0/0.1),0_3px_10px_-3px_rgb(0_0_0/0.14)] ring-[0.5px] ring-line">
        {sketch ? (
          'table' in sketch ? (
            <Table rows={sketch.table} />
          ) : (
            <Lines lines={sketch.lines} mono={sketch.mono} />
          )
        ) : (
          <span className="grid flex-1 place-items-center pb-[14cqw] text-accent">
            <Glyph aria-hidden className="size-[36cqw]" strokeWidth={1.4} />
          </span>
        )}
        {ext && (
          <span className="absolute inset-x-0 bottom-0 bg-linear-to-t from-elevated from-55% to-transparent pt-[8cqw] pb-[5cqw] text-center text-[8.5cqw] leading-none font-semibold tracking-[0.04em] text-ink-3 uppercase">
            {ext}
          </span>
        )}
      </span>
    </span>
  )
}

function Lines({ lines, mono }: { lines: Line[]; mono?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        'block px-[9cqw] pt-[10cqw] text-[5.4cqw] leading-[1.5] text-ink-2 [overflow-wrap:anywhere]',
        mono && 'font-mono text-[4.8cqw]',
      )}
    >
      {lines.map((l, i) => (
        <span
          key={i}
          className={cn(
            'block min-h-[1.5em]',
            l.strong && 'mb-[1cqw] text-[7.5cqw] leading-[1.3] font-semibold text-ink',
          )}
        >
          {l.text}
        </span>
      ))}
    </span>
  )
}

function Table({ rows }: { rows: string[][] }) {
  const cols = Math.min(4, Math.max(...rows.map((r) => r.length)))
  return (
    <span
      aria-hidden
      className="grid content-start px-[6cqw] pt-[8cqw] text-[4.8cqw] leading-[1.7] text-ink-2 tabular-nums"
      style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
    >
      {rows.flatMap((row, i) =>
        Array.from({ length: cols }, (_, j) => (
          <span
            key={`${i}:${j}`}
            className={cn(
              'truncate px-[1.2cqw] shadow-[inset_0_-0.5px_0_var(--line)]',
              i === 0 && 'font-semibold text-ink shadow-[inset_0_-0.5px_0_var(--line-strong)]',
            )}
          >
            {row[j] ?? ''}
          </span>
        )),
      )}
    </span>
  )
}
