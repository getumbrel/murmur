import { afterEach, expect, it, vi } from 'vitest'
import { nextPick, pickAddress, preferredView, rememberView, soloAgent } from './selection'

vi.mock('@/lib/transitions', () => ({ useArrival: vi.fn() }))
afterEach(() => vi.unstubAllGlobals())

it('uses one Back step across picks and clears a direct link in place', () => {
  expect(nextPick(undefined, 'wren', false)).toBe('push')
  expect(nextPick('wren', 'basil', true)).toBe('replace')
  expect(nextPick('basil', 'basil', true)).toBe('back')
  expect(nextPick('basil', undefined, true)).toBe('back')
  expect(nextPick('basil', undefined, false)).toBe('clear')
})

it('keeps the open pane and its own parameters, even for an agent on a different server', () => {
  const address = pickAddress('/chat/a/b?focus=yes#here', 'two~basil')
  expect(new URL(address, 'https://murmur.local').searchParams.get('agent')).toBe('two~basil')
  expect(pickAddress(address)).toBe('/chat/a/b?focus=yes#here')
})

it('remembers By agent and falls back to All chats if storage cannot be read', () => {
  const store = new Map()
  vi.stubGlobal('localStorage', { getItem: store.get.bind(store), setItem: store.set.bind(store) })
  expect(preferredView()).toBe('all')
  rememberView('agents')
  expect(preferredView()).toBe('agents')
  rememberView('all')
  expect(preferredView()).toBe('all')
  vi.stubGlobal('localStorage', undefined)
  expect(() => rememberView('agents')).not.toThrow()
  expect(preferredView()).toBe('all')
})

it('picks the sole agent automatically only once there are no groups', () => {
  const a = { id: 'wren', name: 'Wren', hue: 100, role: '', isDefault: true }
  expect(soloAgent([a], 0)).toBe(a)
  expect(soloAgent([a], undefined)).toBeUndefined()
  expect(soloAgent([a], 1)).toBeUndefined()
  expect(soloAgent([], 0)).toBeUndefined()
  expect(soloAgent([a, a], 0)).toBeUndefined()
})
