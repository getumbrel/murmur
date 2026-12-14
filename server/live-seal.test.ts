// The same examples the phone opens, including the two it must refuse.

import { createDecipheriv } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { questionTag, type LiveDetail, type LiveState } from '../shared/live.ts'
import { sealLive } from './live-seal.ts'

const examples = JSON.parse(readFileSync(new URL('../shared/live-seal-vectors.json', import.meta.url), 'utf8'))
const key = Buffer.from(examples.key, 'base64url')

it('recognizes a question without sending its key', () => {
  expect(questionTag(examples.question.key)).toBe(examples.question.q)
})

function open(state: LiveState, sealed: string) {
  const bytes = Buffer.from(sealed, 'base64url')
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
  cipher.setAAD(Buffer.from('murmur-live-1 ' + state))
  cipher.setAuthTag(bytes.subarray(-16))
  return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString()
}

it('seals and opens the exact bytes, and refuses a changed state or seal', () => {
  for (const v of examples.vectors) {
    expect(open(v.state, v.sealed)).toBe(v.plain)
    expect(sealLive(key, v.state, v.detail, Buffer.from(v.nonce, 'base64url'))).toBe(v.sealed)
    expect(sealLive(key, v.state, v.detail)).not.toBe(sealLive(key, v.state, v.detail))
  }
  for (const v of examples.mustFail) expect(() => open(v.state, v.sealed)).toThrow()
})

it('clips by bytes without offering a blind yes, or omits an impossible seal', () => {
  const detail: LiveDetail = { v: 1, ask: { key: 'k', words: '日'.repeat(500), answers: ['once', 'deny'] } }
  const sealed = sealLive(key, 'asking', detail)!
  expect(sealed.length).toBeLessThanOrEqual(1024)
  expect(JSON.parse(open('asking', sealed)).ask).toEqual({ key: 'k', words: expect.stringMatching(/^日+…$/) })
  expect(sealLive(key, 'asking', { v: 1, doing: 'x'.repeat(800) })).toBeUndefined()
})
