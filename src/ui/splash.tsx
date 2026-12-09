import { useEffect, useState, type CSSProperties } from 'react'
import { native } from '@/lib/native'
import { MurmurMark } from './brand'

// What's up while Murmur finds out where things stand: its colour, and for a
// slow start the mark. More than one thing can be waited on in turn (who's
// signed in, whether Hermes answers, the agents), and each draws this while it
// waits: they keep one clock between them, so it's one mark rising once,
// whoever is drawing it.

/** When the wait now under way began. None while no splash is up. */
let began: number | undefined
let up = 0
/** A page's first wait, in Murmur's own app, began when the app says it did. */
let first = true
/** How long before the page was asked for the app's clock may have started: a new web view can take a few seconds to. */
const STALE_MS = 15_000

function waited() {
  const now = Date.now()
  if (began === undefined) {
    // In Murmur's own app the launch colour is over the page until this draws, with the same mark rising in the same
    // place on a clock the app says (coveredSince). This keeps that clock, so the mark is wherever the app's has got
    // to, and one becomes the other.
    // (Only a clock from around when this page was asked for: one from long before is an earlier page's, which the
    // app couldn't see being loaded again.)
    const since = first ? native?.coveredSince : undefined
    began = since && since <= now && performance.timeOrigin - since < STALE_MS ? since : now
  }
  first = false
  return now - began
}

/** Quick loads see nothing; slow ones see the mark rise in, breathing and blinking (`.splash-mark` in styles.css). */
export function Splash() {
  // (A delay in the past starts the rise part of the way through, or over.)
  const [delay] = useState(() => 350 - waited())
  useEffect(() => {
    up += 1
    return () => {
      up -= 1
      // The next to wait takes over in the same breath. With nobody left, the wait is over, and a later one starts afresh.
      setTimeout(() => {
        if (!up) began = undefined
      }, 100)
    }
  }, [])
  return (
    // A touch above centre, where the eye rests.
    <div className="splash grid h-dvh place-items-center bg-bg pb-[6vh] safe-x-centred" role="status" aria-busy="true" aria-label="Loading Murmur">
      <div className="splash-mark" style={{ '--splash-delay': `${delay}ms` } as CSSProperties}>
        <MurmurMark size={48} breathe label="" />
      </div>
    </div>
  )
}
