// Who Murmur's relays let in, as it's said between a Murmur, a phone and the
// gate (gate/README.md). Umbrel runs three relay servers for Anywhere
// (docs/ANYWHERE.md). They're for Murmur, not for anything that speaks the
// same library, so each relay asks the gate about whoever connects, and the
// gate knows only what Murmurs have told it:
//
//   A Murmur vouches for itself and its phones, signed with its own key
//   (which is its id, so the signature is the proof), and says again daily.
//   A phone that has only a code gets in for a few minutes by showing a
//   scramble of that code, which its Murmur left with the gate when it made it.
//
// Anyone can run a Murmur, so this keeps out what isn't Murmur and nothing
// more. The gate is never told a name or an address, keeps ids only scrambled
// (`hashed`), and can't turn what a phone shows it back into the code.
//
// This file is the words both sides use: the server’s (anywhere.ts)
// and the gate's (gate/). The apps say the phone's part themselves
// (ios/MurmurKit Anywhere.swift, android/relay Anywhere.kt): `proofOf`.

import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'

const ID = /^[0-9a-f]{64}$/
const HEX = /^[0-9a-f]{64}$/

const sha = (text: string) => createHash('sha256').update(text).digest('hex')

/** An id as the gate keeps it. */
export const hashed = (id: string) => sha(`murmur-gate-id:${id}`)
/** What a phone shows for a code: its 69 letters, scrambled. */
export const proofOf = (letters: string) => sha(`murmur-gate-proof:${letters.toLowerCase()}`)
/** What a Murmur leaves with the gate for a code: the scramble of what the phone will show. */
export const claimOf = (proof: string) => sha(`murmur-gate-claim:${proof}`)

/** The most phones one Murmur vouches for, and codes it has out. */
export const MAX_PHONES = 32
export const MAX_CLAIMS = 4
/** How far a vouch's time may be from the gate's. */
export const SKEW_MS = 5 * 60_000

export type Vouch = {
  v: 1
  /** The Murmur's id. */
  id: string
  /** When it was said (ms). */
  at: number
  /** Its phones' ids. */
  phones: string[]
  /** `claimOf` each code it has out. */
  claims: string[]
}

/** What's sent: the vouch as the text that was signed, and the signature. */
export type Signed = { body: string; sig: string }

const SAYS = 'murmur-gate-vouch\n'
// An Ed25519 key as Node reads it: these few bytes, then the key's own 32.
const PRIVATE = Buffer.from('302e020100300506032b657004220420', 'hex')
const PUBLIC = Buffer.from('302a300506032b6570032100', 'hex')

/** A Murmur's id from its key: the library's own id for it, worked out without the library. */
export function idOf(key: Buffer) {
  const mine = createPrivateKey({ key: Buffer.concat([PRIVATE, key]), format: 'der', type: 'pkcs8' })
  return createPublicKey(mine).export({ format: 'der', type: 'spki' }).subarray(PUBLIC.length).toString('hex')
}

/** A vouch, signed with the Murmur's own key. */
export function signVouch(key: Buffer, vouch: Omit<Vouch, 'v' | 'id'>): Signed {
  const body = JSON.stringify({ v: 1, id: idOf(key), ...vouch } satisfies Vouch)
  const mine = createPrivateKey({ key: Buffer.concat([PRIVATE, key]), format: 'der', type: 'pkcs8' })
  return { body, sig: sign(null, Buffer.from(SAYS + body), mine).toString('base64url') }
}

/** What a signed vouch says, when it's well formed, in time, and signed by the id it names. Null otherwise. */
export function readVouch(signed: unknown, now = Date.now()): Vouch | null {
  const { body, sig } = (signed ?? {}) as Partial<Signed>
  if (typeof body !== 'string' || typeof sig !== 'string' || body.length > 8192 || sig.length > 128) return null
  let said: Vouch
  try {
    said = JSON.parse(body) as Vouch
  } catch {
    return null
  }
  if (said?.v !== 1 || typeof said.id !== 'string' || !ID.test(said.id)) return null
  if (typeof said.at !== 'number' || Math.abs(now - said.at) > SKEW_MS) return null
  if (!Array.isArray(said.phones) || said.phones.length > MAX_PHONES || !said.phones.every((p) => typeof p === 'string' && ID.test(p))) return null
  if (!Array.isArray(said.claims) || said.claims.length > MAX_CLAIMS || !said.claims.every((c) => typeof c === 'string' && HEX.test(c))) return null
  try {
    const theirs = createPublicKey({ key: Buffer.concat([PUBLIC, Buffer.from(said.id, 'hex')]), format: 'der', type: 'spki' })
    if (!verify(null, Buffer.from(SAYS + body), theirs, Buffer.from(sig, 'base64url'))) return null
  } catch {
    return null
  }
  return { v: 1, id: said.id, at: said.at, phones: said.phones, claims: said.claims }
}
