import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { CallAgent } from '@/features/talk/call-button'

const state = vi.hoisted(() => ({ away: false, open: false, profile: '' }))
vi.mock('wouter', () => ({ useLocation: () => ['/', vi.fn()] }))
vi.mock('@/state/reach', () => ({ useAwayOn: () => state.away }))
vi.mock('@/features/talk/talk', () => ({ useTalk: (select: (s: typeof state) => unknown) => select(state) }))
vi.mock('@/features/talk/call', () => ({}))

it.each(['card', 'page'] as const)('offers one Call for an available agent on the %s', (round) => {
  const button = () => renderToStaticMarkup(<CallAgent agent={{ id: 'scout', name: 'Scout' }} round={round} />)
  state.profile = ''
  state.open = state.away = false
  expect(button()).toContain('aria-label="Call Scout"')
  state.away = true
  expect(button()).toBe('')
  state.away = false
  state.open = true
  expect(button()).toBe('')
  state.profile = 'scout'
  state.away = true
  expect(button()).toContain('aria-label="Back to the call with Scout"')
})
