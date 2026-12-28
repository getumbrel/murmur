import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { answer, emit, get, history, resume, rpc, submits, wireOf } from './fake-hermes'
import type { ChatItem } from '@/features/chat/types'

// A chat Hermes has summarized, as this store reads it back and watches it happen.

const { carried, getChat, isSummarized, loadOlder, openChat, regenerate, resend, undo, wireChats } = await import('./chats')

const HANDOFF =
  '[CONTEXT COMPACTION — REFERENCE ONLY] Earlier turns were compacted into the summary below.\n\n## Goal\nA trip'
const FOLDED = '[END OF PRIOR CONTEXT — COMPACTION SUMMARY BELOW]'

const row = (id: number, role: string, content: string, more = {}) => ({ id, role, content, timestamp: id, ...more })
const said = (items: ChatItem[]) =>
  items.map((i) =>
    i.kind === 'user' || i.kind === 'assistant'
      ? `${i.kind}: ${i.text}`
      : `${i.kind}: ${'status' in i ? i.status : ''}`,
  )

beforeAll(() => wireChats())
beforeEach(() => void resume.mockResolvedValue({ session_id: 'rt', running: true }))

describe('a chat Hermes has summarized', () => {
  it('reads back every message, with a step where Hermes summarized them', async () => {
    get.mockResolvedValueOnce({ messages: [] }).mockResolvedValueOnce({
      messages: [
        // Copied forward when Hermes summarized: their place in the chat, a newer id.
        row(101, 'user', 'Find a place in Alfama'),
        row(102, 'assistant', 'Casa do Largo'),
        // Summarized for the model, still the person's.
        row(3, 'user', 'Book it'),
        row(4, 'assistant', 'Booked'),
        row(105, 'user', 'And dinner?'),
        row(106, 'assistant', 'Prado at 8'),
        row(104, 'user', HANDOFF, { display_kind: 'hidden' }),
        row(107, 'user', 'Make it an itinerary'),
        row(108, 'assistant', 'Here it is'),
      ],
    })
    await openChat('summarized', 'default')
    // Every message, including the ones Hermes has summarized for the model.
    expect(get.mock.calls.find(([path]) => path.includes('/summarized/messages'))?.[0]).toContain(
      'include_compacted=true',
    )
    expect(said(getChat('summarized')!.items)).toEqual([
      'user: Find a place in Alfama',
      'assistant: Casa do Largo',
      'user: Book it',
      'assistant: Booked',
      'user: And dinner?',
      'assistant: Prado at 8',
      'compaction: done',
      'user: Make it an itinerary',
      'assistant: Here it is',
    ])
  })

  it('shows a message the summary was folded into as the message, the step beside it', async () => {
    get.mockResolvedValueOnce({ messages: [] }).mockResolvedValueOnce({
      messages: [
        row(1, 'user', 'Find a place'),
        row(
          2,
          'assistant',
          `[PRIOR CONTEXT — for reference only; not a new message]\nCasa do Largo\n\n${FOLDED}\n\n${HANDOFF}`,
          {
            display_content: 'Casa do Largo',
          },
        ),
        row(3, 'user', `${HANDOFF}\n\n--- END OF CONTEXT SUMMARY ---\n\nBook it`, { display_content: 'Book it' }),
      ],
    })
    await openChat('folded', 'default')
    expect(said(getChat('folded')!.items)).toEqual([
      'user: Find a place',
      'compaction: done',
      'assistant: Casa do Largo',
      'user: Book it',
      'compaction: done',
    ])
  })
})

// Summarizing a chat in the middle of a reply sets the reply's first steps aside, and what came before them.
describe('a chat Hermes summarized in the middle of a reply', () => {
  const READ = { active: true, compacted: false }
  const ASIDE = { active: false, compacted: true }
  const hello = [row(1, 'user', 'Hello', READ), row(2, 'assistant', 'Hi!', { finish_reason: 'stop', ...READ })]
  const step = (id: number, how = READ, more = {}) => [
    row(id, 'assistant', '', { finish_reason: 'tool_calls', tool_calls: [{ id: `call-${id}`, function: { name: 'terminal', arguments: '{"command":"ls"}' } }], ...how, ...more }),
    row(id + 1, 'tool', '{"output":""}', { tool_name: 'terminal', tool_call_id: `call-${id}`, ...how }),
  ]
  const summary = (id: number) => row(id, 'user', HANDOFF, { display_kind: 'hidden', _compressed_summary: true, ...READ })
  const opened = async (id: string, rows: ReturnType<typeof row>[]) => {
    resume.mockResolvedValue({ session_id: 'rt', running: false })
    history(rows)
    await openChat(id, 'default')
    return said(getChat(id)!.items)
  }
  const REFUSED = {
    code: 4000,
    data: { field: 'target_message_id', detail: 'compacted: target user message was summarized when the session was compressed' },
  }
  /** Hermes no longer goes back to the message at `row`: a summary took its place. */
  const summarized = (row: number, refusal: object = REFUSED) => {
    const refuse = (target: unknown) => {
      if (target === row) throw Object.assign(new Error('refused'), refusal)
    }
    const rewind = vi.fn(async (_chat: string, target: number) => (refuse(target), {}))
    wireOf.mockResolvedValue({ rewind })
    rpc.mockImplementation(async (method, params) => (refuse(params?.truncate_before_row_id), answer(method, params)))
    return rewind
  }

  it('has nothing left of that reply once it’s undone, though Hermes still has its first steps', async () => {
    expect(await opened('undone', [...hello, ...step(4, ASIDE), ...step(6, ASIDE), summary(20)])).toEqual(['user: Hello', 'assistant: Hi!', 'compaction: done'])
    // With the reply still there, so are they.
    expect(await opened('there', [...hello, row(3, 'user', 'Plan a trip', ASIDE), ...step(4, ASIDE), summary(20), ...step(21), row(23, 'assistant', 'Here it is', READ)])).toEqual([
      'user: Hello',
      'assistant: Hi!',
      'user: Plan a trip',
      'tool: done',
      'compaction: done',
      'tool: done',
      'assistant: Here it is',
    ])
  })

  it('goes on to what came before those steps: Hermes counts them in its pages', async () => {
    const earlier = Array.from({ length: 498 }, (_, n) => row(n + 1, n % 2 ? 'assistant' : 'user', `${n + 1}`, n % 2 ? { finish_reason: 'stop', ...READ } : READ))
    await opened('paged', [...earlier, ...step(600, ASIDE), summary(602)])
    expect(getChat('paged')!.older).toBe(true)
    await loadOlder('paged')
    expect(said(getChat('paged')!.items).slice(0, 2)).toEqual(['user: 1', 'assistant: 2'])
  })

  it('keeps the step a summary is saved with', async () => {
    const [call, result] = step(21, READ, { content: HANDOFF, display_kind: 'hidden', _compressed_summary: true })
    expect(await opened('landed', [...hello, row(3, 'user', 'Plan a trip', ASIDE), call, result, row(23, 'assistant', 'Here it is', READ)])).toEqual([
      'user: Hello',
      'assistant: Hi!',
      'user: Plan a trip',
      'compaction: done',
      'tool: done',
      'assistant: Here it is',
    ])
  })

  // The agent went on by itself, and Hermes saved its summary in the reply before: in your name, that
  // message of yours along with it, and mostly followed by that reply again (agent/context_compressor.py).
  const carrier = row(21, 'user', `[PRIOR CONTEXT — for reference only; not a new message]\nI will.\n\n${FOLDED}\n\n${HANDOFF}`, {
    display_content: 'I will.',
    finish_reason: 'stop',
    message_uid: 'reply',
    absorbed_message_uids: '["mine"]',
    _compressed_summary: true,
    ...READ,
  })
  const again = row(22, 'assistant', 'I will.', { finish_reason: 'stop', message_uid: 'reply', ...READ })
  const woken = (...saved: ReturnType<typeof row>[]) => [
    ...hello,
    row(3, 'user', 'Watch the oven', { message_uid: 'mine', ...ASIDE }),
    ...step(4, ASIDE),
    ...saved,
    row(23, 'user', '[IMPORTANT: Background process proc_1 completed normally (exit code 0).]', { display_kind: 'process_complete', ...READ }),
    row(24, 'assistant', 'It’s done.', { finish_reason: 'stop', ...READ }),
  ]

  it('shows the reply its summary went into as the agent’s, once', async () => {
    for (const [n, saved] of [[carrier, again], [carrier]].entries())
      expect((await opened(`woken-${n}`, woken(...saved))).filter((line) => !line.startsWith('wake'))).toEqual([
        'user: Hello',
        'assistant: Hi!',
        'user: Watch the oven',
        'tool: done',
        'compaction: done',
        'assistant: I will.',
        'assistant: It’s done.',
      ])
  })

  it('goes back to your message where Hermes has it by then', async () => {
    // Part of the reply the summary went into.
    const rewind = summarized(3)
    await opened('taken-in', woken(carrier, again))
    expect(await undo('taken-in')).toBe('Watch the oven')
    expect(rewind.mock.calls).toEqual([['rt', 3], ['rt', 21]])
    expect(said(getChat('taken-in')!.items)).toEqual(['user: Hello', 'assistant: Hi!'])

    // (Its dashboard says it can't in its own way.)
    for (const [n, refusal] of [REFUSED, { code: 4018 }].entries()) {
      summarized(3, refusal)
      await opened(`asked-${n}`, woken(carrier, again))
      await regenerate(`asked-${n}`)
      expect(submits().at(-1)).toMatchObject({ text: 'Watch the oven', truncate_before_row_id: 21 })
      expect(said(getChat(`asked-${n}`)!.items)).toEqual(['user: Hello', 'assistant: Hi!', 'user: Watch the oven'])
    }

    // Or saved again since this page last read the chat. (What was undone before it stays, in Hermes 1.0.)
    await opened('moved', hello)
    history([row(50, 'user', 'Hello', READ), row(51, 'assistant', 'Hi!', READ), row(3, 'user', 'Plan a trip', ASIDE), ...step(4, ASIDE), summary(52)])
    summarized(1)
    expect(await undo('moved')).toBe('Hello')
    expect(getChat('moved')!.items).toEqual([])
  })

  describe('with your last message only in the summary', () => {
    const rows = [...hello, row(3, 'user', 'Name a bird', ASIDE), row(4, 'assistant', 'Wren', { finish_reason: 'stop', ...ASIDE }), summary(20)]
    const chat = ['user: Hello', 'assistant: Hi!', 'user: Name a bird', 'assistant: Wren', 'compaction: done']

    it('says it can’t be undone, and leaves the chat as it is', async () => {
      const rewind = summarized(3)
      await opened('gone', rows)
      expect(await undo('gone').catch(isSummarized)).toBe(true)
      expect(said(getChat('gone')!.items)).toEqual(chat)
      // Nor does it take back another, sent from elsewhere since.
      history([...rows, row(30, 'user', 'And a tree?', READ)])
      expect(await undo('gone').catch(isSummarized)).toBe(true)
      expect(rewind.mock.calls).toEqual([['rt', 3], ['rt', 3]])
    })

    it('asks it again as a new message', async () => {
      summarized(3)
      await opened('anew', rows)
      await regenerate('anew')
      expect(submits().at(-1)).toMatchObject({ text: 'Name a bird' })
      expect(submits().at(-1)).not.toHaveProperty('truncate_before_row_id')
      expect(said(getChat('anew')!.items)).toEqual([...chat, 'user: Name a bird'])
    })

    it('takes an edit of it as one too', async () => {
      summarized(3)
      await opened('edited', rows)
      await resend('edited', 'h3', 'Name a tree')
      expect(submits().at(-1)).toMatchObject({ text: 'Name a tree' })
      expect(said(getChat('edited')!.items)).toEqual([...chat, 'user: Name a tree'])
    })

    it('is as it was when that doesn’t go', async () => {
      summarized(3)
      await opened('failing', rows)
      const going = rpc.getMockImplementation()!
      rpc.mockImplementation(async (method, params) => {
        if (method === 'prompt.submit' && !params?.truncate_before_row_id) throw new Error('Lost connection to Hermes')
        return going(method, params)
      })
      await expect(regenerate('failing')).rejects.toThrow('Lost connection')
      expect(said(getChat('failing')!.items)).toEqual(chat)
      expect(getChat('failing')!.status).toBe('idle')
    })
  })
})

// Once it has summarized a chat in the middle of a reply, Hermes reads the model its task list again, and an
// agent out of steps is told to wrap up. Either is saved as a message in your name (session_rules/turns.py).
describe('what Hermes tells the model in the middle of a reply', () => {
  const notes = [
    '[Your active task list was preserved across context compression]\n- [ ] 3. Book the train (pending)\n[End of preserved task list]',
    "You've reached the maximum number of tool-calling iterations allowed. Please provide a final response summarizing what you've found and accomplished so far, without calling any more tools.",
  ]
  const chat = (note: string) => [
    row(1, 'user', 'Hello'),
    row(2, 'assistant', 'Hi!'),
    row(3, 'user', 'Plan our weekend'),
    row(4, 'assistant', 'On it.'),
    row(5, 'user', note),
    row(6, 'assistant', 'Two days in Lisbon.'),
  ]
  const opened = async (id: string, note: string) => {
    resume.mockResolvedValue({ session_id: 'rt', running: false })
    history(chat(note))
    await openChat(id, 'default')
  }

  it('shows as nothing: the reply reads on', async () => {
    for (const [n, note] of notes.entries()) {
      await opened(`note-${n}`, note)
      expect(said(getChat(`note-${n}`)!.items)).toEqual([
        'user: Hello',
        'assistant: Hi!',
        'user: Plan our weekend',
        'assistant: On it.',
        'assistant: Two days in Lisbon.',
      ])
    }
  })

  it('is never what Try again asks, nor what Undo gives back', async () => {
    for (const [n, note] of notes.entries()) {
      await opened(`again-${n}`, note)
      await regenerate(`again-${n}`)
      expect(submits().at(-1)).toEqual(expect.objectContaining({ text: 'Plan our weekend', truncate_before_row_id: 3 }))

      const rewind = vi.fn(async () => ({}))
      wireOf.mockResolvedValue({ rewind })
      await opened(`undo-${n}`, note)
      expect(await undo(`undo-${n}`)).toBe('Plan our weekend')
      expect(rewind).toHaveBeenCalledWith('rt', 3)
      expect(said(getChat(`undo-${n}`)!.items)).toEqual(['user: Hello', 'assistant: Hi!'])
      wireOf.mockResolvedValue(undefined)
    }
  })

  it('isn’t taken for the message of a reply under way', async () => {
    history(chat(notes[0]).slice(0, 5))
    await openChat('under-way', 'default')
    expect(said(getChat('under-way')!.items).slice(0, 4)).toEqual(['user: Hello', 'assistant: Hi!', 'user: Plan our weekend', 'assistant: On it.'])
    emit('message.delta', { text: 'Two days in Lisbon.' })
    expect(said(getChat('under-way')!.items).filter((line) => line.startsWith('user'))).toEqual(['user: Hello', 'user: Plan our weekend'])
  })
})

describe('Hermes summarizing a chat as you watch', () => {
  it('says so while it happens, then leaves the step in the reply', async () => {
    get.mockResolvedValue({ messages: [row(1, 'user', 'Make it an itinerary')] })
    await openChat('live', 'default')
    emit('status.update', { kind: 'compacting', text: '🗜️ Compacting context — summarizing earlier conversation…' })
    // Hermes says it again while it's still at it: still the one step.
    emit('status.update', { kind: 'compacting', text: '🗜️ Compacting context — still summarizing…' })
    const live = getChat('live')!.items.filter((i) => i.kind === 'compaction')
    expect(live).toEqual([expect.objectContaining({ status: 'running', startedAt: expect.any(Number) })])

    emit('status.update', { kind: 'compacted', text: '✓ Context compaction complete — continuing turn...' })
    emit('message.delta', { text: 'Here it is' })
    emit('message.complete', { text: 'Here it is', status: 'complete' })
    const items = getChat('live')!.items
    expect(said(items)).toEqual(['user: Make it an itinerary', 'compaction: done', 'assistant: Here it is'])
    expect(items[1]).toMatchObject({ endedAt: expect.any(Number) })
  })

  it('leaves no step when Hermes gives up on summarizing and carries on', async () => {
    get.mockResolvedValue({ messages: [row(1, 'user', 'Make it an itinerary')] })
    await openChat('refused', 'default')
    emit('status.update', { kind: 'compacting', text: '🗜️ Compacting context…' })
    emit('status.update', {
      kind: 'warn',
      text: '⚠️ Compression refused: the summary would have GROWN the conversation.',
    })
    emit('message.delta', { text: 'Here it is' })
    emit('message.complete', { text: 'Here it is', status: 'complete' })
    expect(said(getChat('refused')!.items)).toEqual(['user: Make it an itinerary', 'assistant: Here it is'])
    expect(getChat('refused')!.summarized).toBeFalsy()
  })

  it('knows a summary you asked for, which has its own card instead of a step', async () => {
    get.mockResolvedValue({ messages: [row(1, 'user', 'Hi')] })
    await openChat('tidied', 'default')
    emit('status.update', { kind: 'compacted', text: '✓ Context compaction complete — continuing turn...' })
    expect(getChat('tidied')!.items.some((i) => i.kind === 'compaction')).toBe(false)
    expect(getChat('tidied')!.summarized).toBe(true)
  })

  it('leaves no step when the reply ends before Hermes finished summarizing', async () => {
    get.mockResolvedValue({ messages: [row(1, 'user', 'Make it an itinerary')] })
    await openChat('failed', 'default')
    emit('status.update', { kind: 'compacting', text: '🗜️ Compacting context…' })
    emit('message.complete', { status: 'error', error: 'compression failed' })
    expect(getChat('failed')!.items.some((i) => i.kind === 'compaction')).toBe(false)
  })

  it('ignores other status lines', async () => {
    get.mockResolvedValue({ messages: [row(1, 'user', 'Hi')] })
    await openChat('other', 'default')
    emit('status.update', { kind: 'process', text: 'Resuming interrupted turn…' })
    expect(getChat('other')!.items.some((i) => i.kind === 'compaction')).toBe(false)
  })
})

describe('the rows a chat carried on from a reply keeps', () => {
  const kept = (rows: Parameters<typeof carried>[0], rowId: number) => carried(rows, rowId)?.map((r) => r.id)
  const r = (id: number, role: string, more = {}) => ({ id, role, active: 1, compacted: 0, ...more })

  it('is everything up to and including that reply, steps and what they found too', () => {
    const rows = [r(1, 'user'), r(2, 'assistant'), r(3, 'user'), r(4, 'assistant'), r(5, 'tool'), r(6, 'assistant'), r(7, 'user'), r(8, 'assistant')]
    expect(kept(rows, 6)).toEqual([1, 2, 3, 4, 5, 6])
    expect(kept(rows, 8)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  })

  it('takes the results that answer a row’s own calls with it', () => {
    const rows = [r(1, 'user'), r(2, 'assistant'), r(3, 'tool'), r(4, 'tool'), r(5, 'assistant')]
    expect(kept(rows, 2)).toEqual([1, 2, 3, 4])
  })

  it('leaves out what was taken back, and keeps what Hermes summarized as history', () => {
    const rows = [
      r(1, 'user', { active: 0, compacted: 1 }),
      r(2, 'assistant', { active: 0, compacted: 1 }),
      // An edit: the first try, taken back.
      r(3, 'user', { active: 0 }),
      r(4, 'assistant', { active: 0 }),
      r(5, 'user'),
      r(6, 'assistant'),
      r(7, 'user'),
    ]
    expect(kept(rows, 6)).toEqual([1, 2, 5, 6])
  })

  it('reads rows from before Hermes marked them as all part of the conversation', () => {
    expect(kept([{ id: 1, role: 'user' }, { id: 2, role: 'assistant' }, { id: 3, role: 'user' }], 2)).toEqual([1, 2])
  })

  it('has nothing to give for a reply Hermes has summarized away, or one it doesn’t have', () => {
    const rows = [r(1, 'user', { active: 0, compacted: 1 }), r(2, 'assistant', { active: 0, compacted: 1 }), r(3, 'user'), r(4, 'assistant')]
    expect(carried(rows, 2)).toBeNull()
    expect(carried(rows, 99)).toBeNull()
  })
})
