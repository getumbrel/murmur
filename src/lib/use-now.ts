import { useEffect, useState } from 'react'

/** The time, ticking only while something's counting on it: every second, or as often as it says. */
export function useNow(active: boolean, every = 1000) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!active) return
    // From now, not from whenever it was last asked: a code that took a while to come says ten minutes, not eleven.
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), every)
    return () => clearInterval(t)
  }, [active, every])
  return now
}
