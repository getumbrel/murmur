import { describe, expect, it, vi } from 'vitest'

const get = vi.fn()
vi.mock('@/hermes/rest', () => ({ api: { get }, HermesError: class extends Error {}, within: () => ({}) }))
vi.mock('@/hermes/gateway', () => ({ rpc: vi.fn() }))
vi.mock('@/hermes/compat', () => ({ listProfiles: vi.fn() }))

const { linkFrom, readMode, phoneLabel, chatLink, linkActive } = await import('./whatsapp')

describe('who can reach the agent', () => {
  const reads = async (mode?: string) => {
    get.mockResolvedValue({ platforms: [{ id: 'telegram' }, { id: 'whatsapp', whatsapp_setup: { mode } }] })
    return readMode('wren')
  }

  it('is anyone on a number of its own, and only you on yours, as Hermes has it unless told', async () => {
    expect(await reads('bot')).toBe('bot')
    expect(await reads('self-chat')).toBe('self-chat')
    expect(await reads('')).toBe('self-chat')
  })
})

describe('linking', () => {
  const start = { phase: 'starting', mode: 'self-chat' } as const

  it('gets ready, shows a code, and keeps the newest one', () => {
    const ready = linkFrom({ pairing_id: 'p1', status: 'installing', expires_at: '2026-10-15T09:00:00Z' }, start)
    expect(ready).toMatchObject({ phase: 'installing', id: 'p1', expiresAt: Date.parse('2026-10-15T09:00:00Z') })
    // Once downloading, the bridge starting up is still "getting ready".
    expect(linkFrom({ status: 'starting' }, ready).phase).toBe('installing')
    const waiting = linkFrom({ status: 'waiting', qr_payload: 'qr-1' }, ready)
    expect(waiting).toMatchObject({ phase: 'waiting', qr: 'qr-1', id: 'p1' })
    expect(linkFrom({ status: 'waiting', qr_payload: 'qr-2' }, waiting).qr).toBe('qr-2')
    expect(linkActive(waiting.phase)).toBe(true)
  })

  it('moves on to saving once the phone has scanned, with who it’s linked to', () => {
    const next = linkFrom(
      { status: 'connected', account_name: 'Sam', account_phone: '15551234567' },
      { ...start, phase: 'waiting', qr: 'qr' },
    )
    expect(next).toMatchObject({ phase: 'saving', qr: undefined, account: { name: 'Sam', phone: '15551234567' } })
    expect(linkActive(next.phase)).toBe(false)
  })

  it('ends in words a person can act on', () => {
    expect(linkFrom({ status: 'expired' }, start).phase).toBe('expired')
    expect(linkFrom({ status: 'error', error: 'npm install failed for WhatsApp bridge' }, start)).toMatchObject({
      phase: 'failed',
      message: expect.stringMatching(/internet/),
    })
    expect(linkFrom({ status: 'cancelled' }, start).message).toMatch(/somewhere else/)
    expect(linkFrom({ status: 'error', error: 'logged_out' }, start).message).toMatch(/fresh code/)
  })
})

describe('numbers', () => {
  it('reads like a phone number', () => {
    expect(phoneLabel('15551234567')).toBe('+1 555 123 4567')
    expect(phoneLabel('447700900123')).toBe('+447700900123')
    expect(phoneLabel(undefined)).toBeUndefined()
    expect(chatLink('+1 555 123 4567')).toBe('https://wa.me/15551234567')
  })
})
