import { useEffect, useState } from 'react'

// When Add a device looks for the device, and how the moment it arrives is
// played: pure, so they can be tested.

/** While a live code is on screen and the page is in front, the device is looked for this often (ms)… */
export const WATCH_FAST_MS = 500
/** …and otherwise this often. (A page that's away isn't asked at all: react-query holds off in the background.) */
export const WATCH_MS = 2000

/** How often to look for the device. */
export const watchEvery = ({ live, visible }: { live: boolean; visible: boolean }) => (live && visible ? WATCH_FAST_MS : WATCH_MS)

/**
 * How the arrival plays: in full when it's seen as it happens, shorter when it happened while the page was away
 * (it waits until it's back), and as a cross-fade under reduced motion.
 */
export type Moment = 'full' | 'short' | 'still'
export const momentFor = ({ reduced, missed }: { reduced: boolean; missed: boolean }): Moment => (reduced ? 'still' : missed ? 'short' : 'full')

/** Whether the page is in front, kept up to date. */
export function useVisible() {
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden)
  useEffect(() => {
    const on = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', on)
    return () => document.removeEventListener('visibilitychange', on)
  }, [])
  return visible
}

/** The code as it's copied and opened by a link: lowercase, the way people have seen it (the picture holds it in capitals). */
export const typedForm = (code: string) => (/^MURMUR:/.test(code) ? code.toLowerCase() : code)
