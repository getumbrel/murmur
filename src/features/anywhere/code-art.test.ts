import { describe, expect, it } from 'vitest'
import { encode } from 'uqr'
import { seeded } from '@/lib/flock'
import { HOLE, landingOrder, layout, lettersOf, liftOrder } from './code-art'
import { WATCH_FAST_MS, WATCH_MS, momentFor, typedForm, watchEvery } from './moment'

const L = 'kbzhq4ea7xwpm2rdl5ncuv3tsgyj6oifb7k2lqmxe4hd5ruapnw3cvzt6sjyog2ib4kxf'
const CODE = `MURMUR://ANYWHERE/${L.toUpperCase()}/FRA`

describe('the code’s plan', () => {
  const art = layout(CODE)

  it('is a standard code, in one alphanumeric segment, small', () => {
    // 91 characters, all capitals: version 7 at the highest error correction, 45 modules across (the old form needed 61).
    expect(CODE).toMatch(/^[0-9A-Z $%*+\-./:]+$/)
    expect(art.version).toBe(7)
    expect(art.n).toBe(45)
    expect(encode(`murmur://anywhere/${L}?r=${encodeURIComponent('https://murmur-relay-fra.umbrel.com/')}`, { ecc: 'H' }).version).toBe(11)
  })

  it('draws exactly the code’s dark modules, less the middle', () => {
    const qr = encode(CODE, { ecc: 'H', border: 0 })
    const { x, y, w, h } = art.hole
    expect(w).toBeGreaterThanOrEqual(HOLE.w)
    expect(h).toBeGreaterThanOrEqual(HOLE.h)
    // Centred, and clear of the finder patterns.
    expect(x * 2 + w).toBe(art.n)
    expect(y * 2 + h).toBe(art.n)
    expect(x).toBeGreaterThan(8)
    for (let r = 0; r < art.n; r++)
      for (let c = 0; c < art.n; c++) {
        const inHole = c >= x && c < x + w && r >= y && r < y + h
        expect(art.dark[r][c]).toBe(qr.data[r][c] && !inHole)
      }
    expect(art.modules.length).toBe(art.dark.flat().filter(Boolean).length)
    expect(art.modules.filter((m) => m.finder >= 0)).toHaveLength(3 * 33)
  })

  it('joins only two dark modules, never into a light one', () => {
    // Every join is a rectangle from one module's middle to the next one's: both ends must be dark.
    const joins = [...art.ink.matchAll(/M([\d.]+) ([\d.]+)h1v([\d.]+)h-1z|M([\d.]+) ([\d.]+)h([\d.]+)v1h-[\d.]+z/g)]
    expect(joins.length).toBeGreaterThan(100)
    for (const j of joins) {
      if (j[1] !== undefined && j[3] !== '1') {
        // Across: from (x + 0.5) to (x + 1.5).
        const x = +j[1] - 0.5
        const y = Math.floor(+j[2])
        expect(art.dark[y][x] && art.dark[y][x + 1]).toBe(true)
      } else if (j[4] !== undefined && j[6] !== '1') {
        const x = Math.floor(+j[4])
        const y = +j[5] - 0.5
        expect(art.dark[y][x] && art.dark[y + 1][x]).toBe(true)
      } else {
        // Four in a square.
        const x = +(j[1] ?? j[4]) - 0.5
        const y = +(j[2] ?? j[5]) - 0.5
        expect(art.dark[y][x] && art.dark[y][x + 1] && art.dark[y + 1][x] && art.dark[y + 1][x + 1]).toBe(true)
      }
    }
  })

  it('is seeded from the code’s letters, whatever their case', () => {
    expect(lettersOf(CODE)).toBe(L)
    expect(layout(CODE.toLowerCase()).seed).toBe(art.seed)
    expect(layout(`MURMUR://ANYWHERE/${'A'.repeat(69)}/FRA`).seed).not.toBe(art.seed)
  })

  it('plans the same choreography every time for the same code', () => {
    expect(landingOrder(art, seeded(art.seed))).toEqual(landingOrder(layout(CODE), seeded(art.seed)))
    expect(liftOrder(art, seeded(art.seed))).toEqual(liftOrder(layout(CODE), seeded(art.seed)))
    const landing = landingOrder(art, seeded(art.seed))
    // The finder patterns land first, and lift off last.
    const finders = art.modules.map((m, i) => [m.finder, landing[i]] as const)
    expect(Math.max(...finders.filter(([f]) => f >= 0).map(([, t]) => t))).toBeLessThan(Math.min(...finders.filter(([f]) => f < 0).map(([, t]) => t)))
    const lift = liftOrder(art, seeded(art.seed))
    const lifts = art.modules.map((m, i) => [m.finder, lift[i]] as const)
    expect(Math.min(...lifts.filter(([f]) => f >= 0).map(([, t]) => t))).toBeGreaterThan(0.8)
    for (const t of [...landing, ...lift]) expect(t >= 0 && t <= 1.06).toBe(true)
  })
})

describe('looking for the device', () => {
  it('looks every half second while a live code is on screen and the page is in front', () => {
    expect(watchEvery({ live: true, visible: true })).toBe(WATCH_FAST_MS)
    expect(WATCH_FAST_MS).toBe(500)
    expect(watchEvery({ live: true, visible: false })).toBe(WATCH_MS)
    expect(watchEvery({ live: false, visible: true })).toBe(WATCH_MS)
  })

  it('plays the moment in full, shorter when it happened while away, still under reduced motion', () => {
    expect(momentFor({ reduced: false, missed: false })).toBe('full')
    expect(momentFor({ reduced: false, missed: true })).toBe('short')
    expect(momentFor({ reduced: true, missed: true })).toBe('still')
    expect(momentFor({ reduced: true, missed: false })).toBe('still')
  })

  it('copies and opens the code in lowercase, the way people have seen it', () => {
    expect(typedForm(CODE)).toBe(CODE.toLowerCase())
    const custom = `murmur://anywhere/${L}?r=${encodeURIComponent('https://Relay.example/')}`
    expect(typedForm(custom)).toBe(custom)
  })
})
