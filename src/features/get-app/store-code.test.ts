import { describe, expect, it } from 'vitest'
import { decodeQR } from 'qr/decode.js'
import jsQR from 'jsqr'
import { APP_STORE_LINKS } from '@shared/native-app'
import { HOLE, QUIET, layout, type Layout } from '@/features/anywhere/code-art'
import { STORE_HOLE, storeArt } from './store-code'

/** The code's modules as a picture, `px` pixels each, black on white with its quiet zone: what's left once the middle is cleared. */
function picture(l: Layout, px = 4) {
  const side = (l.n + QUIET * 2) * px
  const data = new Uint8ClampedArray(side * side * 4).fill(255)
  for (let y = 0; y < l.n; y++)
    for (let x = 0; x < l.n; x++) {
      if (!l.dark[y][x]) continue
      for (let dy = 0; dy < px; dy++)
        for (let dx = 0; dx < px; dx++) {
          const i = (((y + QUIET) * px + dy) * side + (x + QUIET) * px + dx) * 4
          data[i] = data[i + 1] = data[i + 2] = 0
        }
    }
  return { width: side, height: side, data }
}

describe('the code to the store', () => {
  for (const store of ['ios', 'android'] as const) {
    it(`reads as the ${store} link, its middle cleared`, () => {
      const art = storeArt(store)
      expect(art.version).toBe(5)
      expect(art.hole.w).toBeGreaterThanOrEqual(STORE_HOLE.w)
      const p = picture(art)
      expect(decodeQR(p)).toBe(APP_STORE_LINKS[store])
      expect(jsQR(p.data, p.width, p.height)?.data).toBe(APP_STORE_LINKS[store])
    })
  }

  it('clears no more of its code than Add a device clears of its own', () => {
    const own = layout(`MURMUR://ANYWHERE/${'K'.repeat(69)}/FRA`)
    const store = storeArt('ios')
    const share = (l: Layout) => (l.hole.w * l.hole.h) / (l.n * l.n)
    expect(own.hole.w).toBeGreaterThanOrEqual(HOLE.w)
    expect(share(store)).toBeLessThanOrEqual(share(own) * 1.05)
  })
})
