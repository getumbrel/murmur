import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatModel, get, history, post, resume, submits, wireOf } from './fake-hermes'

// Replying in a routine's run. A gateway Hermes keeps a run as it ran, so the
// run goes on in a chat of its own, with everything it found but its
// instructions, and your message goes there. Any other Hermes takes the reply
// in the run itself.

const { getChat, openChat, replyInRun, wireChats } = await import('./chats')

type Row = { id: number; role: string; content: string }
type Session = { id: string; source: string; parent_session_id: string; model_config: string; messages: Row[]; [key: string]: unknown }

const run = (id: string) => ({
  id,
  source: 'cron',
  title: 'Forecast · Dec 08 07:00',
  model: 'murmur-fake-small',
  cwd: '/opt/data',
  user_id: 'cron-owner',
  system_prompt: 'You are running as a scheduled cron job. There is no user present.',
  model_config: JSON.stringify({ _context_route: { model: 'murmur-fake-small' }, _usage_anchor: { prompt_tokens: 12 } }),
  messages: [
    { id: 1, role: 'user', content: '[IMPORTANT: You are running as a scheduled cron job.] Check the forecast' },
    { id: 2, role: 'assistant', content: 'Sun till noon.' },
    // Something typed into the run on another device, which a gateway Hermes didn't run.
    {
      id: 3,
      role: 'assistant',
      content: '⚠️ This chat belongs to a scheduled job and only runs that job, so your message was not run.',
      display_kind: 'failed_turn',
      display_metadata: { error_surface: { layer: 'gateway', code: 'cron_session_read_only', retryable: false } },
    },
    // The same since 1.1.3, which carried it on in a new chat itself.
    {
      id: 4,
      role: 'user',
      content: '↪️ Continuing in a new chat, with this job’s output carried over — your message is running there.',
      display_kind: 'internal_notification',
      display_metadata: { continued_session_id: '20270101_090000_abc123', completion_admission: 'a1' },
    },
  ],
})
/** What Murmur gave Hermes to keep as a chat. */
const imported = () =>
  post.mock.calls.flatMap(([path, body]) => (path === '/api/sessions/import' ? (body as { sessions: Session[] }).sessions : []))

const sent = () => submits().map((p) => [p.session_id, p.text])

beforeAll(() => wireChats())
beforeEach(() => {
  get.mockImplementation(async (path) => {
    const exported = /\/api\/sessions\/([^/?]+)\/export/.exec(path)
    if (exported) return run(decodeURIComponent(exported[1]))
    if (path.includes('/mutation-snapshot')) return { runtime_revision: 0 }
    if (path.includes('/messages')) return { messages: [] }
    return {}
  })
  post.mockImplementation(async (path) => (path === '/api/sessions/import' ? { imported: 1 } : {}))
  // Nothing said until a connection has.
  chatModel.mockReturnValue(undefined)
  resume.mockImplementation(async (chat) => ({ session_id: `${chat?.session_id}-rt`, running: false }))
})

describe('a routine’s run', () => {
  // (What's marked never shows: features/routines/run-view.tsx.)
  it('opens with what Hermes told the agent, marked as not yours, whether Hermes shows all of it or only what the routine asks (since 1.1.3)', async () => {
    const [brief, found, , carriedOn] = run('').messages
    const only = { ...brief, display_content: 'Check the forecast', display_metadata: { job_prompt: 'Check the forecast' } }
    for (const [id, opening] of [['run-4', brief], ['run-5', only]] as const) {
      history([opening, found, carriedOn])
      await openChat(id, 'default')
      expect(getChat(id)!.items).toMatchObject([{ kind: 'user', brief: true }, { kind: 'assistant', text: 'Sun till noon.' }])
    }
    history([{ ...only, display_metadata: undefined, display_content: undefined, content: 'Check the forecast' }])
    await openChat('run-6', 'default')
    expect(getChat('run-6')!.items[0]).not.toHaveProperty('brief', true)
  })
})

describe('a reply in a routine’s run', () => {
  it('goes into the run on a Hermes that takes it there', async () => {
    await openChat('run-1', 'default')
    expect(await replyInRun('run-1', 'And after?')).toBeUndefined()
    expect(sent()).toEqual([['run-1-rt', 'And after?']])
    expect(imported()).toEqual([])
  })

  it('carries the run on in a chat of its own where Hermes keeps runs as they ran, and goes there', async () => {
    wireOf.mockResolvedValue({})
    resume.mockImplementation(async (chat) => ({ session_id: chat?.session_id, running: false }))
    await openChat('run-2', 'default')
    const copy = await replyInRun('run-2', 'And after?')
    expect(copy).toMatch(/^\d{8}_\d{6}_[0-9a-f]{6}$/)

    // A chat, not a run: everything the run said, how it reached its model and where it worked, but
    // not its instructions (that nobody is there to answer), which Hermes makes afresh for a chat.
    const [session] = imported()
    expect(session).toMatchObject({ id: copy, source: 'desktop', parent_session_id: 'run-2', model: 'murmur-fake-small', cwd: '/opt/data' })
    expect(session).not.toHaveProperty('system_prompt')
    expect(session).not.toHaveProperty('user_id')
    expect(JSON.parse(session.model_config)).toEqual({ _branched_from: 'run-2' })
    // (Not Hermes's word on something typed into the run, which was never part of it.)
    expect(session.messages.map((r) => r.id)).toEqual([1, 2])

    // Your message goes there, never into the run, and the chat says where it came from.
    await vi.waitFor(() => expect(sent()).toEqual([[copy, 'And after?']]))
    expect(getChat(copy!)?.from).toMatchObject({ id: 'run-2', title: 'Forecast · Dec 08 07:00' })
  })

  it('shows at once while the connection’s down, held, where Hermes has said it takes it in the run', async () => {
    await openChat('run-3', 'default')
    chatModel.mockReturnValue('legacy')
    wireOf.mockReturnValue(new Promise(() => {}))
    void replyInRun('run-3', 'And after?')
    await vi.waitFor(() => expect(getChat('run-3')!.items.at(-1)).toMatchObject({ kind: 'user', text: 'And after?', pending: true }))
  })
})
