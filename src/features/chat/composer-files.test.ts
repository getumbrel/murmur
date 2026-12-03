import { describe, expect, it } from 'vitest'
import { admit, type FileLimits } from './composer-files'

const file = (name: string, size: number, type = '') => new File([new Uint8Array(size)], name, { type })
const CHAT: FileLimits = { count: 10, each: 100, eachLabel: '100 B' }
const GROUP: FileLimits = {
  count: 4,
  each: 50,
  eachLabel: '50 B',
  total: { bytes: 80, label: '80 B', photo: 10 },
  where: 'in a group',
}

describe('what a message box takes', () => {
  it('takes files up to the limit, and says which are too large or empty', () => {
    const { take, notes } = admit([], [file('a.txt', 10), file('big.zip', 101), file('empty.txt', 0)], CHAT)
    expect(take.map((f) => f.name)).toEqual(['a.txt'])
    expect(notes).toEqual(['“big.zip” is too large. Files can be up to 100 B.', '“empty.txt” is empty.'])
  })

  it('takes a photo of any size: it’s made smaller on the way', () => {
    expect(admit([], [file('huge.jpg', 500, 'image/jpeg')], CHAT).take).toHaveLength(1)
  })

  it('stops at so many files, once', () => {
    const have = Array.from({ length: 9 }, (_, i) => file(`${i}.txt`, 1))
    const { take, notes } = admit(have, [file('x.txt', 1), file('y.txt', 1), file('z.txt', 1)], CHAT)
    expect(take.map((f) => f.name)).toEqual(['x.txt'])
    expect(notes).toEqual(['You can attach up to 10 files at a time.'])
  })

  it('only takes photos where only photos go', () => {
    expect(admit([], [file('a.txt', 1, 'text/plain')], CHAT, false).notes).toEqual(['Only photos can be added here.'])
  })

  it('in a group, says whose limit it is, and keeps what goes together under its total', () => {
    expect(admit([], [file('big.zip', 51)], GROUP).notes).toEqual([
      '“big.zip” is too large. Files in a group can be up to 50 B.',
    ])
    // 40 + 30 fit; then a photo, counted as the 10 it can be made, fits; another file doesn't.
    const { take, notes } = admit(
      [file('a.bin', 40)],
      [file('b.bin', 30), file('p.jpg', 400, 'image/jpeg'), file('c.bin', 5)],
      GROUP,
    )
    expect(take.map((f) => f.name)).toEqual(['b.bin', 'p.jpg'])
    expect(notes).toEqual(['“c.bin” doesn’t fit. Files sent together in a group can be up to 80 B.'])
  })
})
