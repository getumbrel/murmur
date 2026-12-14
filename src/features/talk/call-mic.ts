// A call can change voices, replace a stalled recorder, or end while the
// permission sheet is still up. Account for every microphone it asked for,
// including one that only arrives after its owner has closed.
let borrowed = new Set<Promise<MediaStream>>()

export function callMic(constraints: MediaStreamConstraints) {
  const request = navigator.mediaDevices.getUserMedia(constraints)
  borrowed.add(request)
  return request
}

/** Called after closing the voices. A new call gets its own set immediately. */
export async function releasedMic() {
  const closing = borrowed
  borrowed = new Set()
  const streams = await Promise.allSettled(closing)
  let released = true
  for (const stream of streams) {
    if (stream.status === 'rejected') continue
    for (const track of stream.value.getTracks()) {
      // A replacement can still be taking over from the previous track.
      if (track.readyState === 'live') track.stop()
      if (track.readyState !== 'ended') released = false
    }
  }
  return released
}
