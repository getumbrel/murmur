import { createRef, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { decodeQR } from 'qr/decode.js'
import { MurmurMark } from '@/ui/brand'
import { storeArt } from '@/features/get-app/store-code'
import { QrCode } from '@/features/telegram/qr-code'
import { layout } from './code-art'
import { createFlight } from './flight'
import { CodeTile } from './flock-code'
import '../../styles.css'

// The page scan-gate.test.ts opens: Murmur's codes as their own screens draw
// them, what a camera makes of a picture of one, the reader in Murmur's own
// app (`qr`, as features/native/decode.ts uses it), and the flock that lands
// Add a device's code and lifts it off again.

const agent = { id: 'atlas', hue: 278 }
const letters = (seed: string) => seed.repeat(69).slice(0, 69)
const device = (seed: string) => layout(`MURMUR://ANYWHERE/${letters(seed)}/FRA`)
const [first, second] = [device('KBZHQ4EA7XWPM2RDL5NCUV3TSGYJ6OIF'), device('R3M7NXQ2WLE5HDK4PCVZT6SJYOG2IBUA')]
/** As WhatsApp's own: a reference and three keys. */
const whatsapp = `2@${letters('q7Zt+W/1xKf').repeat(2)},${[1, 2, 3].map((n) => `${n}Vb8+yJ0/uRk`.repeat(4).slice(0, 43) + '=').join(',')}`
const telegram = 'https://t.me/HermesSetupBot?start=5Zk1vQ8xJm2pLr7T'

/** What each code says, and how it's drawn. */
const codes: Record<string, [string, ReactNode]> = {
  'Add a device': [first.text, <CodeTile art={first} size={236} />],
  'Add a device, on a phone': [first.text, <CodeTile art={first} size={204} />],
  'Murmur for iPhone': [storeArt('ios').text, <CodeTile art={storeArt('ios')} size={236} />],
  'Murmur for Android': [storeArt('android').text, <CodeTile art={storeArt('android')} size={236} />],
  Telegram: [telegram, <QrCode value={telegram} size={212} agent={agent} buddy={34} />],
  WhatsApp: [whatsapp, <QrCode value={whatsapp} size={256} agent={agent} buddy={34} />],
}

const root = createRoot(document.getElementById('root')!)
const draw = (node: ReactNode) => flushSync(() => root.render(node))

/** What a camera makes of a code: how many pixels each of its dots gets, how soft and how faint it is, how hard it's squeezed. */
export type View = { px: number; blur?: number; contrast?: number; jpeg?: number }

const load = async (src: string) => {
  const image = new Image()
  image.src = src
  await image.decode()
  return image
}
const picture = (from: HTMLImageElement | HTMLCanvasElement, scale: number, filter = 'none') => {
  const canvas = document.createElement('canvas')
  canvas.width = from.width * scale
  canvas.height = from.height * scale
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  ctx.filter = filter
  ctx.drawImage(from, 0, 0, canvas.width, canvas.height)
  return canvas
}

/** Reads a screenshot of a code, seen that way: as it is, then doubled. */
async function read(code: string, png: string, { px, blur = 0, contrast = 1, jpeg }: View) {
  const svg = document.querySelector<SVGSVGElement>(`[data-code="${code}"] svg`)!
  const dot = (svg.clientWidth / svg.viewBox.baseVal.width) * devicePixelRatio
  let seen = picture(await load('data:image/png;base64,' + png), px / dot, `blur(${blur * px}px) contrast(${contrast})`)
  if (jpeg) seen = picture(await load(seen.toDataURL('image/jpeg', jpeg)), 1)
  for (const zoom of [1, 2]) {
    const pixels = picture(seen, zoom).getContext('2d')!.getImageData(0, 0, seen.width * zoom, seen.height * zoom)
    try {
      return decodeQR(pixels)
    } catch {
      // Not this way.
    }
  }
}

// Every frame of the flock's comes through here, to slow it down and to see what one costs.
let slow = 1
let spent: number[] = []
const nextFrame = window.requestAnimationFrame.bind(window)
window.requestAnimationFrame = (run) =>
  nextFrame((now) => {
    const began = performance.now()
    run(now / slow)
    spent.push(performance.now() - began)
  })

const flight = createFlight()
const parts = { tile: createRef<HTMLDivElement>(), ink: createRef<SVGSVGElement>(), paper: createRef<HTMLDivElement>(), mark: createRef<HTMLDivElement>(), big: createRef<HTMLDivElement>() }
const tile = (art = first) => (
  <div data-code="flock" className="w-fit p-10">
    <CodeTile ref={parts.tile} inkRef={parts.ink} paperRef={parts.paper} markRef={parts.mark} art={art} size={236} />
    <div ref={parts.big} className="w-fit opacity-0">
      <MurmurMark size={64} label="" />
    </div>
  </div>
)

const gate = {
  /** Draws every code and gives what each one says. Tilted: only Add a device's, which this reader is for (a phone's own camera reads the others). */
  show(theme: string, tilted: boolean) {
    document.documentElement.dataset.theme = theme
    const shown = Object.entries(codes).filter(([name]) => !tilted || name.startsWith('Add a device'))
    draw(
      shown.map(([name, [, code]]) => (
        <div key={name} data-code={name} className="w-fit p-10">
          <div style={{ transform: tilted ? 'perspective(700px) rotateX(24deg) rotateY(-20deg)' : undefined }}>{code}</div>
        </div>
      )),
    )
    return shown.map(([name, [text]]) => ({ name, text }))
  },
  read,
  /** Lands a code as the sheet does, from the middle. */
  land() {
    draw(tile())
    flight.land(parts.tile.current!, first, { ink: parts.ink.current!, mark: parts.mark.current })
  },
  /** A new code takes a run-out one's seats, this many times slower than it does in the app. Gives what the new one says. */
  renew(slower: number) {
    slow = slower
    draw(tile())
    draw(tile(second))
    flight.reseat(parts.tile.current!, first, second, { ink: parts.ink.current!, mark: parts.mark.current })
    return second.text
  },
  /** Lifts the code off into the larger mark. Gives the beats it went through and the script a frame took, in ms. */
  async lift() {
    draw(tile())
    slow = 1
    spent = []
    const beats: string[] = []
    await new Promise<void>((done) =>
      flight.lift(parts.tile.current!, first, {
        ink: parts.ink.current!,
        paper: parts.paper.current!,
        small: parts.mark.current,
        mark: () => parts.big.current,
        onBeat: (beat) => {
          beats.push(beat)
          if (beat === 'landed') setTimeout(done, 300)
        },
      }),
    )
    return { beats, cost: spent.reduce((a, b) => a + b, 0) / spent.length }
  },
  flying: () => flight.flying,
}
export type Gate = typeof gate
Object.assign(window, { gate })
