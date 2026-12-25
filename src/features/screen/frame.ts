// The picture kept of an agent's browser (state/browser-frames.ts): what it's
// named, and how it's cut from a still of the screen.

import { longHash } from '@shared/hash.ts'

type Size = { w: number; h: number }

/**
 * An id as Murmur's server takes one. Hermes's own are fine as they are; one
 * that isn't (a model's own call id can be anything) is named by its hash.
 */
export function frameId(id: string) {
  if (/^[A-Za-z0-9_-]{1,64}$/.test(id)) return id
  return `h_${longHash(id).map((half) => half.toString(16).padStart(8, '0')).join('')}`
}

/**
 * How a still of a screen `size` big is cut down to its page (what's between
 * `bars`, in the screen's own pixels), at most `width` wide.
 */
export function pageCut(natural: Size, size: Size, bars: { top: number; bottom: number }, width: number) {
  const k = natural.w / size.w
  const top = Math.round(bars.top * k)
  const height = Math.max(1, natural.h - Math.round((bars.top + bars.bottom) * k))
  const w = Math.min(width, natural.w)
  return { top, height, w, h: Math.max(1, Math.round((height * w) / natural.w)) }
}
