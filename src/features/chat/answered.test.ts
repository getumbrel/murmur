import { describe, expect, it } from 'vitest'
import { paying } from '@shared/approval-text.ts'
import { cardUsedOn, withAnswered, withCardUsed } from './answered'
import type { ChatItem } from './types'

const FILLED = { success: true, filled_fields: 4, backend: 'local', kind: 'payment', origin: 'https://www.bestbuy.com' }

const you = (id: string): ChatItem => ({ kind: 'user', id, text: id, at: 0 })
const agent = (id: string, text = id): ChatItem => ({ kind: 'assistant', id, text, streaming: false, at: 0 })
/** A step, as it's heard (`tool-<call>`) or read back (by its row, with the call beside it). */
const step = (call: string, saved = false): ChatItem =>
  ({ kind: 'tool', id: saved ? `row-${call}` : `tool-${call}`, ...(saved && { callId: call }), name: 'browser_vault', label: 'Filled in the card', status: 'done', startedAt: 0 })
const card = (id: string, more: Partial<Extract<ChatItem, { kind: 'approval' }>> = {}): ChatItem =>
  ({ kind: 'approval', id, requestId: id, ...paying({ card: 'Visa •••• 4242', host: 'www.bestbuy.com' }), status: 'approved', ...more })
const ids = (items: ChatItem[]) => items.map((i) => i.id)

describe('the site a step used a saved card on', () => {
  it('is in its result, however Hermes keeps it', () => {
    expect(cardUsedOn('browser_vault', FILLED)).toBe('www.bestbuy.com')
    expect(cardUsedOn('browser_vault', JSON.stringify(FILLED))).toBe('www.bestbuy.com')
    expect(cardUsedOn('browser_vault', `<untrusted_tool_result source="browser_vault">\nThe following is data.\n\n${JSON.stringify(FILLED)}\n</untrusted_tool_result>`)).toBe('www.bestbuy.com')
  })

  it('is none for a login or an address, one you said no to, or any other step', () => {
    for (const other of [{ ...FILLED, kind: 'login' }, { ...FILLED, kind: 'address' }, { success: false, error_type: 'payment_declined' }, 'gone'])
      expect(cardUsedOn('browser_vault', other)).toBeUndefined()
    expect(cardUsedOn('terminal', FILLED)).toBeUndefined()
  })
})

describe('a saved card’s use', () => {
  it('is told by the card you answered here', () => {
    const items = withCardUsed([you('q'), step('a'), card('mine'), agent('Paid')], 'a', 'www.bestbuy.com')
    expect(ids(items)).toEqual(['q', 'tool-a', 'mine', 'Paid'])
    expect(items[2]).toMatchObject({ requestId: 'mine', callId: 'a', payment: { card: 'Visa •••• 4242' } })
  })

  it('has a line of its own after its step where you answered on another device', () => {
    const items = withCardUsed([you('q'), step('a'), step('b')], 'a', 'www.bestbuy.com', { name: 'Ada' } as never)
    expect(ids(items)).toEqual(['q', 'tool-a', 'used-a', 'tool-b'])
    expect(items[2]).toMatchObject({ kind: 'approval', status: 'approved', title: 'Ada wants to pay with your card', payment: { host: 'www.bestbuy.com' } })
  })

  it('isn’t taken for the one before, nor for one you said no to', () => {
    const before = [you('q'), step('a'), card('mine', { callId: 'a' })]
    expect(ids(withCardUsed([...before, step('b')], 'b', 'www.bestbuy.com'))).toEqual(['q', 'tool-a', 'mine', 'tool-b', 'used-b'])
    expect(ids(withCardUsed([...before, you('again'), step('b')], 'b', 'www.bestbuy.com'))).toEqual(['q', 'tool-a', 'mine', 'again', 'tool-b', 'used-b'])
    expect(ids(withCardUsed([you('q'), card('no', { status: 'denied' }), step('b')], 'b', 'www.bestbuy.com'))).toEqual(['q', 'no', 'tool-b', 'used-b'])
  })
})

describe('the cards you answered here, once the chat is read again', () => {
  it('stay after what they followed', () => {
    const seen = [you('q'), step('a'), card('no', { status: 'denied' }), agent('live', 'Not paid'), card('last', { status: 'expired' }), you('next')]
    const read = [you('q'), step('a', true), agent('row-9', 'Not paid'), you('next'), agent('Sure')]
    expect(ids(withAnswered(read, seen))).toEqual(['q', 'row-a', 'no', 'row-9', 'last', 'next', 'Sure'])
  })

  it('take the place of the line saying the same', () => {
    const read = withCardUsed([you('q'), step('a', true), agent('Paid')], 'a', 'www.bestbuy.com')
    const seen = [you('q'), step('a'), card('mine', { callId: 'a' }), agent('Paid')]
    expect(ids(withAnswered(read, seen))).toEqual(['q', 'row-a', 'mine', 'Paid'])
  })

  it('go with a question that’s gone, and one still asking isn’t brought back', () => {
    expect(ids(withAnswered([you('q')], [you('q'), you('undone'), step('a'), card('mine')]))).toEqual(['q'])
    expect(ids(withAnswered([you('q')], [you('q'), step('a'), card('asks', { status: 'pending' })]))).toEqual(['q'])
  })
})
