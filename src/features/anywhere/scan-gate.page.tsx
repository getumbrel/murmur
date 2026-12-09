import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { encode } from 'uqr'
import { decodeQR } from 'qr/decode.js'
import jsQR from 'jsqr'
import { BinaryBitmap, DecodeHintType, HybridBinarizer, MultiFormatReader, RGBLuminanceSource } from '@zxing/library'
import { MurmurMark } from '@/ui/brand'
import { QrCode } from '@/features/telegram/qr-code'
import { QUIET, layout } from './code-art'
import { CodeTile } from './flock-code'
import { createFlight } from './flight'

// The scan gate's page (scan-gate.test.ts bundles it and opens it in headless
// Chromium): the real drawing, today's drawing before it, and a plain black-on-
// white code of the same content, mounted one at a time; ways to spoil a
// picture of them the way a camera does; and the three readers, the app's own
// (`qr`, as features/native/decode.ts reads) first.

export type Kind = 'new' | 'old' | 'plain'
/** `px`: pixels per module; `far`: pixels per CSS pixel of the page (the same distance for every drawing, whatever its modules). */
export type Spoil = { name: string; px?: number; far?: number; blur?: number; contrast?: number; jpeg?: number; tilt?: boolean }
export type Read = { qr?: string; jsqr?: string; zxing?: string }

let root: Root | null = null
const host = () => document.getElementById('root')!

/** Puts one drawing on the page and answers how many device pixels a module is. */
function mount({ kind, text, size, theme, tilt, art }: { kind: Kind; text: string; size: number; theme: 'light' | 'dark'; tilt?: boolean; art?: Parameters<typeof layout>[1] }) {
  document.documentElement.dataset.theme = theme
  document.body.style.background = theme === 'dark' ? '#1c1b1f' : '#ffffff'
  root?.unmount()
  root = createRoot(host())
  host().style.transform = tilt ? 'perspective(700px) rotateX(24deg) rotateY(-20deg)' : ''
  const n = encode(text, { ecc: 'H', border: 0 }).size
  flushSync(() =>
    root!.render(
      kind === 'new' ? (
        <CodeTile art={layout(text, art)} size={size} />
      ) : kind === 'old' ? (
        <QrCode
          value={text}
          size={size}
          hue={278}
          quiet={4}
          center={
            <span className="flex items-center justify-center rounded-[22%] bg-white p-[3px]">
              <MurmurMark variant="glyph" size={34} still label="" />
            </span>
          }
        />
      ) : (
        <Plain text={text} size={size} />
      ),
    ),
  )
  return { module: (size / (n + QUIET * 2)) * devicePixelRatio, n }
}

/** A plain code: black squares on white, four modules of margin, nothing else. */
function Plain({ text, size }: { text: string; size: number }) {
  const qr = encode(text, { ecc: 'H', border: 0 })
  let d = ''
  qr.data.forEach((row, y) => row.forEach((on, x) => on && (d += `M${x} ${y}h1v1h-1z`)))
  const units = qr.size + QUIET * 2
  return (
    <svg viewBox={`${-QUIET} ${-QUIET} ${units} ${units}`} width={size} height={size} style={{ display: 'block', background: '#fff' }} shapeRendering="crispEdges">
      <path d={d} fill="#000" />
    </svg>
  )
}

/** Holds every animation on the page (the buddies' blinks and glances, the halo) at `ms` in. */
function at(ms: number) {
  for (const a of document.getAnimations()) {
    a.pause()
    a.currentTime = ms
  }
}

const load = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = reject
    img.src = src
  })

/** A picture (a PNG screenshot) spoiled one way, then read by all three. */
async function read(png: string, spoil: Spoil, module: number): Promise<Read> {
  const img = await load(png)
  let scale = spoil.px ? spoil.px / module : spoil.far ? spoil.far / devicePixelRatio : 1
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(img.width * scale))
  c.height = Math.max(1, Math.round(img.height * scale))
  scale = c.width / img.width
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  const filters = []
  if (spoil.blur) filters.push(`blur(${(spoil.blur * module * scale).toFixed(2)}px)`)
  if (spoil.contrast) filters.push(`contrast(${spoil.contrast})`)
  ctx.filter = filters.join(' ') || 'none'
  ctx.fillStyle = '#808080'
  ctx.drawImage(img, 0, 0, c.width, c.height)
  let source: CanvasImageSource = c
  if (spoil.jpeg) source = await load(c.toDataURL('image/jpeg', spoil.jpeg))
  const out = document.createElement('canvas')
  out.width = c.width
  out.height = c.height
  const octx = out.getContext('2d', { willReadFrequently: true })!
  octx.drawImage(source, 0, 0)
  const image = octx.getImageData(0, 0, out.width, out.height)
  return { qr: app(out), jsqr: jsqr(image), zxing: zxing(image) }
}

/** The app's own reader, as decode.ts uses it: the picture as it is, then doubled. */
function app(c: HTMLCanvasElement) {
  for (const zoom of [1, 2]) {
    const z = document.createElement('canvas')
    z.width = c.width * zoom
    z.height = c.height * zoom
    const ctx = z.getContext('2d', { willReadFrequently: true })!
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(c, 0, 0, z.width, z.height)
    try {
      return decodeQR(ctx.getImageData(0, 0, z.width, z.height))
    } catch {
      // not this way
    }
  }
  return undefined
}
const jsqr = (image: ImageData) => jsQR(image.data, image.width, image.height, { inversionAttempts: 'dontInvert' })?.data || undefined
function zxing(image: ImageData) {
  const lum = new Uint8ClampedArray(image.width * image.height)
  for (let i = 0; i < lum.length; i++) lum[i] = (image.data[i * 4] * 0.299 + image.data[i * 4 + 1] * 0.587 + image.data[i * 4 + 2] * 0.114) | 0
  const reader = new MultiFormatReader()
  reader.setHints(new Map([[DecodeHintType.TRY_HARDER, true]]))
  try {
    return reader.decode(new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(lum, image.width, image.height)))).getText()
  } catch {
    return undefined
  }
}

// ── The flock, for the motion checks ──

const flight = createFlight()
/** Lands a code as the sheet does (from the middle, no birds wheeling first), or a new code in an old one's seats. */
function land({ text, from, size, theme }: { text: string; from?: string; size: number; theme: 'light' | 'dark' }) {
  mount({ kind: 'new', text: from ?? text, size, theme })
  const tile = host().querySelector<HTMLElement>('.flock-code')!
  const ink = () => host().querySelector<SVGSVGElement>('.flock-code-ink')!
  const mark = () => host().querySelector<HTMLElement>('.flock-code-mark')
  return new Promise<void>((resolve) => {
    if (!from) return flight.land(tile, layout(text), { ink: ink(), mark: mark(), done: resolve })
    flushSync(() => root!.render(<CodeTile art={layout(text)} size={size} />))
    flight.reseat(tile, layout(from), layout(text), { ink: ink(), mark: mark(), done: resolve })
  })
}
/** The lift-off into a larger mark, to measure what a frame costs. */
function lift({ text, size, theme }: { text: string; size: number; theme: 'light' | 'dark' }) {
  mount({ kind: 'new', text, size, theme })
  const tile = host().querySelector<HTMLElement>('.flock-code')!
  const big = document.createElement('div')
  big.style.cssText = 'position:absolute;left:180px;top:420px;opacity:0'
  document.body.append(big)
  createRoot(big).render(<MurmurMark size={64} label="" />)
  const stats = flight.stats
  stats.frames = stats.total = stats.worst = 0
  return new Promise<{ frames: number; mean: number; worst: number }>((resolve) =>
    flight.lift(tile, layout(text), {
      ink: host().querySelector<SVGSVGElement>('.flock-code-ink')!,
      paper: host().querySelector<HTMLElement>('.flock-code-paper')!,
      small: host().querySelector<HTMLElement>('.flock-code-mark'),
      mark: () => big,
      onBeat: (beat) => {
        if (beat === 'landed') setTimeout(() => resolve({ frames: stats.frames, mean: stats.total / Math.max(1, stats.frames), worst: stats.worst }), 300)
      },
    }),
  )
}
const flying = () => !!document.querySelector('canvas[data-flight]')
/** Slows the flock's clock (1 is as it is). */
const pace = (v: number) => void (flight.pace = v)

Object.assign(window, { gate: { mount, at, read, land, lift, flying, pace } })
