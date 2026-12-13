import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { HermesConnection } from '@/state/connection'
import { HermesGate } from './gate'

let connection: HermesConnection
let several = false
vi.mock('@/state/connection', () => ({
  useHermesConnection: () => ({ connection, isLoading: false }),
  useSeveral: () => several,
  needsConnectionSetup: () => connection.status === 'needs-login',
}))
vi.mock('@/state/setup', () => ({
  BUILTIN_ID: 'builtin',
  setupKey: ['setup'],
  fetchSetup: vi.fn(),
  useSetup: () => ({}),
}))
vi.mock('@/state/reach', () => ({ useAway: () => false }))
vi.mock('@/state/readiness', () => ({}))
vi.mock('@/features/onboarding/setup-flow', () => ({}))
vi.mock('@/features/onboarding/getting-ready', () => ({}))
vi.mock('./login', () => ({}))
vi.mock('./nearby', () => ({}))

function screen(over: Partial<HermesConnection> = {}, options: { umbrel?: boolean; several?: boolean } = {}) {
  connection = {
    url: 'http://studio.local:9119', name: 'Studio', source: 'saved', managed: false, mode: 'password',
    status: 'connected', outdated: true, hermesVersion: '0.22.6', minVersion: '0.22.7', ...over,
  }
  several = !!options.several
  const client = new QueryClient()
  client.setQueryData(['setup'], { umbrel: !!options.umbrel })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <HermesGate>Home</HermesGate>
    </QueryClientProvider>,
  ).replace(/<[^>]*>/g, '')
}

describe('an existing connection', () => {
  it('asks for the update before another sign-in, with a way to check again', () => {
    const words = screen({ status: 'needs-login' })
    expect(words).toContain('Studio is running Hermes 0.22.6. Murmur needs 0.22.7 or newer.')
    expect(words).toContain('hermes update')
    expect(words).toContain('Check again')
    expect(words).not.toContain('Home')
  })

  it('uses the App Store only for the Hermes Agent app, even on an Umbrel', () => {
    expect(screen({ url: 'http://hermes-agent_web_1:9120', fromImage: true })).toContain('App Store')
    const docker = screen({ url: 'http://umbrel-backup.local:9119', fromImage: true }, { umbrel: true })
    expect(docker).toContain('same data folder')
    expect(docker).not.toMatch(/App Store|hermes update/)
    expect(screen({ url: 'http://hermes-agent_web_1.example:9119' })).toContain('hermes update')
  })

  it('updates Murmur for its built-in Hermes', () => {
    const builtin = { source: 'builtin', managed: true } as const
    expect(screen(builtin)).toContain('Update Murmur')
    expect(screen(builtin, { umbrel: true })).toContain('find Murmur and tap Update')
  })

  it('lets an updated Hermes through and leaves other servers available', () => {
    expect(screen({ hermesVersion: '0.22.7', outdated: undefined })).toBe('Home')
    expect(screen({}, { several: true })).toBe('Home')
  })
})
