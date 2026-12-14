/** Messages you said on a call rather than typed, this visit: the thread marks them with a small waveform. */
export const spokenIds = new Set<string>()

/**
 * How far up its box a long sentence has moved: whole lines, so the line being said stays a third
 * of the way down and the one that leaves fades out whole, and never past the sentence's end.
 */
export function reelShift(wordTop: number, room: number, height: number, line: number) {
  return Math.max(0, Math.ceil(Math.min(wordTop - room / 3, height - room) / line) * line)
}

/** The stage and the phone follow the same word. Longer words take longer to
 * say, punctuation leaves a pause, and the light leads the sound by a beat. */
export function lighting(text: string, duration: number) {
  const words = text.split(/\s+/).filter(Boolean)
  const weight = (w: string) => w.replace(/[^\p{L}\p{N}]/gu, '').length + 2 + (/[,;:]$/.test(w) ? 4 : /[.!?…]$/.test(w) ? 7 : 0)
  const total = words.reduce((s, w) => s + weight(w), 0)
  let acc = 0
  const starts = words.map((w) => {
    const at = (acc / total) * duration * 0.96
    acc += weight(w)
    return at
  })
  function litAt(position: number) {
    const through = position + 0.04
    let count = 0
    while (count < starts.length && starts[count] <= through) count++
    return { count, through }
  }
  return { words, starts, litAt }
}
