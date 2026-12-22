// On iOS 27.2, with the app in front, WebKit switches its audio off and on again when the last thing playing ends,
// even with the microphone open (its check for the background is the wrong way round; fixed in WebKit's 330401@main).
// In a call that's after every sentence of some voices, and sometimes as it picks up, which a car might not ride out.
// Something always playing prevents it: silence, for as long as the call has the microphone.

import { isIOS } from './ios'

/** Seconds. Anything over 0.95 s, WebKit would show as Now Playing from the start of the call. */
const LENGTH = 0.9
const RATE = 8000

/** A mono 8-bit WAV of nothing. */
function silence() {
  const size = LENGTH * RATE
  const n = (value: number, bytes: number) => String.fromCharCode(...Array.from({ length: bytes }, (_, i) => (value >> (8 * i)) & 255))
  const format = n(1, 2) + n(1, 2) + n(RATE, 4) + n(RATE, 4) + n(1, 2) + n(8, 2)
  return `data:audio/wav;base64,${btoa(`RIFF${n(36 + size, 4)}WAVEfmt ${n(16, 4)}${format}data${n(size, 4)}${'\x80'.repeat(size)}`)}`
}

/** Call it first thing in the tap that starts the call. What it returns lets go, once the microphone has been. */
export function holdAudio() {
  if (!isIOS()) return () => {}
  const el = new Audio(silence())
  el.loop = true
  void el.play().catch(() => {})
  return () => {
    el.pause()
    el.removeAttribute('src')
    el.load()
  }
}
