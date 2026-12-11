import { describe, expect, it } from 'vitest'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Helpers, HelperPill, HelpersBack, lineOf, titleOf, type HelperItem } from './helpers'

const helper = (status: HelperItem['status'], extra: Partial<HelperItem> = {}): HelperItem => ({
  kind: 'helper',
  id: `helper-${status}`,
  subagentId: status,
  goal: 'Check the support emails',
  status,
  tools: 0,
  startedAt: 0,
  ...extra,
})
const agent = { id: 'a', name: 'Hermes', hue: 200 }

describe('helpers not heard from', () => {
  // Hermes doesn't have them at work and their report isn't in: it may still come.
  it('read as sent, with no word on how they went', () => {
    expect(lineOf(helper('unheard'), 60_000)).toBe('')
    expect(titleOf([helper('unheard'), helper('unheard')], agent)).toBe('Hermes sent 2 helpers')
    expect(titleOf([helper('unheard')])).toBe('Sent a helper')
    expect(titleOf([helper('done'), helper('unheard')], agent)).toBe('Hermes sent 2 helpers')
  })

  it('read as sent just as those Hermes wasn’t asked about yet', () => {
    expect(titleOf([helper('unasked'), helper('unasked')], agent)).toBe('Hermes sent 2 helpers')
    expect(lineOf(helper('unasked'), 60_000)).toBe('')
  })

  it('give way to any at work, and to all back', () => {
    expect(titleOf([helper('running'), helper('unheard')], agent)).toBe('Hermes is working with 2 helpers')
    expect(titleOf([helper('running')])).toBe('Working with a helper')
    expect(titleOf([helper('done'), helper('error')])).toBe('Worked with 2 helpers')
  })
})

// Any time it reads, as words on it: "6s", "2m 46s", "1h".
const CLOCK = />[^<]*\b\d+[smh]\b[^<]*</
const card = (items: HelperItem[]) => renderToStaticMarkup(h(Helpers, { items, agent, hue: 200, live: false }))
const pill = (items: HelperItem[]) => renderToStaticMarkup(h(HelperPill, { items, agent, hue: 200, scrollRef: { current: null } }))
const backLine = (items: HelperItem[]) =>
  renderToStaticMarkup(h(HelpersBack, { items, hue: 200, back: { kind: 'wake', id: 'w', reason: 'helpers', at: 0, helpers: items.length } }))

describe('how long helpers were away', () => {
  // Sent a second apart, as they go live; one stopped after it was done, its report not in.
  const stopped = [helper('unheard', { id: 'a', startedAt: 1_000 }), helper('unheard', { id: 'b', startedAt: 2_000 })]
  // Kept on this device while out, shown again: not at work, as far as it knows.
  const kept = [helper('unasked', { id: 'a', startedAt: 1_000 }), helper('unasked', { id: 'b', startedAt: 7_000 })]

  it('isn’t told of helpers not heard from, though they left at different times', () => {
    for (const items of [stopped, kept, [helper('done', { id: 'a', startedAt: 0, endedAt: 40_000, summary: 'Mostly glowing.' }), ...stopped]]) {
      expect(card(items)).not.toMatch(CLOCK)
      expect(pill(items)).not.toMatch(CLOCK)
      expect(backLine(items)).not.toMatch(CLOCK)
    }
  })

  it('is told while one is out, and once all are back', () => {
    expect(card([helper('running', { id: 'a', startedAt: Date.now() - 6_000 }), helper('unheard', { id: 'b', startedAt: Date.now() - 5_000 })])).toMatch(/>6s</)
    expect(card([helper('done', { id: 'a', startedAt: 0, endedAt: 40_000 }), helper('error', { id: 'b', startedAt: 1_000, endedAt: 9_000 })])).toMatch(/>40s</)
    expect(backLine([helper('done', { id: 'a', startedAt: 0, endedAt: 40_000 })])).toMatch(/40s/)
  })
})
