import { beforeEach, describe, expect, it, vi } from 'vitest'

const post = vi.fn()
vi.mock('@/hermes/rest', () => ({
  api: { post },
  within: () => undefined,
  HermesError: class extends Error {
    status: number
    constructor(status: number, message: string) {
      super(message)
      this.status = status
    }
  },
}))
vi.mock('@/hermes/compat', () => ({ listProfiles: vi.fn() }))

const { HermesError } = await import('@/hermes/rest')
const { listProfiles } = (await import('@/hermes/compat')) as unknown as { listProfiles: ReturnType<typeof vi.fn> }
const { look, noted, statusOf } = await import('./messengers')

beforeEach(() => void vi.resetAllMocks())

describe('how an agent is doing in a messenger', () => {
  // Hermes's list of them all holds every chat up while it's put together.
  it('is asked about that one alone', async () => {
    post.mockResolvedValue({ ok: true, state: 'connected', message: 'Connected.' })
    expect(await look('wren', 'telegram')).toMatchObject({ state: 'connected' })
    expect(post).toHaveBeenCalledExactlyOnceWith('/api/messaging/platforms/telegram/test?profile=wren', {}, undefined)
  })

  it('is off on a Hermes that doesn’t have it, and unknown for an agent Hermes doesn’t have', async () => {
    post.mockRejectedValueOnce(new HermesError(404, 'Unknown messaging platform: matrix'))
    expect(statusOf(await look('wren', 'matrix'), 'Matrix')).toEqual({ state: 'off' })
    post.mockRejectedValueOnce(new HermesError(404, "Profile 'wren' does not exist."))
    await expect(look('wren', 'matrix')).rejects.toThrow('does not exist')
  })

  it('comes to one of four, with what’s wrong in words', () => {
    const status = (state?: string | null, message?: string) => statusOf({ state, message }, 'WhatsApp')
    expect(status('disabled', 'WhatsApp is disabled. Enable it, then restart the gateway.')).toEqual({ state: 'off' })
    expect(status('not_configured')).toEqual({ state: 'off' })
    for (const settling of ['pending_restart', 'connecting', 'starting', 'retrying', null, undefined]) expect(status(settling), String(settling)).toEqual({ state: 'starting' })
    expect(status('connected')).toEqual({ state: 'connected' })
    expect(status('gateway_stopped')).toEqual({ state: 'problem', problem: 'Messaging is switched off in Hermes.' })
    expect(status('fatal')).toEqual({ state: 'problem', problem: 'WhatsApp isn’t answering right now.' })
    expect(status('disabled', 'WhatsApp is not paired; pair it: hermes -p atlas whatsapp').state).toBe('problem')
  })
})

describe('who an agent is there', () => {
  it('is what was noted as it was set up', async () => {
    const ui_meta = { 'murmur-whatsapp': { name: 'Sam', phone: '', mode: 'bot', since: 1 } }
    listProfiles.mockResolvedValue([{ name: 'default', is_default: true }, { name: 'wren', is_default: false, ui_meta }])
    expect(await noted('wren', 'murmur-whatsapp')).toEqual({ name: 'Sam', mode: 'bot' })
    expect(await noted('wren', 'murmur-telegram')).toEqual({})
    expect(await noted('default', 'murmur-telegram')).toEqual({})
  })

  it('is nothing when that can’t be read', async () => {
    listProfiles.mockRejectedValue(new Error('Can’t reach Hermes.'))
    expect(await noted('wren', 'murmur-telegram')).toEqual({})
  })
})
