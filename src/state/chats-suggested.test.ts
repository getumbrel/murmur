import { beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { emit, history, requests, resume } from './fake-hermes'
import type { ServerRequest } from '@/hermes/gateway'
import type { ChatItem } from '@/features/chat/types'

// Routines an agent suggests (Hermes 1.1), or Hermes itself (1.1.2): the card at the end of a reply, and what becomes of them.

const { answerApproval, getChat, openChat, wireChats } = await import('./chats')
const { isAnswered } = await import('./suggestions')

const summary = (name: string) => `"${name}" (0 8 * * *, first run Sat Dec 26 08:00 UTC, runs until you stop it): Remind me.; only looks things up, never acts; results go to inbox`
const respond = vi.fn()
let n = 0

/** A chat whose agent just suggested these, with its card up. */
async function suggested(...names: string[]) {
  const id = `s${++n}`
  await openChat(id, 'default')
  emit('message.start')
  for (const name of names) {
    emit('tool.start', { tool_id: name, name: 'cronjob_manage', args: { action: 'create', name, prompt: 'Remind me.', schedule: '0 8 * * *' } })
    emit('tool.complete', { tool_id: name, name: 'cronjob_manage', result: { success: true, proposed: true, name, message: 'Asked at the end.' } })
  }
  emit('message.delta', { text: 'Every morning, then:' })
  return ask(id, names)
}

/** A chat that just finished something, with Hermes's offer to do it again under the reply. */
async function offered(name: string) {
  const id = `s${++n}`
  await openChat(id, 'default')
  emit('message.start')
  emit('tool.start', { tool_id: 'look', name: 'web_search', args: { query: 'news' } })
  emit('tool.complete', { tool_id: 'look', name: 'web_search', result: { success: true } })
  emit('message.delta', { text: 'Three things today.' })
  return ask(id, [name], 'you just had this done once; Hermes can repeat it for you')
}

function ask(id: string, names: string[], why = 'you said "hi"') {
  requests.some((fn) =>
    fn({
      id: `ap${n}`,
      method: 'approval',
      params: {
        session_id: 'rt',
        request_id: `ap${n}`,
        kind: 'approval',
        approval_kind: 'schedule',
        command: `<cronjob_manage> (schedule "${names[0]}")`,
        description: names.length > 1 ? 'Schedule these jobs:' : `Schedule ${summary(names[0])}\nWhy: ${why}`,
        choices: ['once', 'deny', 'session', 'always'],
        ...(names.length > 1 && { jobs: names.map((name, i) => ({ index: i + 1, name, summary: summary(name) })) }),
      },
      respond,
      fail: vi.fn(),
    } as unknown as ServerRequest),
  )
  return { id, request: `ap${n}` }
}
type Card = Extract<ChatItem, { kind: 'approval' }>
const card = (id: string) => getChat(id)!.items.find((i): i is Card => i.kind === 'approval')
const steps = (id: string) => getChat(id)!.items.filter((i) => i.kind === 'tool')

beforeAll(() => wireChats())
beforeEach(() => {
  respond.mockReset()
  resume.mockResolvedValue({ session_id: 'rt', running: true })
})

it('is a step that says it was only suggested, and all of what, live and from history', async () => {
  const { id } = await suggested('Water the plants')
  expect(steps(id)).toMatchObject([
    { label: 'Suggesting a routine', proposed: 'Water the plants', routineId: undefined, suggests: { prompt: 'Remind me.', schedule: { kind: 'cron', expr: '0 8 * * *' } } },
  ])
  history([
    { id: 1, role: 'user', content: 'Remind me' },
    { id: 2, role: 'assistant', content: '', timestamp: 1000, tool_calls: [{ id: 'c1', function: { name: 'cronjob_manage', arguments: '{"action":"create","name":"Tea","prompt":"Remind me.","schedule":"in 20m"}' } }] },
    { id: 3, role: 'tool', tool_call_id: 'c1', tool_name: 'cronjob_manage', content: '{"success": true, "proposed": true, "name": "Tea", "message": "x"}' },
  ])
  await openChat('from-history', 'default')
  // (That long after it was asked for, not after you look.)
  const soon = { kind: 'once', run_at: new Date((1000 + 20 * 60) * 1000).toISOString() }
  await vi.waitFor(() => expect(steps('from-history')).toMatchObject([{ proposed: 'Tea', label: 'Suggesting a routine', suggests: { schedule: soon } }]))
})

it('is answered once or not at all, never for later ones too', async () => {
  const { id, request } = await suggested('Water the plants')
  expect(card(id)).toMatchObject({ title: 'Set up this routine?', choices: ['once', 'deny'], routine: { kind: 'new', pick: false } })
  answerApproval(id, request, 'once')
  expect(respond).toHaveBeenCalledExactlyOnceWith({ choice: 'once' })
})

it('says yes to several with the ones you kept, and all of them when you chose none in particular', async () => {
  const one = await suggested('Water the plants', 'Pay rent', 'Read the news')
  answerApproval(one.id, one.request, 'once', undefined, undefined, [2, 0])
  expect(respond).toHaveBeenLastCalledWith({ choice: 'once', include: [1, 3] })
  expect(card(one.id)).toMatchObject({ status: 'approved', kept: [2, 0] })
  const all = await suggested('Water the plants', 'Pay rent')
  answerApproval(all.id, all.request, 'once')
  expect(respond).toHaveBeenLastCalledWith({ choice: 'once', include: [1, 2] })
  // A no names none: Hermes would refuse it.
  const none = await suggested('Water the plants', 'Pay rent')
  answerApproval(none.id, none.request, 'deny')
  expect(respond).toHaveBeenLastCalledWith({ choice: 'deny' })
  expect(card(none.id)).toMatchObject({ status: 'denied' })
})

it('comes under the whole reply, which is said once', async () => {
  const { id, request } = await suggested('Water the plants')
  const shown = () => getChat(id)!.items.flatMap((i) => (i.kind === 'assistant' ? [`${i.text}${i.streaming ? '…' : ''}`] : i.kind === 'approval' ? [i.status] : []))
  // Nothing's still being written over a card that waits for you.
  expect(shown()).toEqual(['Every morning, then:', 'pending'])
  answerApproval(id, request, 'once')
  emit('message.complete', { status: 'complete', text: 'Every morning, then:', persisted_turn: { user_row_id: 1, final_assistant_row_id: 4 } })
  expect(shown()).toEqual(['Every morning, then:', 'approved'])
  expect(getChat(id)!.items.find((i) => i.kind === 'assistant')).toMatchObject({ rowId: 4 })
  expect(getChat(id)!.status).toBe('idle')
})

it('knows when Hermes is done with them', async () => {
  const { id, request } = await suggested('Water the plants')
  answerApproval(id, request, 'once')
  expect(card(id)?.settled).toBeUndefined()
  emit('status.update', { kind: 'schedule_outcome', text: 'Saved: "Water the plants"' })
  await vi.waitFor(() => expect(card(id)?.settled).toBe(true))
})

it('goes when you say something else instead, and says so when it waited too long', async () => {
  const withdrawn = await suggested('Water the plants')
  emit('request.cancel', { id: withdrawn.request, method: 'approval', reason: 'withdrawn' })
  expect(card(withdrawn.id)).toBeUndefined()
  const late = await suggested('Water the plants')
  emit('request.cancel', { id: late.request, method: 'approval', reason: 'timeout' })
  expect(card(late.id)).toMatchObject({ status: 'expired' })
})

it('has had its answer once you’ve given one, here or on another device, but not when it waited too long', async () => {
  const over = (id: string) => steps(id).map((step) => isAnswered(id, step))
  const some = await suggested('Water the plants', 'Pay rent')
  expect(over(some.id)).toEqual([false, false])
  // (The one a yes leaves out is a no.)
  answerApproval(some.id, some.request, 'once', undefined, undefined, [0])
  expect(over(some.id)).toEqual([true, true])
  const none = await suggested('Water the plants')
  answerApproval(none.id, none.request, 'deny')
  expect(over(none.id)).toEqual([true])
  const elsewhere = await suggested('Water the plants')
  emit('request.cancel', { id: elsewhere.request, method: 'approval', reason: 'settled' })
  expect(over(elsewhere.id)).toEqual([true])
  const late = await suggested('Water the plants')
  emit('request.cancel', { id: late.request, method: 'approval', reason: 'timeout' })
  expect(over(late.id)).toEqual([false])
})

it('goes without a word when nobody took up Hermes’s own offer, and is set up like any other when you do', async () => {
  const left = await offered('Morning news')
  expect(card(left.id)).toMatchObject({ title: 'Set up this routine?', command: 'Morning news', routine: { offered: true } })
  emit('request.cancel', { id: left.request, method: 'approval', reason: 'timeout' })
  expect(getChat(left.id)!.items.map((i) => i.kind)).toEqual(['tool', 'assistant'])

  const taken = await offered('Morning news')
  answerApproval(taken.id, taken.request, 'once')
  emit('status.update', { kind: 'schedule_outcome', text: 'Saved: "Morning news"' })
  await vi.waitFor(() => expect(card(taken.id)).toMatchObject({ status: 'approved', settled: true }))
})
