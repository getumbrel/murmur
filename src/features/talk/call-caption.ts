// The little line beside the Buddy on a call. Yours keeps the newest words.
// The agent's turns a phrase at a time, as the stage lights its first word.
import { lighting } from './spoken'
import type { Spoken } from './voice'

const LIMIT = 44
let letters: Intl.Segmenter | undefined
function graphemes(word: string) {
  letters ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  return Array.from(letters.segment(word), (part) => part.segment)
}

// Leave each space in place until we've matched the words to the stage's clock,
// even when a tag or a mark took up a word of its own.
function plain(words: string[]) {
  const spaces = (mark: string) => mark.replace(/\S/g, '')
  return words
    .join(' ')
    .replace(/[\p{Cc}\p{Cs}\p{Bidi_Control}]/gu, '')
    .replace(/<\/?[a-z][^>]*>/gi, spaces)
    .replace(/!?\[([^\]]*)\](\([^)]*\))/g, (_, label, link) => label + spaces(link))
    .replace(/^(?:#{1,6}|[-+*>])(?= )/, '')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/(^| )([*_])(\S.*?\S|\S)\2(?= |[.,!?]|$)/g, '$1$3')
    .split(' ')
}

/** Drop whole words from the front. Only the last word itself can need cutting. */
export function heardCaption(text: string) {
  const words = plain(text.split(/\s+/).filter(Boolean)).filter(Boolean)
  let line = ''
  let room = LIMIT
  for (let i = words.length - 1; i >= 0; i--) {
    const word = words[i]
    const chars = graphemes(word)
    if (chars.length > room) return line || chars.slice(-LIMIT).join('')
    line = line ? word + ' ' + line : word
    room -= chars.length + 1
  }
  return line
}

const pause = /[,;:.!?…،؛؟、。，；：！？]["'’”）)\]]*$/
type Phrase = { start: number; text: string }

// A new sentence, or the same one with its duration corrected, arrives
// as a new object. Split it just once and let it go when the call does.
const lines = new WeakMap<Spoken, ReturnType<typeof split>>()

export function spokenCaption(sentence: Spoken) {
  let line = lines.get(sentence)
  if (!line) {
    line = split(sentence)
    lines.set(sentence, line)
  }
  return line
}

/** The voice gives us seconds into this sentence, or a live line with no
 * duration. On the latter every word is lit already, right up to the last. */
function split({ text, duration }: Spoken) {
  const { words, starts, litAt } = lighting(text, duration)
  const parts = plain(words).map((word, i) => ({ word, start: starts[i], chars: graphemes(word) })).filter((p) => p.word)
  const phrases: Phrase[] = []
  for (let i = 0; i < parts.length;) {
    const { start, chars } = parts[i]
    if (chars.length > LIMIT) {
      // With no spaces the stage lights a whole line at once. Share its
      // time between the pieces by length, without putting spaces into it.
      const end = parts[i + 1]?.start ?? duration
      for (let at = 0; at < chars.length;) {
        let to = Math.min(at + LIMIT, chars.length)
        if (to < chars.length) {
          const stop = chars.slice(at, to).findLastIndex((c) => pause.test(c))
          if (stop >= 0) to = at + stop + 1
        }
        phrases.push({ start: start + (end - start) * (at / chars.length), text: chars.slice(at, to).join('') })
        at = to
      }
      i++
      continue
    }
    let end = i
    let room = LIMIT
    let stop = i
    while (end < parts.length && parts[end].chars.length <= room) {
      room -= parts[end].chars.length + 1
      if (pause.test(parts[end].word)) stop = end + 1
      end++
    }
    if (end < parts.length && stop > i) end = stop
    phrases.push({ start, text: parts.slice(i, end).map((p) => p.word).join(' ') })
    i = end
  }
  return (position: number) => {
    const { through } = litAt(position)
    const at = Math.max(0, phrases.findLastIndex((p) => p.start <= through))
    const next = phrases[at + 1]
    return { text: phrases[at]?.text, next: next && next.start - through }
  }
}
