import { decodeQR } from 'qr/decode.js'

// Murmur's code reader (decode.ts), off the page's own thread, so the screen
// stays smooth while a frame is read. It's handed a picture and answers with
// what the code there says and where its corners are, or nothing.

export type Ask = { id: number; width: number; height: number; data: Uint8ClampedArray }
export type Answer = { id: number; text?: string; corners?: { x: number; y: number }[] }

// (Typed by hand: the worker's own library of types would change the page's for the whole project.)
const scope = self as unknown as { onmessage: (e: MessageEvent<Ask>) => void; postMessage: (answer: Answer) => void }

scope.onmessage = ({ data: ask }) => {
  let corners: Answer['corners']
  try {
    const text = decodeQR(ask, {
      pointsOnDetect: (points) => {
        corners = points.bounds.map((p) => ({ x: p.x, y: p.y }))
      },
    })
    scope.postMessage({ id: ask.id, text, corners } satisfies Answer)
  } catch {
    // No code in this picture (the usual answer).
    scope.postMessage({ id: ask.id } satisfies Answer)
  }
}
