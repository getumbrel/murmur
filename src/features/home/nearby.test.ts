import { afterEach, expect, it, vi } from 'vitest'
import { watchFace } from './nearby'

afterEach(() => vi.unstubAllGlobals())

it('wakes just the faces entering the margin and ignores late entries for removed rows', () => {
  const observe = vi.fn()
  const unobserve = vi.fn()
  const disconnect = vi.fn()
  let change: (entries: { target: Element; isIntersecting: boolean }[]) => void
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof change) { change = callback }
    observe = observe
    unobserve = unobserve
    disconnect = disconnect
  })
  const tile = {} as Element
  const row = {} as Element
  const strip = vi.fn()
  const roster = vi.fn()
  const unmountTile = watchFace(tile, strip)
  const unmountRow = watchFace(row, roster)
  expect(observe.mock.calls).toEqual([[tile], [row]])
  change!([{ target: tile, isIntersecting: true }, { target: row, isIntersecting: false }])
  expect(strip).toHaveBeenCalledWith(true)
  expect(roster).toHaveBeenCalledWith(false)
  unmountTile()
  expect(unobserve).toHaveBeenCalledWith(tile)
  expect(disconnect).not.toHaveBeenCalled()
  change!([{ target: tile, isIntersecting: false }, { target: row, isIntersecting: true }])
  expect(strip).toHaveBeenCalledTimes(1)
  expect(roster).toHaveBeenLastCalledWith(true)
  unmountRow()
  expect(disconnect).toHaveBeenCalledOnce()
})
