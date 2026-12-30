import { describe, expect, it } from 'vitest'
import { isSetUp, lookPath, onlyLooks } from './messengers.ts'

describe('asking how an agent is doing in a messenger', () => {
  it('asks about that one alone, for that agent', () => {
    expect(lookPath('telegram', 'my agent')).toBe('/api/messaging/platforms/telegram/test?profile=my%20agent')
  })

  it('is safe to ask twice, unlike what changes a messenger', () => {
    expect(onlyLooks(lookPath('matrix', 'default'))).toBe(true)
    for (const path of ['/api/messaging/platforms/matrix?profile=default', '/api/messaging/telegram/onboarding/start', '/api/mcp/servers/test/test?profile=default'])
      expect(onlyLooks(path), path).toBe(false)
  })

  // The words are Hermes's own.
  it('tells one that’s set up from one that’s off or half done', () => {
    expect(isSetUp({ state: 'connected', message: 'Connected. 1 user allowlisted via TELEGRAM_ALLOWED_USERS.' })).toBe(true)
    expect(isSetUp({ state: 'gateway_stopped', message: 'Gateway is not running. Restart the gateway to connect this platform.' })).toBe(true)
    expect(isSetUp({ state: null })).toBe(true)
    expect(isSetUp({ state: 'disabled', message: 'Telegram is disabled. Enable it, then restart the gateway.' })).toBe(false)
    expect(isSetUp({ state: 'not_configured', message: 'Missing required setup: TELEGRAM_BOT_TOKEN' })).toBe(false)
  })

  it('counts a WhatsApp whose phone is gone as set up, though Hermes calls it disabled too', () => {
    expect(isSetUp({ state: 'disabled', message: 'WhatsApp is not paired; pair it: hermes -p atlas whatsapp' })).toBe(true)
  })
})
