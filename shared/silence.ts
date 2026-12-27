// Saying nothing. An agent with nothing to tell anyone ends its turn with a
// marker in place of a reply ("[SILENT]", "NO_REPLY"), and Hermes delivers
// nothing. Murmur reads the markers the way Hermes does (its
// gateway/response_filters.py), so what never reached Telegram isn't news
// here either, and a marker is never something a person gets to read.

// ── Markers ─────────────────────────────────────────────────────────────────

// "[审核]" ("reviewed") isn't the word for silence: it's a label Hermes saw a
// routine drift to as its whole answer, so Hermes holds it back too.
const MARKERS = new Set(['[SILENT]', 'SILENT', 'NO_REPLY', 'NO REPLY', '[静默]', '静默', '[沉默]', '沉默', '[审核]', '审核'])
const BRACKETED = [...MARKERS].filter((m) => m.startsWith('[')).sort()
const MARKER_CAP = 64

// Invisible characters a model can slip into a marker: zero-width spaces, BOMs, bidi marks.
const visible = (text: string) => text.replace(/\p{Cf}/gu, '')
// "[ SILENT ]" is "[SILENT]": only the space just inside the brackets goes.
const unpadded = (text: string) => text.replace(/\[\s+/g, '[').replace(/\s+\]/g, ']')
const canonical = (text: string) => unpadded(visible(text).trim().toUpperCase().split(/\s+/).join(' '))
// Square brackets stay, so a malformed "[SILENT" can't become "SILENT".
const edge = (ch: string) => ch !== '[' && ch !== ']' && /\p{P}/u.test(ch)

function stripEdges(text: string) {
  const chars = [...text]
  let start = 0
  let end = chars.length
  while (start < end && edge(chars[start])) start++
  while (end > start && edge(chars[end - 1])) end--
  return chars.slice(start, end).join('').trim()
}

/** Longer than any marker, stray punctuation and all. (A character is two units long at most.) */
const tooLong = (text: string) => text.length > 2 * MARKER_CAP || [...text].length > MARKER_CAP

/** Exactly a marker, give or take stray punctuation ("*NO_REPLY*"): Hermes's `is_intentional_silence_response`. */
export function isMarker(text: string | undefined, markers = MARKERS) {
  const stripped = text?.trim() ?? ''
  if (!stripped || tooLong(stripped)) return false
  const bare = stripEdges(stripped)
  return (bare === stripped ? [stripped] : [stripped, bare]).some((form) => markers.has(canonical(form)))
}

/** The text inside code formatting that wraps all of it: "`[SILENT]`", or a fenced block. */
function unwrapCode(text: string) {
  let t = text.trim()
  if (t.startsWith('```') && t.endsWith('```') && t.length >= 6) {
    const inner = t.slice(3, -3)
    // The fence's first line is its language, if any.
    t = (inner.includes('\n') ? inner.slice(inner.indexOf('\n') + 1) : inner).trim()
  }
  while (t.length >= 2 && t.startsWith('`') && t.endsWith('`')) t = t.replace(/^`+|`+$/g, '').trim()
  return t
}

// ── In a chat ───────────────────────────────────────────────────────────────

/**
 * The markers nobody writes as words. The others can be the answer ("Did Sam
 * write back?" "No reply."), so in a chat those are Hermes's to call: it hides
 * the whole reply where the agent chose to say nothing.
 */
const SIGNS = new Set(['[SILENT]', 'NO_REPLY', '[静默]', '[沉默]'])
const isSign = (text: string) => isMarker(text, SIGNS) || isMarker(unwrapCode(text), SIGNS)

/** Words still being written that could yet turn out to be one: "[SIL", or "No" so far. */
function mayBecomeSign(text: string) {
  const form = tooLong(text) ? '' : canonical(stripEdges(text.replaceAll('`', '').trim()))
  return !!form && [...SIGNS].some((sign) => sign.startsWith(form))
}

/** "[SILENT] No new mail.": one, then the words. Not a sentence about it ("[SILENT] is what I send when…"). */
const OPENING = /^\[SILENT\]\s+(?=[\p{Lu}\p{Lo}\p{N}])/u

/**
 * A reply in a chat without its markers: '' when that's all there was, or the
 * words alone where one opened or closed them (an agent answers, then adds
 * "NO_REPLY"). One in the middle stays: it's what the words are about. While
 * `streaming`, what could yet turn out to be one is left out too, so none
 * flashes by as it's written.
 */
export function withoutSilence(reply: string, streaming = false): string {
  const silent = (part: string) => isSign(part) || (streaming && mayBecomeSign(part))
  const text = reply.trim()
  if (silent(text)) return ''
  const first = text.split('\n', 1)[0]
  const opening = isSign(first) ? first : OPENING.exec(first)?.[0]
  if (opening) return withoutSilence(text.slice(opening.length).trimStart(), streaming)
  const last = text.slice(text.lastIndexOf('\n') + 1)
  // (The lines before it are done: none of those can still become one.)
  if (silent(last)) return withoutSilence(text.slice(0, -last.length).trimEnd())
  return reply
}

/** Whether a reply is only the agent's word that it has nothing to say. */
export const saysNothing = (reply: string) => !!reply.trim() && !withoutSilence(reply)
/** What stands in its place where you were waiting for an answer: shown in the chat, said on a call. */
export const NOTHING_TO_ADD = 'Nothing to add.'

/**
 * A reply's words once it's over: as Hermes gives them then, or else as they
 * were written. Hermes takes off a last line that reads as a marker, and where
 * someone was waiting and that was all, it ends the turn with a warning in its
 * place. The chat keeps the reply as written, so there what was written stands.
 */
export function finalWords(written: string, final: string) {
  const text = written.trim()
  return isMarker(text.slice(text.lastIndexOf('\n') + 1)) ? text : final.trim() || text
}

// ── In a routine ────────────────────────────────────────────────────────────
// A port of Hermes's `is_autonomous_silence_response`. Nobody's waiting on a
// run, so it's read more loosely than a chat.

/** What's inside a code span that opens the text on its line ("`[SILENT]` nothing new"), or the text as it is. */
function openingCode(text: string) {
  const fence = /^`+/.exec(text)?.[0]
  if (!fence) return text
  const close = text.indexOf(fence, fence.length)
  const inside = close === -1 ? '' : text.slice(fence.length, close)
  return close !== -1 && !inside.includes('\n') ? inside.trim() : text
}

/** One letter dropped, added, changed or swapped. */
function withinOneEdit(x: string, y: string) {
  const [a, b] = [[...x], [...y]]
  if (Math.abs(a.length - b.length) > 1) return false
  if (a.length === b.length) {
    const diffs = a.flatMap((ch, i) => (ch === b[i] ? [] : [i]))
    const [i, j] = diffs
    return diffs.length <= 1 || (diffs.length === 2 && j === i + 1 && a[i] === b[j] && a[j] === b[i])
  }
  const [short, long] = a.length < b.length ? [a, b] : [b, a]
  return long.some((_, i) => [...long.slice(0, i), ...long.slice(i + 1)].join('') === short.join(''))
}

const DAMAGED = /^\[\s*([^\s[\]]*)\s*(\]?)$/u

/**
 * The whole answer is a "[SILENT]" that came out damaged: misspelt by one
 * letter ("[SLENT]"), or cut off ("[SIL", even a lone "["). One bracketed
 * word and nothing else, so "[URGENT]" or "[SLENT] and more" is content.
 */
function isDamagedMarker(text: string) {
  const form = stripEdges(unwrapCode(visible(text).normalize('NFKC').toLowerCase()))
  const shape = tooLong(form) ? null : DAMAGED.exec(form)
  if (!shape) return false
  const [, letters, closed] = shape
  return (!closed && 'silent'.startsWith(letters)) || withinOneEdit(letters, 'silent')
}

/**
 * Did the agent decide there was nothing to report? A marker as the whole
 * answer, or on its own first or last line, or "[SILENT]" opening it, even
 * wrapped as code or damaged on the way. One buried mid-sentence is content.
 */
export function isQuiet(answer: string) {
  const text = visible(answer).trim()
  if (!text) return false
  const lines = text.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/).filter((line) => line.trim())
  const opening = canonical(openingCode(text))
  return (
    BRACKETED.some((m) => opening.startsWith(m)) ||
    isDamagedMarker(text) ||
    [text, lines[0], lines.at(-1)].some((line) => isMarker(line) || isMarker(unwrapCode(line ?? '')))
  )
}

/**
 * The same, for a one-line excerpt (Hermes's roster preview flattens line
 * breaks), where a marker that ended the answer on its own line ends the line.
 */
export function isQuietExcerpt(excerpt: string) {
  const text = excerpt.trim()
  return isQuiet(text) || BRACKETED.some((m) => text.toUpperCase().endsWith(` ${m}`))
}
