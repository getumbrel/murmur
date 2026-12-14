import { beforeEach, describe, expect, it, vi } from 'vitest'

const toast = Object.assign(vi.fn(), { error: vi.fn(), warning: vi.fn(), success: vi.fn(), dismiss: vi.fn() })
vi.mock('sonner', () => ({ toast }))
const runSlash = vi.fn(async (_chat: string, _command: string, _opts?: unknown) => ({}))
vi.mock('@/state/chats', () => ({
  chatOfLive: (session: string) => (session === 'live-1' ? 'chat-1' : undefined),
  getChat: () => undefined,
  runSlash,
}))
vi.mock('@/state/agents', () => ({ useAgent: () => undefined }))
const handlers: ((ev: { type: string; payload?: unknown; session_id?: string }) => void)[] = []
vi.mock('@/hermes/gateway', () => ({ gateway: { onEvent: (fn: (typeof handlers)[number]) => handlers.push(fn) } }))

const { readLowSpace } = await import('./low-space')
const { showNotice, wireNotices } = await import('./notices')

// As Hermes 1.0 writes it (hermes_cli/prune_advisor.py).
const HEAD = 'Low disk space: 1.2 GB free of 32.0 GB. Your session history (state.db) uses 3.4 GB.'
const RULE =
  'Auto-prune is off. Turning it on deletes ended sessions inactive for more than 90 days, once a day (pinned and open sessions are kept).'
const TAIL = '/autoprune on to enable, /autoprune off to keep everything (never asked again), /autoprune later to be reminded in a week.'
const notice = (...middle: string[]) => ({
  text: '⚠ Low disk (1.2 GB free) · /autoprune on|off|later',
  detail: [HEAD, RULE, ...middle, TAIL].join('\n'),
  level: 'warn',
  kind: 'sticky',
  ttl_ms: null,
  key: 'sessions.auto_prune',
  id: 'sessions.auto_prune',
})

describe('Hermes running low on space', () => {
  beforeEach(() => vi.clearAllMocks())

  it('reads what is left, what counts as old and what would go', () => {
    expect(readLowSpace(notice('Pruning would remove about 2.1 GB of history (212 of 640 sessions).'))).toEqual({
      free: '1.2 GB',
      total: '32 GB',
      used: 1 - 1.2 / 32,
      days: 90,
      chats: 212,
      room: '2.1 GB',
      helps: true,
    })
  })

  it('knows when clearing old chats would not help', () => {
    const none = 'Pruning will not help right now: none of your 12 sessions is older than 90 days. Something else is filling this disk.'
    expect(readLowSpace(notice(none))).toMatchObject({ helps: false, chats: undefined })
    const little = 'Pruning would remove only about 26 MB of history (3 sessions), which will not fix this disk on its own.'
    expect(readLowSpace(notice(little))).toMatchObject({ helps: false, chats: 3, room: '26 MB' })
  })

  it('says only what it found', () => {
    expect(readLowSpace({ text: '⚠ Low disk (880 MB free) · /autoprune on|off|later' })).toEqual({
      free: '880 MB',
      total: undefined,
      used: undefined,
      days: undefined,
      chats: undefined,
      room: undefined,
      helps: true,
    })
    expect(readLowSpace({})).toMatchObject({ free: undefined, helps: true })
  })

  it('is said in Murmur’s words, never with a command to type, and can be put off', () => {
    wireNotices()
    handlers[0]({ type: 'notification.show', session_id: 'live-1', payload: notice() })
    expect(toast.warning).toHaveBeenCalledTimes(1)
    const [title, options] = toast.warning.mock.calls[0] as [string, { id: string; description: string; duration: number; cancel: { label: string; onClick: () => void }; action: { label: string } }]
    expect(JSON.stringify([title, options])).not.toMatch(/autoprune|\//)
    expect(title).toBe('Low on space')
    expect(options).toMatchObject({ id: 'hermes-notice:sessions.auto_prune', description: '1.2 GB left', duration: Infinity })
    expect(options.action.label).toBe('Details')
    // Later tells Hermes, through the chat that heard it, so it stops asking on every device for a week.
    options.cancel.onClick()
    expect(runSlash).toHaveBeenCalledWith('chat-1', '/autoprune later', { quiet: true })
    // Answered, Hermes takes it down everywhere.
    handlers[0]({ type: 'notification.clear', payload: { key: 'sessions.auto_prune' } })
    expect(toast.dismiss).toHaveBeenCalledWith('hermes-notice:sessions.auto_prune')
  })

  it('still shows when no chat here heard it, with nothing to send', () => {
    expect(showNotice(notice(), 1e12, { session: 'unknown' })).toBe(true)
    const options = toast.warning.mock.calls[0][1] as { cancel: { onClick: () => void } }
    options.cancel.onClick()
    expect(runSlash).not.toHaveBeenCalled()
  })
})
