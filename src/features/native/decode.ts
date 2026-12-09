import type { Answer, Ask } from './read-worker'

// Reading codes out of the camera's picture, for the scanning screen: one
// reader, Murmur's own, the same on every device. It comes in with the screen,
// and only then: `qr` (paulmillr/qr, MIT), about 17 kB gzipped, plain script in
// a worker of its own, nothing fetched from the network and no wasm. (Not the
// web view's own BarcodeDetector: Android's says it reads these codes and then
// never does.) The picture never leaves the device and nothing of it is kept.
//
// Murmur's code holds a lot (45 dots across; 61 for the older, lowercase form), so the reader looks where the
// person is pointing: mostly the window in the middle of the screen, at the
// camera's full sharpness and sometimes doubled, so a code held at arm's
// length still has enough of each dot to read; now and then the whole
// picture, for a code that isn't in the window.

/** A code in the picture: what it says, and its four corners in the video's own pixels (clockwise from top-left). */
export type Seen = { text: string; corners: { x: number; y: number }[] }

/** Part of the video's picture, in its own pixels, and how much to enlarge it before reading. */
export type Region = { x: number; y: number; width: number; height: number; zoom: number }

/** Reads whatever code is in that part of the video's current frame: none, or the one it sees. */
export type Reader = (video: HTMLVideoElement, region: Region) => Promise<Seen | undefined>

/** The most pixels a side is read at: enough for a code across a desk, and still a few milliseconds a frame. */
const MOST = 1920

let made: Promise<Reader> | undefined

/** The reader, made once, loaded now. */
export function reader(): Promise<Reader> {
  made ??= make().catch((e) => {
    made = undefined
    throw e
  })
  return made
}

async function make(): Promise<Reader> {
  const worker = new Worker(new URL('./read-worker.ts', import.meta.url), { type: 'module' })
  const waiting = new Map<number, (answer: Answer) => void>()
  worker.onmessage = ({ data }: MessageEvent<Answer>) => {
    waiting.get(data.id)?.(data)
    waiting.delete(data.id)
  }
  let next = 0
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('No canvas to read the picture with')

  return async (video, region) => {
    if (!video.videoWidth || !region.width || !region.height) return undefined
    const scale = Math.min(region.zoom, MOST / Math.max(region.width, region.height))
    canvas.width = Math.round(region.width * scale)
    canvas.height = Math.round(region.height * scale)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(video, region.x, region.y, region.width, region.height, 0, 0, canvas.width, canvas.height)
    const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    const id = ++next
    const answer = await new Promise<Answer>((resolve) => {
      waiting.set(id, resolve)
      worker.postMessage({ id, width, height, data } satisfies Ask, [data.buffer])
    })
    if (!answer.text) return undefined
    const corners = (answer.corners ?? []).map((p) => ({ x: region.x + p.x / scale, y: region.y + p.y / scale }))
    return { text: answer.text, corners }
  }
}
