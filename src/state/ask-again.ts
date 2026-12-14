// Questions Murmur's server is keeping, to ask again when a model that hit
// its limit is back (server/ask-again.ts). The server holds them so they
// survive closed tabs and sleeping phones; here is only what it says it has,
// so every device shows the same thing on a chat's resting note.

import { requestId } from '@shared/chat-wire.ts'
import { bytesToHex } from '@noble/hashes/utils.js'
import { sha256 } from '@noble/hashes/sha2.js'
import type { LiveWait } from '@shared/live.ts'
import { create } from 'zustand'
import { HERMES_GONE, agentIdOn, cardOwner, profileOf } from '@/hermes/instance'
import { SESSION_CHECK, hermesHeaders } from '@/hermes/rest'

type Held = LiveWait & { profile: string; chat: string; at: number; row?: number }

/** A kept question: when it'll be asked (ms), and which message it is (Hermes's row) when the server said. */
export type Kept = { at: number; row?: number; pending?: boolean; wait?: LiveWait }

function owner(agent: string) {
  const place = cardOwner(agent)
  if (!place) throw new Error('ask-again')
  return place.hermes
}

export function waitKey(agent: string, chat: string) {
  const place = cardOwner(agent)
  return place ? JSON.stringify([place.hermes, place.profile, chat]) : ''
}

export function waitOwner(key: string) {
  if (!key.startsWith('[')) return
  const [hermes, profile, chat] = JSON.parse(key) as [string | null, string, string]
  const agent = agentIdOn(hermes, profile)
  if (key === waitKey(agent, chat)) return { agent, chat }
}

/** The same chat id can be open on several Hermes. */
export const useAskAgain = create<{ held: Record<string, Kept> }>(() => ({ held: {} }))

/** Whether the question kept for a chat is this message: a later one that stopped the same way isn't. */
export const isKept = (kept: Kept | undefined, row: number | undefined) => !!kept && (kept.row == null || kept.row === row)

class Refused extends Error {}

async function murmur<T>(hermes: string | null, method: string, path: string, body?: unknown, operation?: string): Promise<T> {
  const res = await fetch(path, {
    method,
    cache: 'no-store',
    signal: !operation && method === 'GET' ? AbortSignal.timeout(8000) : undefined,
    headers: hermesHeaders({
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(operation && { 'murmur-operation': operation }),
      ...(operation && method === 'POST' && { prefer: 'return=minimal' }),
    }, hermes),
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = (await res.json().catch(() => null)) as { error?: unknown } | null
  if (data?.error === 'hermes_gone') window.dispatchEvent(new Event(HERMES_GONE))
  if (res.status === 401 && data?.error === 'signed_out') window.dispatchEvent(new Event(SESSION_CHECK))
  if (res.status >= 400 && res.status < 500) throw new Refused('ask-again')
  if (!res.ok || !data) throw new Error('ask-again')
  return data as T
}

/**
 * How many times each chat's question was kept or let go from here. What the
 * server said it had before one of those began, or while it was on its way,
 * is older than what's shown: a look that crosses one leaves that chat alone.
 */
const reads = new Map<string, number>()
const changes = new Map<string, number>()
const latest = new Map<string, string>()
const unsettled = new Map<string, number>()
async function settling<T>(chat: string, change: () => Promise<T>) {
  changes.set(chat, (changes.get(chat) ?? 0) + 1)
  unsettled.set(chat, (unsettled.get(chat) ?? 0) + 1)
  try {
    return await change()
  } finally {
    changes.set(chat, (changes.get(chat) ?? 0) + 1)
    const left = unsettled.get(chat)! - 1
    if (left) unsettled.set(chat, left)
    else {
      unsettled.delete(chat)
      latest.delete(chat)
    }
  }
}

/** What the server is keeping for the Hermes an agent lives on. A blip leaves what's shown as it is. */
export async function refreshAskAgain(agentId: string, chats: string[]) {
  const keys = chats.map((chat) => waitKey(agentId, chat))
  const before = new Map(keys.map((chat) => {
    const read = (reads.get(chat) ?? 0) + 1
    reads.set(chat, read)
    return [chat, { change: changes.get(chat) ?? 0, read }]
  }))
  try {
    const { held } = await murmur<{ held: Held[] }>(owner(agentId), 'GET', '/murmur/ask-again')
    const now: Record<string, Kept> = Object.fromEntries(held.filter((h) => h.profile === profileOf(agentId))
      .map((h) => [waitKey(agentId, h.chat), { at: h.at, row: h.row, wait: { id: h.id, now: h.now } }]))
    // Only these chats are known to be on that Hermes: the rest stay as they were.
    useAskAgain.setState((s) => {
      const next = { ...s.held }
      for (const chat of keys) {
        const start = before.get(chat)!
        if (unsettled.has(chat) || (changes.get(chat) ?? 0) !== start.change || reads.get(chat) !== start.read) continue
        if (now[chat]) next[chat] = now[chat]
        else delete next[chat]
      }
      return { held: next }
    })
  } catch {
    // The next look will tell.
  }
}

const confirming = new WeakMap<Kept, Promise<Kept>>()
const pressing = new Map<string, { action: string; done: Promise<void> }>()
type Outcome = { ok?: boolean; result?: string; id?: string; now?: false }
type Check = { held: Held[]; outcome?: Outcome }

function lookup(agent: string, operation?: string) {
  return murmur<Check>(owner(agent), 'GET', '/murmur/ask-again', undefined, operation)
}

// An operation lookup waits for the write itself. At eight seconds
// read the list independently, leaving the write and its receipt alone.
async function watching<T>(agent: string, chat: string, operation: string, show: (check: Check) => void, write: () => Promise<T>) {
  const key = waitKey(agent, chat)
  latest.set(key, operation)
  let pending = true
  const timer = setTimeout(async () => {
    const check = await lookup(agent).catch(() => undefined)
    if (pending && latest.get(key) === operation && key === waitKey(agent, chat) && check && Array.isArray(check.held)) show(check)
  }, 8000)
  try {
    return await write()
  } finally {
    pending = false
    clearTimeout(timer)
  }
}

// A lost response and a lost request look alike. Ask for the receipt
// first. Only an unchanged wait permits one more copy of the same POST.
async function control(agent: string, chat: string, path: string, body: unknown, operation: string, was?: Kept) {
  const hermes = owner(agent)
  const profile = profileOf(agent)
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await murmur<Outcome>(hermes, 'POST', path, body, operation)
      return { result, check: undefined }
    } catch (error) {
      if (error instanceof Refused || (was && !was.wait?.id)) throw error
      const check = await murmur<Check>(hermes, 'GET', '/murmur/ask-again', undefined, operation)
      if (!Array.isArray(check.held)) throw error
      const row = check.held.find((h) => h.chat === chat && h.profile === profile)
      if (attempt || check.outcome || (was ? row?.id !== was.wait?.id : !!row)) return { result: check.outcome, check }
    }
  }
}

function reconcile(key: string, was: Kept | undefined, agent: string, chat: string, check: Check) {
  const row = check.held.find((h) => h.chat === chat && h.profile === profileOf(agent))
  const current = useAskAgain.getState().held[key]
  if (current && current !== was) return
  if (!row) {
    forget(key)
    return
  }
  const kept = { at: row.at, row: row.row, wait: { id: row.id, now: row.now } }
  useAskAgain.setState((s) => ({ held: { ...s.held, [key]: kept } }))
  return kept
}

/** Keep immediately. If the response goes missing, only the receipt
 * for this POST can identify the wait, even at the same row and time. */
export function askAgainAt(agent: string, chat: string, at: number, row?: number) {
  const key = waitKey(agent, chat)
  if (!key || pressing.has(key)) return Promise.reject(new Error('ask-again'))
  const before = useAskAgain.getState().held[key]
  const pending = { at, row, pending: true }
  const operation = requestId()
  useAskAgain.setState((s) => ({ held: { ...s.held, [key]: pending } }))
  const request = settling(key, async () => {
    let visible: Kept | undefined = pending
    const body = { profile: profileOf(agent), chat, at, row }
    const { result: receipt, check } = await watching(agent, chat, operation, (read) => {
      if (useAskAgain.getState().held[key] === visible) visible = reconcile(key, visible, agent, chat, read)
    }, () => control(agent, chat, '/murmur/ask-again', body, operation, before))
    if (check) {
      const actual = check.held.find((h) => h.chat === chat && h.profile === profileOf(agent))
      if (!actual || actual.id !== receipt?.id) {
        if (latest.get(key) === operation) reconcile(key, visible, agent, chat, check)
        throw Error('ask-again')
      }
    }
    if (!receipt?.id) throw Error('ask-again')
    const kept = { at, row, wait: { id: receipt.id, now: receipt.now } }
    if (latest.get(key) === operation && pressing.get(key)?.action !== 'cancel') {
      useAskAgain.setState((s) => s.held[key] === visible ? { held: { ...s.held, [key]: kept } } : s)
    }
    return kept
  })
  confirming.set(pending, request)
  return request.then(() => {}, (error) => {
    if (useAskAgain.getState().held[key] === pending) {
      forget(key)
      throw error
    }
    // A press that overtook confirmation reports its own failure.
    if (!pressing.has(key)) throw error
  })
}

// A lost submit can leave a saved turn in place of the wait. Its page
// needs the new history even if the operation could not be confirmed.
export class MissingWait extends Error {}

function press(agent: string, chat: string, action: 'now' | 'cancel', awaitHold: boolean, expected?: Kept, checked?: () => void) {
  const key = waitKey(agent, chat)
  const prior = pressing.get(key)
  const current = () => useAskAgain.getState().held[key]
  const original = current()
  if (prior) return prior.action === action ? prior.done : Promise.reject(Error('ask-again'))
  if (expected && original !== expected) return Promise.reject(Error('ask-again'))
  if (!original) return action === 'cancel' ? Promise.resolve() : Promise.reject(Error('ask-again'))
  const cancel = action === 'cancel'
  if (cancel) forget(key)
  const done = settling(key, async () => {
    const was = original.pending ? awaitHold && await confirming.get(original) : original
    if (!was || (!cancel && (current() !== was || was.wait?.now === false)) || key !== waitKey(agent, chat)) throw Error('ask-again')
    const operation = requestId()
    const body = was.wait?.id ? { chat, id: was.wait.id } : { chat, at: was.at }
    let visible: Kept | undefined = cancel ? undefined : was
    const response = await watching(agent, chat, operation, (read) => {
      if (current() !== visible) return
      visible = reconcile(key, visible, agent, chat, read)
      checked?.()
    }, () => control(agent, chat, '/murmur/ask-again/' + action, body, operation, was)).catch(() => undefined)
    const result = response?.result
    let check = response?.check
    // A bare OK is enough only on the original Cancel response.
    // A lookup must explicitly confirm cancellation of this operation.
    const cancelled = result?.ok && (result.result === 'cancelled' || (!check && result.result == null))
    if (cancel ? cancelled : result?.result === 'accepted') {
      if (current() === visible && visible?.wait?.id === was.wait?.id) forget(key)
      return
    }
    if (!check && result && (cancel || result.result === 'unreachable')) check = await lookup(agent, operation).catch(() => undefined)
    if (check && Array.isArray(check.held)) {
      reconcile(key, visible, agent, chat, check)
      if (!cancel && !current()) throw new MissingWait('ask-again')
    } else if (cancel && result?.result !== 'tooLate' && !current()) {
      useAskAgain.setState((s) => ({ held: { ...s.held, [key]: was } }))
    } else if (!cancel && result?.result === 'stale' && current() === visible && visible?.wait?.id === was.wait?.id) forget(key)
    throw Error('ask-again')
  }).finally(() => pressing.delete(key))
  pressing.set(key, { action, done })
  return done
}

export function dontAskAgain(agent: string, chat: string, expected?: Kept, checked?: () => void) {
  return press(agent, chat, 'cancel', true, expected, checked)
}

export function tryKept(agent: string, chat: string, awaitHold = false, expected?: Kept, checked?: () => void) {
  return press(agent, chat, 'now', awaitHold, expected, checked)
}

export function pendingPress(agent: string, chat: string) {
  return pressing.get(waitKey(agent, chat))?.done
}

function forget(chat: string) {
  useAskAgain.setState((s) => {
    const { [chat]: _, ...held } = s.held
    return { held }
  })
}

/** A question the server cut away but couldn't put back. The page keeps
 * the words before acknowledging them. Only one receipt can win. */
export async function recoveredQuestion(agentId: string, chat: string) {
  type Question = { key: string; row: number; text: string; submission?: string }
  const { question } = await murmur<{ question?: Question }>(owner(agentId), 'POST', '/murmur/ask-again/recover', {
    chat, profile: profileOf(agentId),
  })
  return question
}

export async function tookQuestion(agentId: string, chat: string, key: string, receipt: string, row: number, text: string) {
  const { ok } = await murmur<{ ok: boolean }>(owner(agentId), 'POST', '/murmur/ask-again/taken', {
    chat, profile: profileOf(agentId), key, receipt, row, hash: bytesToHex(sha256(new TextEncoder().encode(text))),
  })
  if (typeof ok !== 'boolean') throw new Error('ask-again')
  return ok
}

export function shownQuestion(agentId: string, chat: string, key: string, receipt: string) {
  return murmur(owner(agentId), 'POST', '/murmur/ask-again/taken', {
    chat, profile: profileOf(agentId), key, receipt, shown: true,
  })
}
