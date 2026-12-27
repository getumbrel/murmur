import { describe, expect, it } from 'vitest'
import { finalWords, isQuiet, isQuietExcerpt, saysNothing, withoutSilence } from './silence.ts'

describe('a reply in a chat, without its markers', () => {
  it('is nothing when a marker was all there was', () => {
    for (const reply of ['[SILENT]', ' [silent] ', 'NO_REPLY', '*NO_REPLY*', 'no_reply.', '[ SILENT ]', '[\u200bSILENT]', '[静默]', '[沉默]'])
      expect(withoutSilence(reply), reply).toBe('')
  })

  it('nor when it was written as code, or said more than once', () => {
    for (const reply of ['`[SILENT]`', '```\n[SILENT]\n```', '```text\nNO_REPLY\n```', 'NO_REPLY\n\nNO_REPLY', '[SILENT]\nNO_REPLY'])
      expect(withoutSilence(reply), reply).toBe('')
  })

  it('is its words alone when one closed them, or opened them', () => {
    expect(withoutSilence('Your flight moved to 14:10.\n\nNO_REPLY')).toBe('Your flight moved to 14:10.')
    expect(withoutSilence('Done.\nThe build is green.\n**[SILENT]**\n')).toBe('Done.\nThe build is green.')
    expect(withoutSilence('[SILENT]\n\nNothing since this morning.')).toBe('Nothing since this morning.')
    expect(withoutSilence('[SILENT] No new mail.')).toBe('No new mail.')
    expect(withoutSilence('[SILENT] 没有新邮件。')).toBe('没有新邮件。')
  })

  it('leaves alone a marker the words are about', () => {
    for (const reply of [
      '[SILENT] is what I send when there’s nothing to tell you.',
      'It answered NO_REPLY to the last three.',
      'An agent ends its turn with:\n\n```\n[SILENT]\n```',
      '```\n[SILENT]\nmore\n```',
    ])
      expect(withoutSilence(reply), reply).toBe(reply)
  })

  it('and words that only look like one: those can be the answer', () => {
    for (const reply of ['No reply.', 'no reply', 'Silent', 'SILENT', '静默', '审核', '[URGENT]', '[SLENT]', 'Not yet.\n\nNo reply.'])
      expect(withoutSilence(reply), reply).toBe(reply)
  })

  it('leaves every other reply exactly as it is', () => {
    for (const reply of ['', '\n', 'No', '    indented code\n', 'Good morning!\n\n- One\n- Two\n']) expect(withoutSilence(reply)).toBe(reply)
  })
})

describe('a marker still being written', () => {
  /** What shows of `reply` as it arrives, a character at a time. */
  const seen = (reply: string) => [...reply].map((_, i) => withoutSilence(reply.slice(0, i + 1), true).trim())

  it('never flashes by', () => {
    for (const reply of ['[SILENT]', 'NO_REPLY', '[ SILENT ]', '[静默]', '\n\n[SILENT]']) expect(seen(reply).join(''), reply).toBe('')
    expect([...new Set(seen('Hi.\n\nNO_REPLY'))]).toEqual(['H', 'Hi', 'Hi.'])
  })

  it('holds words back only for as long as they could be one', () => {
    expect(withoutSilence('No', true)).toBe('')
    expect(withoutSilence('Not', true)).toBe('Not')
    expect(withoutSilence('No, not yet', true)).toBe('No, not yet')
    expect(withoutSilence('[', true)).toBe('')
    expect(withoutSilence('[x] Milk', true)).toBe('[x] Milk')
    // Once it's all there, the answer is the answer.
    expect(withoutSilence('No')).toBe('No')
  })

  it('goes by its last line, never one that’s done', () => {
    expect(withoutSilence('Should you go?\nNo\nN', true)).toBe('Should you go?\nNo')
    // A code block's end, or a rule across the page, isn't on its way to being a marker.
    expect(withoutSilence('```\nnpm test\n```', true)).toBe('```\nnpm test\n```')
    expect(withoutSilence('One\n\n---', true)).toBe('One\n\n---')
  })
})

describe('saysNothing', () => {
  it('is an agent’s word that it has nothing to say, not words missing', () => {
    expect(saysNothing('[SILENT]')).toBe(true)
    expect(saysNothing('NO_REPLY\n')).toBe(true)
    expect(saysNothing('')).toBe(false)
    expect(saysNothing(' \n')).toBe(false)
    expect(saysNothing('No reply.')).toBe(false)
    expect(saysNothing('Done.\n\nNO_REPLY')).toBe(false)
  })
})

describe('a reply once it’s over', () => {
  const WARNING = '⚠️ The model returned only a silence marker for a message that needed a reply. Try again or rephrase.'

  it('has Hermes’s last word on it, or else what was written', () => {
    expect(finalWords('Here you g', ' Here you go. ')).toBe('Here you go.')
    expect(finalWords('Here you go.\n', '')).toBe('Here you go.')
  })

  it('but not Hermes’s warning in place of a marker, or of an answer that reads like one', () => {
    expect(finalWords('[SILENT]', WARNING)).toBe('[SILENT]')
    expect(finalWords('\n\nNO_REPLY', WARNING)).toBe('NO_REPLY')
    expect(finalWords('No reply.', WARNING)).toBe('No reply.')
  })

  it('nor without a last line it took for a marker, as the chat keeps it', () => {
    expect(finalWords('Your parcel’s here.\n\nNo reply.', 'Your parcel’s here.')).toBe('Your parcel’s here.\n\nNo reply.')
    expect(withoutSilence(finalWords('Friday it is.\n\nNO_REPLY', 'Friday it is.'))).toBe('Friday it is.')
  })
})

describe('quiet runs, as Hermes reads them', () => {
  it('are a marker as the whole answer', () => {
    for (const answer of ['[SILENT]', ' [silent] ', 'SILENT', 'NO_REPLY', 'no reply', '*NO_REPLY*', '.SILENT.', '[静默]', '沉默'])
      expect(isQuiet(answer), answer).toBe(true)
  })

  it('or a marker on its own first or last line', () => {
    expect(isQuiet('Nothing changed since this morning.\n[SILENT]')).toBe(true)
    expect(isQuiet('NO_REPLY\n\nInbox is empty.')).toBe(true)
  })

  it('or one that opens the answer', () => {
    expect(isQuiet('[SILENT] No new mail.')).toBe(true)
  })

  it('even wrapped as code, padded, or with invisible characters in it', () => {
    for (const answer of ['`[SILENT]`', '```\n[SILENT]\n```', '`[SILENT]` Nothing new.', '[ SILENT ]', '[\u200bSILENT]'])
      expect(isQuiet(answer), answer).toBe(true)
  })

  it('or damaged on the way: misspelt by a letter, or cut off', () => {
    for (const answer of ['[SLENT]', '[SLIENT]', '[SILENT', '[SIL', '[', '[审核]']) expect(isQuiet(answer), answer).toBe(true)
  })

  it('but not one mid-sentence, a near miss or nothing at all', () => {
    expect(isQuiet('The agent replied [SILENT] when there was nothing new.')).toBe(false)
    expect(isQuiet('Silent retry succeeded')).toBe(false)
    expect(isQuiet('[URGENT]')).toBe(false)
    expect(isQuiet('[SILVER]')).toBe(false)
    expect(isQuiet('[SLENT] and the rest of the news')).toBe(false)
    expect(isQuiet('```\n[SILENT]\nmore\n```')).toBe(false)
    expect(isQuiet('')).toBe(false)
    expect(isQuiet('Good morning! Octopuses have three hearts.')).toBe(false)
  })

  it('read from a flattened one-line excerpt too', () => {
    expect(isQuietExcerpt('[SILENT]')).toBe(true)
    expect(isQuietExcerpt('Nothing changed since this morning. [SILENT]')).toBe(true)
    expect(isQuietExcerpt('Your flight moved to 14:10.')).toBe(false)
  })
})
