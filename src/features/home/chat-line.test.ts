import { describe, expect, it } from 'vitest'
import { chatLine, lineState } from './chat-line'

const chat = (over: Partial<Parameters<typeof chatLine>[0]> = {}) => ({
  title: 'Furnace filter size',
  preview: 'What size furnace filter do I need?',
  ...over,
})
const said = { text: 'It takes a 16×25×1 filter, MERV 11.', at: 1, by: 'agent' as const }

describe('what a chat’s row says under its name', () => {
  it('says what the agent is doing while it works there', () => {
    expect(chatLine(chat({ busy: 'working' }), { doing: 'Searching the web', said })).toEqual({
      kind: 'working',
      text: 'Searching the web',
    })
  })

  it('says it’s working when the agent’s words are about another chat', () => {
    expect(chatLine(chat({ busy: 'working' }), { said })).toEqual({ kind: 'working', text: 'Working' })
  })

  it('says what it needs while it waits on you, before anything else that’s known', () => {
    expect(chatLine(chat({ busy: 'waiting', result: true }), { asking: 'Send this email to Sam?', said })).toEqual({
      kind: 'waiting',
      text: 'Send this email to Sam?',
    })
    // Nothing more specific known (yet, or ever): its last words from the first, never "Needs you" on the way.
    expect(chatLine(chat({ busy: 'waiting' }), { said })).toEqual({ kind: 'waiting', text: 'Waiting for your answer' })
  })

  it('says what a routine found, in its own line or in the chat it reports to', () => {
    const found = 'Dentist at 9:30, lunch with Priya'
    expect(chatLine(chat({ preview: found, result: true }), { said })?.kind).toBe('found')
    expect(chatLine(chat({ preview: found, reported: true }), { said })).toEqual({ kind: 'found', text: found })
  })

  it('passes over a routine that found nothing to say', () => {
    expect(chatLine(chat({ preview: '', result: true }), { said })).toEqual({
      kind: 'said',
      text: said.text,
    })
  })

  it('says the last thing said, and whose words they are when they’re yours', () => {
    expect(chatLine(chat(), { said })).toEqual({ kind: 'said', text: said.text })
    expect(chatLine(chat(), { said: { ...said, text: 'And for the upstairs one?', by: 'you' } })).toEqual({
      kind: 'said',
      text: 'You: And for the upstairs one?',
    })
  })

  it('never says the chat’s opening words: they’re yours, and would read as the agent’s', () => {
    expect(chatLine(chat())).toBeUndefined()
    expect(chatLine(chat(), { said: { ...said, text: '  ' } })).toBeUndefined()
    expect(chatLine(chat({ preview: '' }))).toBeUndefined()
  })
})

describe('a row’s second line, before it’s known', () => {
  it('keeps its place while the last thing said is on its way', () => {
    expect(lineState(undefined, true)).toBe('coming')
  })

  it('is the name alone when there’s nothing to come', () => {
    expect(lineState(undefined, false)).toBe('none')
  })

  it('is the line once there is one, whatever else is on its way', () => {
    expect(lineState({ kind: 'waiting', text: 'Waiting for your answer' }, true)).toBe('said')
    expect(lineState({ kind: 'said', text: 'Sure.' }, false)).toBe('said')
  })
})
