import type { Anywhere } from '@/state/anywhere'

// The rating ask: in Murmur's own app, the news can end with one quiet
// question, whether to rate Murmur where the app came from (rate-ask.tsx).
// On a computer it asks for a star on GitHub instead, and in a phone's
// browser for nothing.
// When it's asked is decided here, kept apart from the screens so it can be
// tested. It only ever follows the news, and only when the person read it to
// the end, so it never interrupts anything; a phone that's new to this Murmur
// isn't asked yet; someone who chose to rate isn't asked again; and anyone
// else not for a few months, whatever comes out in between.
//
// What the person answered is kept on the device (the rating is the device's
// store account's, not this Murmur's). Neither store says whether a rating
// was left, so "rated" here means they chose to.

export type Answer = 'rate' | 'later' | 'feedback'

/** The last time this device was asked, and what was said. */
export type Asked = { at: number; answer: Answer }

const DAY = 24 * 60 * 60 * 1000
/** How long a phone has had this Murmur before it's asked. */
export const SETTLED = 7 * DAY
/** How long before someone who didn't rate is asked again: three times a year at most, as the stores themselves allow. */
export const AGAIN = 120 * DAY

/** When this device was added to this Murmur, as Settings › Devices knows it. Undefined when it can't be said. */
export function addedAt(anywhere: Anywhere | undefined, id: string | undefined) {
  if (!id || !anywhere?.available) return undefined
  return anywhere.phones.find((phone) => phone.id === id)?.added
}

/** Whether a phone has had this Murmur long enough to be asked. Not when that can't be said. */
export const settledIn = (added: number | undefined, now: number) => added !== undefined && now - added >= SETTLED

/** Whether to ask at all: never once they've rated, and only months after a "not now" or feedback. */
export const askable = (asked: Asked | null, now: number) => !asked || (asked.answer !== 'rate' && now - asked.at >= AGAIN)

/** A computer: Murmur's desktop app, or a browser driven by a mouse. A phone or tablet's browser is asked nothing. */
export const onComputer = (desktopApp: boolean, media = (q: string) => typeof matchMedia !== 'undefined' && matchMedia(q).matches) =>
  desktopApp || media('(hover: hover) and (pointer: fine)')

// ── Kept on the device ──────────────────────────────────────────────────────

const KEY = 'murmur:rate'

export function readAsked(storage: Pick<Storage, 'getItem'> = localStorage): Asked | null {
  try {
    const kept = JSON.parse(storage.getItem(KEY) ?? 'null') as Partial<Asked> | null
    const known = kept?.answer === 'rate' || kept?.answer === 'later' || kept?.answer === 'feedback'
    return kept && known && typeof kept.at === 'number' ? { at: kept.at, answer: kept.answer! } : null
  } catch {
    return null
  }
}

/** (Storage that can't be written leaves no record: at worst the question comes once more.) */
export function keepAsked(asked: Asked, storage: Pick<Storage, 'setItem'> = localStorage) {
  try {
    storage.setItem(KEY, JSON.stringify(asked))
  } catch {
    // Nothing to do.
  }
}
