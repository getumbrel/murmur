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

type Handle = { read: Reader; dispose: () => void }

let made: Promise<Handle> | undefined
let refs = 0

/**
 * Acquires the shared reader (starting its worker on first use). Pair each
 * resolved call with `release()` so the worker terminates and the scratch
 * canvas frees its backing store once no scanner is mounted.
 */
export async function reader(): Promise<Reader> {
  refs += 1
  const mine = (made ??= make(() => {
    if (made === mine) made = undefined
  }).catch((e) => {
    if (made === mine) made = undefined
    throw e
  }))
  try {
    const handle = await mine
    return handle.read
  } catch (e) {
    refs = Math.max(0, refs - 1)
    throw e
  }
}

/** Releases one holder of the shared reader, tearing down the worker and canvas when the last leaves. */
export function release() {
  refs = Math.max(0, refs - 1)
  if (refs > 0 || !made) return
  const current = made
  made = undefined
  void current.then((handle) => handle.dispose(), () => {})
}

async function make(onReset: () => void): Promise<Handle> {
  const worker = new Worker(new URL('./read-worker.ts', import.meta.url), { type: 'module' })
  const waiting = new Map<number, { resolve: (answer: Answer) => void; reject: (error: Error) => void }>()
  let dead: Error | null = null
  let next = 0
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) {
    worker.terminate()
    throw new Error('No canvas to read the picture with')
  }

  const teardown = (error: Error) => {
    if (dead) return
    dead = error
    for (const pending of waiting.values()) pending.reject(error)
    waiting.clear()
    worker.terminate()
    canvas.width = 0
    canvas.height = 0
    onReset()
  }

  worker.onmessage = ({ data }: MessageEvent<Answer>) => {
    const pending = waiting.get(data.id)
    if (!pending) return
    waiting.delete(data.id)
    pending.resolve(data)
  }
  worker.onerror = () => teardown(new Error('Code reader failed'))
  worker.onmessageerror = () => teardown(new Error('Code reader message failed'))

  const read: Reader = async (video, region) => {
    if (dead) throw dead
    const width = Math.max(0, region.width)
    const height = Math.max(0, region.height)
    if (!video.videoWidth || !width || !height) return undefined
    const scale = Math.min(region.zoom, MOST / Math.max(width, height))
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(video, region.x, region.y, width, height, 0, 0, canvas.width, canvas.height)
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height)
    const id = ++next
    const answer = await new Promise<Answer>((resolve, reject) => {
      waiting.set(id, { resolve, reject })
      try {
        worker.postMessage({ id, width: image.width, height: image.height, data: image.data } satisfies Ask, [image.data.buffer])
      } catch (e) {
        waiting.delete(id)
        reject(e instanceof Error ? e : new Error('Code reader post failed'))
      }
    })
    if (!answer.text) return undefined
    const corners = (answer.corners ?? []).map((p) => ({ x: region.x + p.x / scale, y: region.y + p.y / scale }))
    return { text: answer.text, corners }
  }

  return {
    read,
    dispose: () => teardown(new Error('Code reader stopped')),
  }
}
