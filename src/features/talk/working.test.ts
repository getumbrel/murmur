import { describe, expect, it } from 'vitest'
import { liveLine, said, stepTime, toolWords } from '@/features/chat/work-line'
import type { ChatItem } from '@/features/chat/types'
import type { ToolItem } from '@/features/chat/work'
import { callStep, callWork, fitWork } from './working'

const question = { kind: 'user', id: 'q', text: 'How much?', at: 1 } as const
const read: ToolItem = {
  kind: 'tool', id: 'read', name: 'read_file', label: 'Reading', detail: 'Rebates.txt', status: 'running', startedAt: 1,
}
const thought = { kind: 'thinking', id: 't', text: 'I’ll check **the cap** first.', streaming: true, startedAt: 1 } as const
const done = (id: string): ToolItem => ({
  kind: 'tool', id, name: 'web_search', label: 'Searching the web', status: 'done', startedAt: 1, endedAt: 3001,
})
const show = (...items: ChatItem[]) => callWork('thinking', [question, ...items], question.id, false, true)
const blank = { step: 'Thinking', thinking: '', finished: [] }

describe('work shown on a call', () => {
  it('starts with the chat’s fallback, even while the question is on its way', () => {
    expect(callWork('thinking', undefined, undefined, false, true)).toEqual(blank)
    expect(show()).toEqual(blank)
  })

  it('shows the running step in the chat’s words, including its detail', () => {
    expect(show(read)).toEqual({ ...blank, step: 'Reading · Rebates.txt' })
    expect(show(read)?.step).toBe(liveLine(read).text)
  })

  it('shows the newest thinking alongside a step, in the chat’s plain words', () => {
    expect(show(thought, read)).toEqual({ step: 'Reading · Rebates.txt', thinking: 'I’ll check the cap first.', finished: [] })
    expect(show(thought)).toEqual({ ...blank, thinking: 'I’ll check the cap first.' })
  })

  it('uses the newest reasoning title once and leaves earlier sections behind', () => {
    const item = { ...thought, text: '**Looking**\n\nSome notes.\n\n**Checking the cap**\n\nHere it is.' }
    expect(show(item)).toEqual({ step: 'Checking the cap', thinking: 'Here it is.', finished: [] })
    expect(show({ ...thought, text: '**Looking****Checking the cap**' })?.thinking).toBe('')
    expect(show({ ...thought, text: '**Checking the ca' })).toEqual(blank)
  })

  it('shows no thinking for an empty thought or when the chat has none to show', () => {
    expect(show({ ...thought, text: '   ' }, read)?.thinking).toBe('')
    expect(show({ kind: 'assistant', id: 'a', text: 'Not thinking.', at: 2, streaming: true })?.thinking).toBe('')
  })

  it('leaves technical titles and prose in the chat’s expanded thought', () => {
    const item = { ...thought, text: '**Checking the gateway logs**\n\nI’m looking at each profile’s gateway log for errors.' }
    expect(show(item)).toEqual(blank)
    expect(liveLine(item).text).toBe('Thinking')
    expect(callWork('thinking', [question, item], question.id, true, true)).toEqual(blank)
    for (const term of ['Sessions', 'token', 'toolsets', 'cron', 'providers', '`ls -la`', '$ pwd']) {
      expect(show({ ...thought, text: '**Checking**\n\n' + term })).toEqual({ ...blank, step: 'Checking' })
    }
    expect(show({ ...thought, text: '**Reading tokens**\n\nIt’s ready.' })).toEqual({ ...blank, thinking: 'It’s ready.' })
  })

  it('keeps to the steps of an agent that doesn’t show its thinking', () => {
    const titled = { ...thought, text: '**Checking the cap**\n\nHere it is.' }
    const hidden = (...items: ChatItem[]) => callWork('thinking', [question, ...items], question.id, false, false)
    expect(hidden(titled)).toEqual(blank)
    expect(hidden(titled, read)).toEqual({ ...blank, step: 'Reading · Rebates.txt' })
    expect(hidden(done('first'), titled)).toEqual({ ...blank, finished: [done('first')] })
    expect(callStep([question, titled], question.id, true)).toBe('Checking the cap')
    expect(callStep([question, titled], question.id, false)).toBeUndefined()
    expect(callStep([question, read, titled], question.id, false)).toBe('Reading · Rebates.txt')
  })

  it('uses the chat’s past tense and time, newest first, skipping failures and unfinished work', () => {
    const steps = Array.from({ length: 200 }, (_, i) => done(String(i)))
    const latest = { ...read, status: 'done', endedAt: 501 } as const
    const result = show(...steps, latest, { ...done('failed'), status: 'error' }, { ...read, id: 'now' })
    expect(result?.finished.map((step) => [step.id, said(toolWords(step), step.detail), stepTime(step)])).toEqual([
      ['read', 'Read · Rebates.txt', '0.5s'],
      ['199', 'Searched the web', '3s'],
    ])
    expect(show(done('only'))).toEqual({ ...blank, finished: [done('only')] })
  })

  it('shares the chat’s handling of summarizing and steps with their own cards', () => {
    const summary = { kind: 'compaction', status: 'running', id: 'c', startedAt: 100 } as const
    expect(show(summary, { ...read, name: 'delegate_task' })?.step).toBe('Summarizing earlier messages')
    expect(show({ ...read, name: 'ask_for_a_hand', took: 120, status: 'done' })).toEqual(blank)
  })

  it('leaves only the step in the capsule', () => {
    expect(callWork('thinking', [question, done('first'), thought, read], question.id, true, true)).toEqual({
      ...blank, step: 'Reading · Rebates.txt',
    })
  })

  it('clears as speech starts and stays clear through listening and transcribing', () => {
    for (const phase of ['speaking', 'listening', 'hearing', 'transcribing', 'waiting', 'ended'] as const) {
      expect(callWork(phase, [question, done('first'), thought, read], question.id, false, true)).toBeNull()
    }
  })

  it('never reaches across a turn or back into an interrupted question', () => {
    const items = [question, done('first'), thought, read, { ...question, id: 'next' }]
    for (const id of [undefined, 'q', 'next']) expect(callWork('thinking', items, id, false, true)).toEqual(blank)
  })

  it('drops the list first, then the thinking, independent of the step', () => {
    expect(fitWork(140, 80, 60)).toEqual({ thinking: true, finished: true })
    expect(fitWork(139, 80, 60)).toEqual({ thinking: true, finished: false })
    expect(fitWork(79, 80, 60)).toEqual({ thinking: false, finished: false })
    expect(fitWork(60, 0, 60).finished).toBe(true)
  })
})
