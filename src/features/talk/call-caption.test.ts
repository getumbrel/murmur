// What fits next to the Buddy, and when a phrase makes way for the next one.
import { describe, expect, it } from 'vitest'
import { heardCaption, spokenCaption } from './call-caption'
import { lighting } from './spoken'

const sentence = (text: string, duration = 10) => ({ text, id: 1, startedAt: 0, duration })
const letters = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

describe('the words on a call', () => {
  it('keeps one plain line, without marks, controls or the address behind a link', () => {
    const text = '  **Take**\t\n<i class="note">the</i> [train](https://example.org)\x00 \u202e_now_! '
    expect(heardCaption(text)).toBe('Take the train now!')
    expect(spokenCaption(sentence(text))(0)).toEqual({ text: 'Take the train now!', next: undefined })
    expect(heardCaption(' \n\x00\x7f\x80')).toBe('')
  })

  it('drops whole words from the front in the order they were said', () => {
    const last = 'meet outside the station at seven tomorrow'
    expect(heardCaption('Please ' + last)).toBe(last)
    const arabic = 'تعال لنلتقي عند المحطة في الساعة السابعة'
    expect(heardCaption('من فضلك ' + arabic)).toBe(arabic)
  })

  it('counts a family, a flag, a skin tone and a letter with its accent as one each', () => {
    const end = '👩‍👩‍👧‍👦🇹🇭👍🏽e\u0301'
    const full = 'a'.repeat(40) + end
    expect(heardCaption('old ' + full)).toBe(full)
    expect(heardCaption('👩‍👩‍👧‍👦'.repeat(70))).toBe('👩‍👩‍👧‍👦'.repeat(44))
    expect(spokenCaption(sentence(full + 'b'))(0).text).toBe(full)
    expect(spokenCaption(sentence(full))(0).next).toBeUndefined()
  })

  it('breaks after punctuation and follows the lit word through the whole sentence', () => {
    const first = 'We can leave after lunch,'
    const text = first + ' take a train to the coast and walk to the beach before the sun goes down.'
    const { words, litAt } = lighting(text, 10)
    const line = spokenCaption(sentence(text))
    const phrases: string[] = []
    let start = 0
    for (let ms = 0; ms <= 10000; ms++) {
      const clock = ms / 1000
      const { text: phrase } = line(clock)
      const { count } = litAt(clock)
      if (phrase !== phrases.at(-1)) {
        expect(count).toBe(start + 1)
        expect([...letters.segment(phrase)].length).toBeLessThanOrEqual(44)
        phrases.push(phrase)
        start += phrase.split(' ').length
      }
      if (count > start) throw new Error('The light passed the last word on the phone')
    }
    expect(phrases[0]).toBe(first)
    expect(phrases.join(' ').split(' ')).toEqual(words)
    expect(spokenCaption(sentence(text, 0))(0).text).toBe(phrases.at(-1))
  })

  it.each(['明天我们一起坐火车去海边吧，', '明日はみんなで海へ行きましょう。'])('keeps every character without adding spaces in %s', (part) => {
    const text = part.repeat(8)
    const line = spokenCaption(sentence(text))
    let joined = ''
    for (let at = 0; at < 10;) {
      const { text: phrase, next } = line(at)
      expect(phrase.length).toBeLessThanOrEqual(44)
      joined += phrase
      if (next === undefined) break
      expect(next).toBeGreaterThan(0)
      at += next + 0.001
    }
    expect(joined).toBe(text)
    expect(heardCaption(text)).toBe(text.slice(-44))
  })
})
