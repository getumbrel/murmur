// A Live Activity's private words, for the widget alone. The word iOS
// reads is authenticated too: a seal for asking can't travel as working.

import { createCipheriv, randomBytes } from 'node:crypto'
import type { LiveDetail, LiveState } from '../shared/live.ts'
import { clip } from '../shared/notes.ts'

/** 1024 base64url characters, less the nonce and tag. Never trim a key.
 * If even the fixed part won't fit, send the state alone. */
export function sealLive(key: Buffer, state: LiveState, detail: LiveDetail, nonce = randomBytes(12)): string | undefined {
  let plain = JSON.stringify(detail)
  const ask = detail.ask
  for (let n = Math.min(ask?.words.length ?? 0, 140); Buffer.byteLength(plain) > 768 - 12 - 16; ) {
    if (!ask || n < 2) return undefined
    const words = clip(ask.words, --n).replace(/[\ud800-\udbff]…$/, '…')
    plain = JSON.stringify({ ...detail, ask: { key: ask.key, words } })
  }
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from('murmur-live-1 ' + state))
  return Buffer.concat([nonce, cipher.update(plain), cipher.final(), cipher.getAuthTag()]).toString('base64url')
}
