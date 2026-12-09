// ── Who came along ──────────────────────────────────────────────────────────
// Choosing an existing Hermes notes it here, so the app (on the far side of a
// reload, perhaps) greets its agents once. So does the first open of a Murmur
// that's already in use, in Murmur's own app (first-open.ts). Per tab, and gone
// once shown. On its own, without the gathering itself, so the app's gate can
// note it without carrying the screen.

const ARRIVED = 'murmur:arrived'

/** The Hermes chosen (when one was), and how many chats came along with its agents. */
export type Arrival = { name?: string; chats?: number }

export function markArrived(arrival: Arrival) {
  try {
    sessionStorage.setItem(ARRIVED, JSON.stringify(arrival))
  } catch {
    // Private mode: the app goes straight home instead.
  }
}

export function readArrived(): Arrival | null {
  try {
    return JSON.parse(sessionStorage.getItem(ARRIVED) ?? 'null') as Arrival | null
  } catch {
    return null
  }
}

export function clearArrived() {
  try {
    sessionStorage.removeItem(ARRIVED)
  } catch {
    // Nothing kept.
  }
}
