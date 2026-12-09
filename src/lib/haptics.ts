// A light tap you can feel. In Murmur's iPhone app it's the phone's own, asked
// for through the app's bridge (src/lib/native.ts); on Android it's a short
// vibration. iOS Safari has no vibration API and desktops have nothing to
// buzz, so there it does nothing. Use it for moments that land (send, Allow,
// creating an agent), never for streaming or scrolling.

import { native } from '@/lib/native'

type Haptic = 'tick' | 'success' | 'warning'

const patterns: Record<Haptic, number | number[]> = {
  tick: 10,
  success: [8, 70, 12],
  warning: [14, 90, 14],
}

const android = typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent)

export function haptic(kind: Haptic = 'tick') {
  if (native) {
    try {
      // The app plays it whenever it lands, a moment after the tap that led to it included.
      native.haptic(kind)
    } catch {
      // A build of the app that can't: the moment passes without it.
    }
    return
  }
  // Browsers refuse (and log) vibration on a page nobody has touched yet. One that has may buzz for
  // what a touch led to, however long it took (a held row's menu, an agent that took a while to make).
  if (!android || !navigator.userActivation?.hasBeenActive) return
  navigator.vibrate?.(patterns[kind])
}
