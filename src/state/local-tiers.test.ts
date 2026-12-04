import { describe, expect, it } from 'vitest'
import { formatSize, held, need, offersFor, PICKS, readsSlowly, stagedId, startWindow, type Hardware } from './local-tiers'

const GB = 1e9

/** CPU or integrated graphics, as Hermes reports it: 80% of what's free is usable. Umbrel's image unless said. */
const cpu = (free: number, total = 16, narrows = true): Hardware => ({
  uma: true,
  vramUsable: Math.min(free, total) * GB * 0.8,
  ramAvailable: free * GB,
  ramTotal: total * GB,
  gpuName: null,
  narrows,
})
/** The same on Hermes's own releases, which plan the window from all the RAM there is. */
const stock = (free: number, total = 16) => cpu(free, total, false)
/** Apple silicon: unified memory, and Hermes's Metal engine. */
const mac = (free: number, total = 16): Hardware => ({ ...stock(free, total), backend: 'metal' })

const ids = (hw: Hardware, vetoed?: Set<string>) => offersFor(hw, vetoed).offers.map((o) => o.pick.id)

describe('what fits', () => {
  it('prices a pick the way Hermes does: weights, 64K of q8 KV, recurrent state, overhead', () => {
    const pick = PICKS.find((p) => p.id === 'qwen3.5-4b')!
    expect(need(pick)).toBe(2_740_937_888 + 32768 * 65536 * (34 / 64) + 24 * 4 * 2 ** 20 + 1.5 * 2 ** 30)
  })

  it('keeps the table in order of rank, one line at a time getting bigger', () => {
    const ranks = PICKS.map((p) => p.rank)
    expect([...ranks].sort((a, b) => a - b)).toEqual(ranks)
    for (const line of new Set(PICKS.map((p) => p.line))) {
      const sizes = PICKS.filter((p) => p.line === line).map((p) => p.bytes)
      expect([...sizes].sort((a, b) => a - b)).toEqual(sizes)
    }
  })
})

describe('the window Hermes starts at, in RAM', () => {
  const pick = (id: string) => PICKS.find((p) => p.id === id)!

  it('narrows to what’s free, never below 64K, as Umbrel’s Hermes image does', () => {
    expect(startWindow(pick('qwen3.5-4b'), cpu(3))).toBe(64 * 1024)
    expect(startWindow(pick('qwen3.5-4b'), cpu(8))).toBe(64 * 1024)
    expect(startWindow(pick('qwen3.5-9b'), cpu(3))).toBe(64 * 1024)
  })

  it('on Hermes’s own releases, is planned from all the RAM, however little is free', () => {
    expect(startWindow(pick('qwen3.5-4b'), stock(3))).toBe(256 * 1024)
    expect(startWindow(pick('qwen3.5-9b'), stock(3))).toBe(144 * 1024)
    expect(startWindow(pick('qwen3.5-4b'), stock(3, 8))).toBe(64 * 1024)
  })

  it('climbs to the model’s own 256K when there’s room', () => {
    expect(startWindow(pick('qwen3.5-4b'), cpu(30, 32))).toBe(256 * 1024)
  })

  it('holds the weights, the whole q8 window and llama.cpp’s buffers', () => {
    const fourB = pick('qwen3.5-4b')
    expect(held(fourB, cpu(3))).toBe(
      fourB.weights + fourB.kvPerToken * 65536 * (34 / 64) + fourB.recurrentLayers * 4 * 2 ** 20 + 0.8 * GB,
    )
    expect(held(fourB, cpu(3)) / GB).toBeCloseTo(4.78, 2)
  })
})

describe('what to offer', () => {
  it('a busy 16 GB Umbrel with 4 GB free or less: nothing, since even the 4B needs about 4.8', () => {
    expect(offersFor(cpu(3))).toEqual({ offers: [], tight: null })
    expect(offersFor(cpu(4))).toEqual({ offers: [], tight: null })
  })

  it('a 16 GB Umbrel with 5 GB free: the 4B, and says it’s tight', () => {
    const { offers, tight } = offersFor(cpu(5))
    expect(offers.map((o) => o.pick.id)).toEqual(['qwen3.5-4b'])
    expect(offers[0]).toMatchObject({ recommended: true, fits: false, speed: 'Steady' })
    expect(tight).toEqual({ free: 5 * GB })
  })

  it('a 16 GB Umbrel with room: the 4B', () => {
    expect(ids(cpu(6))).toEqual(['qwen3.5-4b'])
    expect(ids(cpu(8))).toEqual(['qwen3.5-4b'])
    expect(offersFor(cpu(8)).tight).toBeNull()
  })

  it('an 8 GB machine with 6 free: the 4B', () => {
    expect(ids(cpu(6, 8))).toEqual(['qwen3.5-4b'])
  })

  it('plenty free on an Umbrel: still the 4B, with the 9B as the slow step up', () => {
    // An Intel N150 reads about 25 tokens a second with the 4B, half that with the 9B: the
    // ~13K an agent starts with take minutes either way, twice as many with the 9B.
    expect(offersFor(cpu(12)).offers.map((o) => [o.pick.id, o.speed])).toEqual([
      ['qwen3.5-4b', 'Steady'],
      ['qwen3.5-9b-q6', 'Slow'],
    ])
    // With 24 GB free on 32 GB, the 27B fits only in its smaller 3-bit build, offered as the slow step up.
    expect(offersFor(cpu(24, 32)).offers.map((o) => [o.pick.id, o.speed])).toEqual([
      ['qwen3.5-4b', 'Steady'],
      ['qwen3.8-27b-q3', 'Slow'],
    ])
  })

  it('plenty free on a Mac: the 9B, never a slow 27B first', () => {
    expect(ids(mac(12))).toEqual(['qwen3.5-9b-q6', 'qwen3.5-4b'])
    expect(offersFor(mac(30, 32)).offers.map((o) => [o.pick.id, o.speed])).toEqual([
      ['qwen3.5-9b-q6', 'Steady'],
      ['qwen3.8-27b', 'Slow'],
    ])
  })

  it('knows a slow reader by its engine, and Umbrel’s image before there is one', () => {
    expect(readsSlowly(cpu(8))).toBe(true)
    expect(readsSlowly({ ...cpu(8), backend: 'vulkan' })).toBe(true)
    expect(readsSlowly({ ...stock(8), backend: 'cpu' })).toBe(true)
    expect(readsSlowly(mac(8))).toBe(false)
    // Hermes's own release before its engine is in: a Mac as likely as not, so no.
    expect(readsSlowly(stock(8))).toBe(false)
    expect(readsSlowly({ ...cpu(8), uma: false, gpuName: 'NVIDIA GeForce RTX 4090' })).toBe(false)
  })

  it('a 16 GB machine on Hermes’s own release: room for the window it plans from all 16, or nothing', () => {
    // The 4B starts at 256K there and holds about 8.2 GB, where Umbrel’s image starts it at 64K.
    expect(offersFor(stock(8))).toEqual({ offers: [], tight: null })
    expect(ids(cpu(8))).toEqual(['qwen3.5-4b'])
    expect(offersFor(stock(10))).toMatchObject({ offers: [{ pick: { id: 'qwen3.5-4b' }, fits: false }], tight: { free: 10 * GB } })
    expect(ids(stock(12))).toEqual(['qwen3.5-9b-q6', 'qwen3.5-4b'])
  })

  it('a big machine without a graphics card: the 35B mixture of experts, quick for its size', () => {
    expect(offersFor(mac(64, 64)).offers.map((o) => [o.pick.id, o.speed])).toEqual([
      ['qwen3.6-35b-a3b', 'Fast'],
      ['qwen3.8-27b-q8', 'Slow'],
    ])
    expect(offersFor(cpu(64, 64)).offers.map((o) => [o.pick.id, o.speed])).toEqual([
      ['qwen3.6-35b-a3b', 'Steady'],
      ['qwen3.8-27b-q8', 'Slow'],
    ])
  })

  it('a graphics card: the best that fits on it', () => {
    const card = (vram: number, free: number): Hardware => ({
      uma: false,
      vramUsable: vram * GB,
      ramAvailable: free * GB,
      ramTotal: 64 * GB,
      gpuName: 'NVIDIA GeForce RTX 4090',
    })
    expect(offersFor(card(21.8, 32)).offers.map((o) => [o.pick.id, o.speed])).toEqual([
      ['qwen3.8-27b-q3', 'Fast'],
      ['qwen3.6-35b-a3b', 'Fast'],
    ])
    expect(ids(card(40, 32))).toEqual(['qwen3.8-27b-q8', 'qwen3.6-35b-a3b'])
  })

  it('a graphics card too small for a model: its smaller copy, which leaves less of itself to the CPU', () => {
    const card = (vram: number): Hardware => ({
      uma: false,
      vramUsable: vram * GB,
      ramAvailable: 12 * GB,
      ramTotal: 32 * GB,
      gpuName: 'NVIDIA RTX 2000 Ada Generation Laptop GPU',
    })
    // 8 GB: neither copy of the 9B fits on the card, and the finer one spills about twice as much.
    expect(offersFor(card(7.2)).offers.map((o) => [o.pick.id, o.speed])).toEqual([
      ['qwen3.5-9b', 'Steady'],
      ['qwen3.8-27b-q3', 'Slow'],
    ])
    // 10 GB: the smaller copy fits on the card, so it runs at the card's speed.
    expect(offersFor(card(9.2)).offers[0]).toMatchObject({ pick: { id: 'qwen3.5-9b' }, speed: 'Fastest' })
    // 12 GB: the finer copy fits on the card too.
    expect(offersFor(card(11)).offers[0]).toMatchObject({ pick: { id: 'qwen3.5-9b-q6' }, speed: 'Fastest' })
  })

  it('leaves out what Hermes’s catalog says can’t run here', () => {
    expect(ids(mac(64, 64), new Set(['qwen3.6-35b-a3b']))).toEqual(['qwen3.5-9b-q6', 'qwen3.8-27b-q8'])
  })
})

describe('words', () => {
  it('sizes and file names', () => {
    expect(formatSize(2_740_937_888)).toBe('2.7 GB')
    expect(formatSize(13_146_393_504)).toBe('13 GB')
    expect(formatSize(532_517_120)).toBe('533 MB')
    expect(stagedId('Qwen3.5-4B-Q4_K_M.gguf')).toBe('Qwen3.5-4B-Q4_K_M')
  })
})
