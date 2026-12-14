// A question kept for when the model is back, asked again by Murmur's server.
//
//   GET  /murmur/ask-again         → {held: [{profile, chat, at, row, id, now?}]}: this Hermes's kept questions
//   POST /murmur/ask-again         {profile, chat, at} → {ok, id, now?}: keep this chat's last question, to ask
//                                  again once the limit lifts at `at` (ms)
//   POST /murmur/ask-again/cancel  {chat, id} → {ok, result: "cancelled" | "tooLate" | "stale", live?}
//   POST /murmur/ask-again/recover {profile, chat} → {question?}: words cut away and never saved again
//   POST /murmur/ask-again/taken   {profile, chat, key, receipt} → {ok}: one page took those words
//   POST /murmur/ask-again/now     {chat, id} → {result, live?}: try this wait early
//   Pages can still name a wait by at, or cancel by chat alone.
//
// A reply that stops at a plan's limit says when the model is back
// (src/features/chat/errors.ts). The person can ask Murmur to try again then,
// and it has to hold with every tab closed and the phone asleep, so the
// server keeps it (DATA_DIR/ask-again.json) and asks, a minute after the
// limit lifts: the chat's last message again, in its place, the way Try
// again does it. The reply lands like any other, and notifications.ts tells
// the person's devices.
//
// It only ever asks what the person already asked. Before it does, it reads
// the chat: if its last word isn't still that stopped reply (they wrote
// something since, tried again, deleted it), the question is let go, quietly.
// A limit that hasn't lifted after all is waited out once more; after that
// it's let go, and the note in the chat says when the model is back, as before.

import { createHash, randomBytes } from 'node:crypto'
import type { LiveWait } from '../shared/live.ts'
import { requestId, SubmissionMismatch } from '../shared/chat-wire.ts'
import type http from 'node:http'
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { dataDir } from './config.ts'
import { hermesById, onDrop, requestTarget } from './connection.ts'
import type { Hermes } from './hermes.ts'
import { readJson, sendJson } from './http.ts'
import { currentWork, tellRetry, type WaitCheck } from './notifications.ts'
import { openSocket, type HermesEvent, type HermesSocket } from './socket.ts'

/** What the app sees. */
export type Held = LiveWait & { profile: string; chat: string; at: number; row?: number }

const waitId = () => randomBytes(16).toString('base64url')
const waitOf = ({ id, now }: LiveWait): LiveWait => ({ id, now })
// An id, even an obsolete one, never falls back to matching the time.
const names = (h: Held, which: string | number) => typeof which === 'string' ? h.id === which : h.at === which

type Saved = Held & {
  operation?: string
  /** The Hermes (connection id) it's on. */
  connection: string
  /** How many times it's been asked again already. */
  tries: number
  /** The message it is (Hermes's row), so a later one is never asked in its place. */
  row?: number
  digest?: string
}

type Row = {
  id: number
  role: string
  content?: string | null
  display_kind?: string | null
  display_content?: string | null
  display_metadata?: { error_surface?: unknown; submission_id?: string } | null
  pictures?: unknown[]
  submission_id?: string
  timestamp?: number
}

/** The little of a Hermes this needs. */
export type AskHermes = Pick<Hermes, 'read'> & {
  /** Only a gateway can compare a revision as it rewinds. */
  canTryNow?: () => Promise<boolean | undefined>
  /** A lost submit reply can leave Hermes still writing the turn. */
  busy?: (chat: string, profile: string) => Promise<boolean | undefined>
  /** A socket for one asking (socket.ts), closed when the reply is over. */
  open: (handlers: { onEvent: (event: HermesEvent) => void; onOpen: () => void }) => HermesSocket
}

export type Deps = {
  hermes: (connection: string) => AskHermes | null
  /** Where questions are kept between restarts. */
  file: () => string
  now?: () => number
  tell?: ((...args: Parameters<typeof tellRetry>) => void) & { keep?: typeof tellRetry.keep }
}

/** After the limit lifts, so the service's clock and this one can disagree a little. */
export const MARGIN_MS = 60_000
/** A limit this far off isn't one to wait for. */
export const FURTHEST_MS = 31 * 24 * 60 * 60_000
/** Found this long after its time (the server was off): too late to be what the person meant. */
export const TOO_LATE_MS = 24 * 60 * 60_000
/** Asked this many times, with the limit still there each time, it's let go. */
export const TRIES = 2
/** Hermes out of reach, or the chat busy: looked at again this often, this many times. */
export const RETRY_MS = 60_000
export const REACH_TRIES = 5
/** How long a reply may take (Hermes waits out a limit by itself for up to twenty minutes). */
export const REPLY_MS = 45 * 60_000

const keyOf = (connection: string, chat: string) => `${connection}\n${chat}`
const q = encodeURIComponent

/** When a limit lifts (ms), as Hermes's error surface names it: `limitLiftsAt` in the app, without its minute's grace. */
export function liftsAt(surface: unknown): number | undefined {
  if (!surface || typeof surface !== 'object') return undefined
  const s = surface as { resets_at?: unknown; usage_limit?: { resets_at_ms?: unknown } | null }
  const ms =
    typeof s.resets_at === 'number'
      ? s.resets_at * 1000
      : typeof s.usage_limit?.resets_at_ms === 'number'
        ? s.usage_limit.resets_at_ms
        : NaN
  return Number.isFinite(ms) ? ms : undefined
}

/**
 * The question to ask again, from a chat's newest rows (oldest first): its
 * last message, when the last thing in the chat is the reply to it that
 * stopped. Undefined when the chat has moved on, or the message isn't words
 * alone (a picture or a file is sent another way).
 */
export function questionIn(rows: Row[]): { row: number; text: string } | undefined {
  const last = rows.at(-1)
  if (last?.role !== 'assistant' || last.display_kind !== 'failed_turn') return undefined
  const asked = rows.findLast((r) => r.role === 'user')
  if (!asked || !Number.isSafeInteger(asked.id) || asked.id <= 0 || typeof asked.content !== 'string' || !asked.content.trim()) return undefined
  // Nothing of the agent's own between the two: a reply that got somewhere before it stopped isn't asked over.
  if (rows.slice(rows.indexOf(asked) + 1, -1).length) return undefined
  if (asked.pictures?.length || asked.display_content != null) return undefined
  return { row: asked.id, text: asked.content }
}

// Hermes can page in either direction. A clock that stepped back, a
// missing time among dated rows or a repeated id cannot authorize a cut.
function ordered(rows: Row[], checkClock = true) {
  const sorted = [...rows]
  if (sorted.length > 1 && sorted[0].id > sorted.at(-1)!.id) sorted.reverse()
  const dated = checkClock && rows.some((r) => r.timestamp !== undefined)
  if (sorted.some((row, i) => !Number.isSafeInteger(row.id) || row.id <= 0 ||
    (dated && !Number.isFinite(row.timestamp)) ||
    (i > 0 && (row.id <= sorted[i - 1].id || (dated && row.timestamp! < sorted[i - 1].timestamp!))))) return
  return sorted
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex')
type Question = NonNullable<ReturnType<typeof questionIn>>
const matches = (held: Saved, q?: Question | null): q is Question =>
  !!q && held.row === q.row && held.digest === digest(q.text)

export function createAskAgain(deps: Deps) {
  const now = deps.now ?? Date.now
  const all = new Map<string, Saved>()
  const unverified = new Set<Saved>()
  const claimed = new Map<string, Saved>()
  // A crash or lost reply between rewind and persistence must leave the
  // original words somewhere durable. These are never scheduled or replayed.
  type Copy = Saved & { text: string; key: string; submission?: string; conflict?: boolean }
  // Keep only a receipt after handoff, so a page can check again if the
  // answer to its acknowledgement never arrived.
  type Mark = { mark: string; row: number; hash: string; submission?: string }
  const taken = new Map<string, Mark>()
  let recovery: Copy[] = []
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Being asked right now: the sockets to close on the way out. */
  const asking = new Map<string, { close: () => void }>()
  const checking = new Set<string>()
  const unreached = new Map<string, number>()
  let stopped = false

  // ── Keeping ───────────────────────────────────────────────────────────────

  function load() {
    let saved: Saved[] = []
    try {
      const data = JSON.parse(readFileSync(deps.file(), 'utf8')) as { held?: Saved[]; recovery?: Copy[]; taken?: (Mark | string)[] }
      saved = data.held ?? []
      recovery = (data.recovery ?? []).map((r) => ({ ...r, key: r.key ?? requestId() }))
      for (const receipt of data.taken ?? []) {
        const record = typeof receipt === 'string' ? { mark: receipt, row: 0, hash: '' } : receipt
        taken.set(record.mark, record)
      }
    } catch {
      // None yet.
    }
    all.clear()
    for (const h of saved) {
      if (
        typeof h?.connection === 'string' &&
        typeof h.chat === 'string' &&
        typeof h.profile === 'string' &&
        Number.isFinite(h.at)
      )
        all.set(keyOf(h.connection, h.chat), {
          id: typeof h.id === 'string' && /^[a-zA-Z0-9_-]{22}$/.test(h.id) ? h.id : waitId(),
          connection: h.connection,
          operation: h.operation,
          profile: h.profile,
          chat: h.chat,
          at: h.at,
          digest: h.digest,
          tries: h.tries || 0,
          ...(typeof h.row === 'number' ? { row: h.row } : {}),
        })
    }
  }

  function save() {
    const file = deps.file()
    try {
      mkdirSync(dirname(file), { recursive: true })
      const tmp = `${file}.tmp`
      writeFileSync(tmp, JSON.stringify({ held: [...all.values()], recovery, taken: [...taken.values()] }, null, 2), { mode: 0o600 })
      chmodSync(tmp, 0o600)
      renameSync(tmp, file)
      return true
    } catch (error) {
      console.error(`Couldn’t save ${file}:`, error instanceof Error ? error.message : error)
      return false
    }
  }

  function letGo(key: string, announce = true) {
    clearTimeout(timers.get(key))
    timers.delete(key)
    unreached.delete(key)
    const h = all.get(key)
    if (!h) return
    all.delete(key)
    if (!save()) {
      all.set(key, h)
      schedule(key, RETRY_MS)
      return false
    }
    unverified.delete(h)
    if (announce) deps.tell?.(h.connection, h.chat, 'gone', undefined, waitOf(h))
    return true
  }

  // The first look identifies a candidate. Only the sender can install
  // it, after checking the tail and the live turn together in its queue.
  async function keep(h: Saved, restoring = false) {
    const { connection, chat, profile } = h
    const key = keyOf(connection, chat)
    const check: WaitCheck = {
      async latest() {
        const hermes = deps.hermes(connection)
        if (!hermes || stopped) return false
        const question = await questionOf(hermes, chat, profile).catch(() => null)
        return question === null ? undefined : matches(h, question)
      },
      held: () => !stopped && all.get(key) === h,
      release: () => {
        if (all.get(key) === h) letGo(key, false)
      },
      install: () => {
        if (stopped || !deps.hermes(connection) || all.get(key) !== (restoring ? h : undefined)) return false
        if (!restoring && (h.at <= now() || (checking.has(key) && !h.tries))) return false
        all.set(key, h)
        if (!save()) {
          if (!restoring) all.delete(key)
          return
        }
        unverified.delete(h)
        unreached.delete(key)
        schedule(key, h.at + MARGIN_MS - now())
        return true
      },
    }
    const send = deps.tell?.keep
    if (send) {
      const install = () => send(connection, chat, h.at, waitOf(h), check)
      let result = await install()
      if (result === 'retry' && !restoring && !stopped) result = await install()
      return result
    }
    // Without a sender the scheduler has only its own connection to check.
    const target = deps.hermes(connection)
    if (target?.busy) {
      const busy = await target.busy(chat, profile).catch(() => undefined)
      if (busy !== false) return busy ? 'stale' : 'retry'
    }
    const kept = check.install()
    if (kept && h.at > now()) deps.tell?.(connection, chat, 'waiting', h.at, waitOf(h))
    return kept ? 'sent' : kept === false ? 'stale' : 'retry'
  }

  function schedule(key: string, delay: number) {
    if (stopped) return
    clearTimeout(timers.get(key))
    // (A timer can't be set further off than about 24 days: look again then.)
    const timer = setTimeout(() => void due(key), Math.min(Math.max(0, delay), 2 ** 31 - 1))
    timer.unref?.()
    timers.set(key, timer)
  }

  // ── Asking ────────────────────────────────────────────────────────────────

  /** The question a chat ends on, undefined if it doesn't end on one, null if Hermes didn't say. */
  async function questionOf(hermes: AskHermes, chat: string, profile: string) {
    const res = await hermes.read<{ messages?: Row[] }>(
      `/api/sessions/${q(chat)}/messages?profile=${q(profile)}&order=latest&limit=20`,
      10_000,
    )
    if (!Array.isArray(res?.messages)) return null
    const rows = ordered(res.messages)
    return rows && questionIn(rows)
  }

  // Retry only a missed read. A slow answer gets the same time as
  // the timer's own check, on either side of resume.
  async function verify(hermes: AskHermes, held: Saved, early: boolean) {
    for (let attempt = 0; attempt < (early ? 3 : 1); attempt++) {
      if (stopped || all.get(keyOf(held.connection, held.chat)) !== held) return
      const question = await questionOf(hermes, held.chat, held.profile).catch(() => null)
      if (question !== null) return question
    }
    return null
  }

  type Result = 'accepted' | 'stale' | 'unreachable'

  /** A tap and the timer share a single check and socket. A tap hears back
   * when Hermes takes the question, without waiting for the whole reply. */
  async function due(key: string, early?: (result: Result) => void) {
    if (checking.has(key)) return early?.('stale')
    checking.add(key)
    try {
      await attempt(key, early)
    } finally {
      checking.delete(key)
      early?.('stale')
    }
  }

  async function attempt(key: string, early?: (result: Result) => void) {
    const held = all.get(key)
    if (!held || stopped || asking.has(key)) return
    if (!held.row || !held.digest) return letGo(key)
    const wait = held.at + MARGIN_MS - now()
    if (!early && wait > 0) return schedule(key, wait)
    if (-wait > TOO_LATE_MS) return letGo(key)
    const hermes = deps.hermes(held.connection)
    // That Hermes was removed from Murmur: nothing to ask.
    if (!hermes) return letGo(key)

    const later = () => {
      early?.('unreachable')
      if (early && wait > 0) return schedule(key, wait)
      const n = (unreached.get(key) ?? 0) + 1
      unreached.set(key, n)
      return n >= REACH_TRIES ? letGo(key) : schedule(key, RETRY_MS)
    }

    const question = await verify(hermes, held, !!early)
    if (all.get(key) !== held || stopped) return
    if (question === null) return later()
    if (!matches(held, question)) return letGo(key)

    let copy: Copy | undefined
    const claim = (submission?: string) => {
      if (stopped || all.get(key) !== held) return false
      clearTimeout(timers.get(key))
      timers.delete(key)
      all.delete(key)
      copy = { ...held, text: question.text, key: requestId(), submission }
      recovery.push(copy)
      if (!save()) {
        recovery.pop()
        copy = undefined
        all.set(key, held)
        return false
      }
      unverified.delete(held)
      claimed.set(key, held)
      return true
    }
    let outcome: Outcome
    try {
      outcome = await ask(key, hermes, held, question, !!early, claim, () => {
        // Don't let a later read of just the row erase an explicit disagreement.
        if (copy) {
          copy.conflict = true
          save()
        }
      }, () => {
        if (!stopped) deps.tell?.(held.connection, held.chat, 'working', undefined, waitOf(held))
        early?.('accepted')
      })
    } catch {
      outcome = { kind: 'unreached' }
    } finally {
      asking.get(key)?.close()
      asking.delete(key)
      claimed.delete(key)
    }
    if (stopped) return
    if (!copy) {
      if (all.get(key) !== held) return
      if (outcome.kind === 'dashboard') return schedule(key, wait)
      return outcome.kind === 'unreached' ? later() : letGo(key)
    }
    unreached.delete(key)
    if (copy.conflict) outcome = { kind: 'unreached' }
    // A refused rewind never sent anything. Its unused id says
    // nothing about the original row, even if the tail has since moved.
    if (outcome.kind === 'refused' || (outcome.kind === 'finished' && outcome.row)) discard(copy)
    if (outcome.kind === 'unreached') early?.('unreachable')
    if (outcome.kind !== 'finished' || outcome.at) {
      if (outcome.kind === 'finished' && outcome.at && outcome.row && held.tries + 1 < TRIES &&
          outcome.at - now() < FURTHEST_MS && deps.hermes(held.connection)) {
        const next = { ...held, operation: undefined, id: waitId(), row: outcome.row, at: outcome.at, tries: held.tries + 1 }
        const saved = await questionOf(hermes, held.chat, held.profile).catch(() => null)
        if (stopped) return
        const result = saved === null ? 'retry' : matches(next, saved) ? await keep(next) : 'stale'
        if (result === 'sent') return
        // A second limit has no page to ask again for it. Keep the
        // candidate unverified, just as on a restart, until we can tell.
        if (result === 'retry' && !all.has(key) && !stopped) {
          all.set(key, next)
          unverified.add(next)
          save()
          recheck(next)
          return
        }
      }
      return deps.tell?.(held.connection, held.chat, 'gone', undefined, waitOf(held))
    }
    deps.tell?.(held.connection, held.chat, 'done', undefined, waitOf(held))
  }

  type Outcome = { kind: 'finished'; at?: number; row?: number } | { kind: 'stale' | 'unreached' | 'dashboard' | 'refused' }
  type Receipt = { user_row_id?: number; submission_id?: string }
  type End = { status?: string; error_surface?: unknown; persisted_turn?: Receipt }

  function ask(key: string, hermes: AskHermes, held: Saved, question: Question, early: boolean, claim: (submission?: string) => boolean, conflict: () => void, started: () => void) {
    return new Promise<Outcome>((resolve) => {
      let runtime: string | undefined
      let begun = false
      let closed = false
      let submission: string | undefined
      let receipt: Receipt | undefined
      // The event stream can beat the submit receipt more than once.
      // Compare every early end before trusting any one of them.
      const earlyEnds: End[] = []
      const done = (outcome: Outcome) => {
        closed = true
        clearTimeout(limit)
        resolve(outcome)
      }
      let disputed = false
      const dispute = () => {
        disputed = true
        conflict()
      }
      const agrees = (completion: End) => {
        if (!receipt || closed) return
        const saved = completion.persisted_turn
        const sent = submission ?? receipt.submission_id
        const row = saved?.user_row_id
        if (sent && saved?.submission_id != null && saved.submission_id !== sent) {
          if (row != null && row === receipt.user_row_id) dispute()
          return
        }
        if (row != null && receipt.user_row_id != null && row !== receipt.user_row_id) {
          if (sent && saved?.submission_id === sent) dispute()
          return
        }
        return true
      }
      const finish = async (completion: End) => {
        if (!receipt || closed || disputed) return
        const saved = completion.persisted_turn
        const sent = submission ?? receipt.submission_id
        const row = saved?.user_row_id
        if (row != null && (!Number.isSafeInteger(row) || row < question.row)) return
        const same = (sent && saved?.submission_id === sent) || (row && row === receipt.user_row_id)
        if (!same && (!row || row <= question.row || socket.model !== 'legacy')) return
        if (row) {
          let user: Row | undefined
          for await (const rows of history(hermes, held.chat, held.profile, row, true)) {
            if (!rows || closed || disputed) return
            user = rows.find((r) => r.id === row)
            if (user && (user.role !== 'user' || user.content !== question.text || disagrees(user, sent))) return dispute()
            if (sent && rows.some((r) => r.role === 'user' && r.id !== row && identifies(r, sent))) return dispute()
            if (!same && rows.some((r) => r.role === 'user' && r.id >= question.row && r.id < row)) return
          }
          if (!user || closed || disputed) return
        }
        const at = completion.status === 'error' ? liftsAt(completion.error_surface) : undefined
        done({ kind: 'finished', row: Number.isSafeInteger(row) ? row : undefined, at: at && at > now() ? at : undefined })
      }
      const limit = setTimeout(() => done({ kind: 'unreached' }), REPLY_MS)
      limit.unref?.()
      const socket = hermes.open({
        onEvent: (event) => {
          if (!runtime || event.session_id !== runtime || event.type !== 'message.complete') return
          const end = event.payload as End
          if (!receipt) earlyEnds.push(end)
          else if (agrees(end)) void finish(end)
        },
        onOpen: () => {
          if (begun) return done({ kind: 'unreached' })
          begun = true
          void (async () => {
            try {
              // Check the actual connection too: where Hermes keeps its
              // conversations can change between keeping and asking.
              const dashboard = socket.model === 'legacy'
              if (dashboard && all.get(key) === held) {
                held.now = false
                if (early) {
                  deps.tell?.(held.connection, held.chat, 'waiting', held.at, waitOf(held))
                  return done({ kind: 'dashboard' })
                }
              }
              const resumed = await socket.call<{
                session_id?: string; running?: boolean; revision?: number; execution_generation?: number
              }>('session.resume', {
                session_id: held.chat, profile: held.profile, source: 'desktop', omit_messages: true, lazy: true,
              })
              if (!resumed.session_id) return done({ kind: 'unreached' })
              if (resumed.running || (!dashboard && resumed.session_id !== held.chat)) return done({ kind: 'stale' })
              if (!dashboard && (!Number.isSafeInteger(resumed.revision) ||
                  !Number.isSafeInteger(resumed.execution_generation))) return done({ kind: 'stale' })
              // Read again after resume. The gateway also checks the revision
              // below. On the dashboard this is the last check we can make.
              const current = await verify(hermes, held, early)
              if (current === null) return done({ kind: 'unreached' })
              if (closed || !matches(held, current)) return done({ kind: 'stale' })
              submission = dashboard ? undefined : requestId()
              if (!claim(submission)) return done({ kind: 'unreached' })
              if (!dashboard) {
                try {
                  // No automatic retry at a newer revision (including on conflict).
                  await socket.call('session.mutate', {
                    session_id: resumed.session_id, profile: held.profile, request_id: requestId(),
                    expected_revision: resumed.revision, expected_generation: resumed.execution_generation,
                    operation: 'rewind', payload: { target_message_id: question.row },
                  })
                } catch (error) {
                  const reason = (error as { data?: { reason?: string } })?.data?.reason
                  if (reason && ['stale_revision', 'revision_conflict', 'stale_generation', 'generation_mismatch'].includes(reason)) {
                    // Even if still last, leave a fresh decision to the person.
                    await questionOf(hermes, held.chat, held.profile).catch(() => null)
                    return done({ kind: 'refused' })
                  }
                  throw error
                }
              }
              if (closed || stopped || !deps.hermes(held.connection)) return done({ kind: 'unreached' })
              runtime = resumed.session_id
              receipt = await socket.call<Receipt>('prompt.submit', {
                session_id: runtime, text: question.text, profile: held.profile,
                ...(submission && { submission_id: submission }),
                ...(dashboard && {
                  truncate_before_row_id: question.row, confirm_truncate: true, confirm_empty_truncate: true,
                }),
              })
              if (closed) return
              if (submission && receipt?.submission_id != null && receipt.submission_id !== submission) {
                conflict()
                return done({ kind: 'unreached' })
              }
              started()
              const matching = earlyEnds.filter(agrees)
              for (const end of matching) void finish(end)
              earlyEnds.length = 0
            } catch (error) {
              if (error instanceof SubmissionMismatch) dispute()
              // A gateway can lose the submit reply after saving the
              // whole turn. Only its own id and words can stand in for
              // that receipt. Check any early ends against the row too.
              if (early && runtime && submission && !disputed && !closed) {
                const row = await savedReceipt(hermes, held, question, submission).catch(() => undefined)
                if (row && !closed && !stopped) {
                  receipt = { submission_id: submission, user_row_id: row }
                  earlyEnds.forEach(agrees)
                  if (!disputed) {
                    started()
                    return done({ kind: 'finished', row })
                  }
                }
              }
              done({ kind: 'unreached' })
            }
          })()
        },
      })
      asking.set(key, {
        close() {
          done({ kind: 'unreached' })
          socket.close()
        },
      })
    })
  }

  // ── Words cut away before Hermes took them ───────────────────────────────

  const identifies = (r: Row, sent: string) => r.submission_id === sent || r.display_metadata?.submission_id === sent
  const disagrees = (r: Row, sent?: string) => sent != null &&
    [r.submission_id, r.display_metadata?.submission_id].some((id) => id != null && id !== sent)

  async function savedReceipt(hermes: AskHermes, held: Saved, question: Question, sent: string) {
    if (hermes.busy && await hermes.busy(held.chat, held.profile) !== false) return
    const page = await hermes.read<{ messages?: Row[] }>(
      `/api/sessions/${q(held.chat)}/messages?profile=${q(held.profile)}&order=latest&limit=20`, 1500,
    )
    if (!Array.isArray(page?.messages)) return
    const rows = ordered(page.messages)
    const last = rows?.at(-1)
    if (!rows || last?.role !== 'assistant' || last.display_kind === 'failed_turn') return
    const user = rows.findLast((r) => r.role === 'user')
    if (!user || user.id < question.row || user.content !== question.text || !identifies(user, sent) || disagrees(user, sent)) return
    if (!rows.some((r) => r !== user && r.role === 'user' && identifies(r, sent))) return user.id
  }

  // The named row can be many pages behind the steps that followed it.
  async function* history(hermes: AskHermes, chat: string, profile: string, cut: number, checkClock = false): AsyncGenerator<Row[] | undefined, void> {
    const path = `/api/sessions/${q(chat)}/messages?profile=${q(profile)}&order=latest&include_compacted=true&inline_images=false`
    const limit = 100
    let before = Infinity
    for (let offset = 0; ; offset += limit) {
      const read = () => hermes.read<{ messages?: Row[] }>(`${path}&limit=${limit}&offset=${offset}`, 10_000).catch(() => null)
      let page = await read()
      if (checkClock && !Array.isArray(page?.messages) && !stopped) page = await read()
      if (!Array.isArray(page?.messages) || stopped) return yield undefined
      const rows = ordered(page.messages, checkClock)
      if (!rows || (rows.length && rows.at(-1)!.id >= before)) return yield undefined
      before = rows[0]?.id ?? 0
      yield rows
      if (rows.length < limit || before <= cut) break
    }
  }

  // Not just the last turn: the page might open days later. Look back as
  // far as the cut, past newer turns but never count an earlier identical
  // question. No answer from Hermes is not an empty history.
  async function savedAgain(hermes: AskHermes, chat: string, profile: string, cut: number, hash: string, submission?: string) {
    if (!cut || (hermes.busy && (await hermes.busy(chat, profile)) !== false)) return
    let first: Row | undefined
    let named: Row | undefined
    for await (const rows of history(hermes, chat, profile, cut)) {
      if (!rows) return
      // An identical question asked independently after another turn
      // isn't the replacement. Prefer a recorded submission id if present.
      for (const r of rows) {
        if (r.role !== 'user' || r.id < cut) continue
        if (submission && identifies(r, submission)) {
          if (named || disagrees(r, submission) || typeof r.content !== 'string' || digest(r.content) !== hash) return
          named = r
        }
        if (!first || first.id > r.id) first = r
      }
    }
    if (named) return true
    if (first && disagrees(first, submission)) return false
    return typeof first?.content === 'string' && digest(first.content) === hash
  }

  function discard(copy: Copy) {
    const before = recovery
    recovery = recovery.filter((r) => r !== copy)
    if (save()) return true
    recovery = before
    return false
  }

  async function recover(connection: string, profile: string, chat: string) {
    const hermes = deps.hermes(connection)
    const key = keyOf(connection, chat)
    if (!hermes || stopped || claimed.has(key)) return
    for (const copy of recovery) {
      if (copy.connection !== connection || copy.profile !== profile || copy.chat !== chat) continue
      if (copy.conflict) continue
      const saved = await savedAgain(hermes, chat, profile, copy.row!, digest(copy.text), copy.submission).catch(() => undefined)
      if (stopped || claimed.has(key) || !recovery.includes(copy) || !deps.hermes(connection) || saved === undefined) return
      if (!saved) return { key: copy.key, row: copy.row, text: copy.text, submission: copy.submission }
      discard(copy)
    }
  }

  // Several signed-in pages can read the same offer. Only the first to
  // acknowledge it puts it on screen. An offer in an outbox can be days
  // old too. Recheck history, then choose and save the winner in one go.
  async function acknowledge(connection: string, profile: string, chat: string, key: string, receipt: string,
    proof?: { row?: number; hash?: string; shown?: unknown }) {
    const mark = digest(JSON.stringify([connection, profile, chat, key, receipt]))
    if (proof?.shown === true) {
      if (taken.delete(mark)) save()
      return true
    }
    const repeat = async (record: Mark) => {
      const hermes = deps.hermes(connection)
      if (!hermes || stopped || claimed.has(keyOf(connection, chat))) return
      // Old receipts only held the mark. The winning page still has
      // the row and words, so even those can be checked on return.
      const saved = await savedAgain(hermes, chat, profile, record.row || proof?.row || 0,
        record.hash || proof?.hash || '', record.submission).catch(() => undefined)
      if (saved === undefined || stopped || !deps.hermes(connection)) return
      if (!saved) return taken.has(mark)
      taken.delete(mark)
      save()
      return false
    }
    const prior = taken.get(mark)
    if (prior) {
      if ((proof?.row && prior.row && proof.row !== prior.row) || (proof?.hash && prior.hash && proof.hash !== prior.hash)) return
      return repeat(prior)
    }
    const offered = await recover(connection, profile, chat)
    const winner = taken.get(mark)
    if (winner) return repeat(winner)
    const copy = recovery.find((r) => r.key === key && r.connection === connection && r.profile === profile && r.chat === chat)
    if (!copy) return false
    if (offered?.key !== key || stopped || claimed.has(keyOf(connection, chat))) return
    if ((proof?.row && proof.row !== copy.row) || (proof?.hash && proof.hash !== digest(copy.text))) return
    taken.set(mark, { mark, row: copy.row!, hash: digest(copy.text), submission: copy.submission })
    if (discard(copy)) return true
    taken.delete(mark)
    return false
  }

  // ── What the app asks for ─────────────────────────────────────────────────

  const list = (connection: string): Held[] =>
    [...all.values()].filter((h) => h.connection === connection && !unverified.has(h))
      .map(({ profile, chat, at, row, id, now }) => ({ profile, chat, at, row, id, now }))

  /** Keep a chat's last question. False when the chat doesn't end on one that can be asked again. */
  async function hold(connection: string, profile: string, chat: string, at: number, row?: number, operation?: string) {
    const hermes = deps.hermes(connection)
    const key = keyOf(connection, chat)
    if (!hermes || checking.has(key) || all.has(key)) return false
    const read = () => questionOf(hermes, chat, profile).catch(() => null)
    let [early, question] = await Promise.all([hermes.canTryNow?.() ?? true, read()])
    if (early === undefined && hermes.canTryNow && !stopped) early = await hermes.canTryNow()
    if (early === undefined) return false
    if (question === null && !stopped) question = await read()
    if (!question || stopped || at <= now() || !deps.hermes(connection) ||
      (row !== undefined && row !== question.row) || checking.has(key) || all.has(key)) return false
    const held: Saved = { id: waitId(), operation, connection, profile, chat, at, tries: 0, row: question.row, digest: digest(question.text), now: early ? undefined : false }
    return await keep(held) === 'sent' ? waitOf(held) : false
  }

  /** Hermes says something changed. Check only a kept question, and leave
   * a reply already being asked to its own socket. */
  async function changed(connection: string, chat: string) {
    const key = keyOf(connection, chat)
    const held = all.get(key)
    if (!held || checking.has(key) || stopped) return
    const hermes = deps.hermes(connection)
    if (!hermes) return letGo(key)
    const early = unverified.has(held) && hermes.canTryNow ? await hermes.canTryNow() : held.now !== false
    const question = early === undefined ? null : await questionOf(hermes, chat, held.profile).catch(() => null)
    if (stopped || all.get(key) !== held || checking.has(key)) return
    // Earlier versions kept the row alone. Bind its words on the first
    // successful read, before telling any page or scheduling the timer.
    if (unverified.has(held) && held.digest === undefined && question && held.row === question.row) {
      held.digest = digest(question.text)
    }
    if (question !== null && !matches(held, question)) return letGo(key)
    if (question !== null && unverified.has(held)) {
      held.now = early ? undefined : false
      const kept = await keep(held, true)
      if (kept === 'sent' || stopped || all.get(key) !== held) return
      if (kept === 'stale') return letGo(key)
    } else if (question !== null) return schedule(key, held.at + MARGIN_MS - now())
    if (now() - held.at - MARGIN_MS > TOO_LATE_MS) return letGo(key)
    clearTimeout(timers.get(key))
    if (!unverified.has(held) && held.at + MARGIN_MS <= now() + RETRY_MS) return schedule(key, held.at + MARGIN_MS - now())
    recheck(held)
  }

  function recheck(held: Saved) {
    const { connection, chat } = held
    const key = keyOf(connection, chat)
    const timer = setTimeout(() => void changed(connection, chat), RETRY_MS)
    timer.unref?.()
    timers.set(key, timer)
  }

  function tryNow(connection: string, chat: string, which: string | number) {
    const key = keyOf(connection, chat)
    const held = all.get(key)
    if (!held || held.now === false || unverified.has(held) || !names(held, which) || held.row == null) return Promise.resolve('stale' as const)
    return new Promise<Result>((resolve) => void due(key, resolve))
  }

  function cancel(connection: string, chat: string, which?: string | number) {
    const key = keyOf(connection, chat)
    const h = all.get(key)
    if (!h || (which !== undefined && !names(h, which))) return false
    return letGo(key) === true
  }

  function tooLate(connection: string, chat: string, which?: string | number) {
    const h = claimed.get(keyOf(connection, chat))
    return !!h && (which === undefined || names(h, which))
  }

  function drop(connection: string) {
    for (const [key, h] of all) if (h.connection === connection) letGo(key)
    for (const [key, h] of claimed) if (h.connection === connection) asking.get(key)?.close()
  }

  async function resume() {
    load()
    await Promise.all([...all].map(async ([key, h]) => {
      unverified.add(h)
      if (!h.row || now() - h.at - MARGIN_MS > TOO_LATE_MS) return letGo(key)
      await changed(h.connection, h.chat)
    }))
  }

  function stop() {
    stopped = true
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    for (const socket of asking.values()) socket.close()
    asking.clear()
  }

  // A page whose POST lost its reply can wait for that exact operation
  // with a GET. Only the outcome is kept here, never the live detail.
  type OperationReceipt = { ok?: boolean; result?: string; id?: string; now?: false }
  const recent = new Map<string, { at: number; answer: Promise<OperationReceipt> }>()
  function once(connection: string, token: string, perform: () => Promise<OperationReceipt>) {
    if (!token) return perform()
    const key = JSON.stringify([connection, token])
    for (const [k, item] of recent) if (item.at < now() - 300_000) recent.delete(k)
    const prior = recent.get(key)
    if (prior) return prior.answer
    const answer = perform()
    recent.set(key, { at: now(), answer })
    if (recent.size > 1024) recent.delete(recent.keys().next().value!)
    return answer
  }

  async function outcome(connection: string, token: string) {
    if (!token) return
    const pending = recent.get(JSON.stringify([connection, token]))
    if (pending && pending.at >= now() - 300_000) return pending.answer
    const held = [...all.values()].find((h) => h.connection === connection && h.operation === token && !unverified.has(h))
    if (held) return { ok: true, ...waitOf(held) }
  }

  const keeping = (connection: string, chat: string) => all.has(keyOf(connection, chat)) || claimed.has(keyOf(connection, chat))
  return { once, outcome, keeping, list, hold, recover, acknowledge, cancel, tooLate, drop, tryNow, changed, resume, stop, due }
}

// ── Murmur's own ────────────────────────────────────────────────────────────

export function waitHermes(hermes: Pick<Hermes, 'socketUrl' | 'send'>): AskHermes {
  const open: AskHermes['open'] = (handlers) => openSocket(hermes, handlers)
  // Both checks need a connection only for the time it takes to look.
  function check(read: (socket: HermesSocket) => Promise<boolean | undefined>) {
    return new Promise<boolean | undefined>((resolve) => {
      const finish = (answer?: boolean) => {
        clearTimeout(timeout)
        socket.close()
        resolve(answer)
      }
      const socket = open({
        onEvent: () => {},
        onOpen: () => void read(socket).then(finish, () => finish()),
      })
      const timeout = setTimeout(finish, REPLY_MS)
      timeout.unref?.()
    })
  }

  return {
    open,
    canTryNow: () => check(async (socket) => socket.model === undefined ? undefined : socket.model === 'gateway'),
    busy: (chat, profile) => check(async (socket) => {
      type Active = { session_key: string; status: string }
      const { sessions } = await socket.call<{ sessions: Active[] }>('session.active_list', { profile })
      return sessions?.some((r) => r.session_key === chat && ['working', 'waiting', 'starting'].includes(r.status))
    }),
    read: async <T>(path: string, timeout?: number) => {
      const res = await hermes.send<T>('GET', path, undefined, timeout)
      if (res.status === 404) return { messages: [] } as T
      return res.status === 200 ? res.body : null
    },
  }
}

let stopDrop: (() => void) | undefined
let store: ReturnType<typeof createAskAgain> | null = null

/** Called once the server's settings are known: picks up questions kept before a restart. */
export function startAskAgain() {
  stopAskAgain()
  store = createAskAgain({
    tell: tellRetry,
    hermes: (id) => {
      const hermes = hermesById(id)
      if (!hermes) return null
      return waitHermes(hermes)
    },
    file: () => join(dataDir(), 'ask-again.json'),
  })
  stopDrop = onDrop((hermes) => store?.drop(hermes.target.id))
  void store.resume()
}

export function keepingWait(connection: string, chat: string) {
  return store?.keeping(connection, chat)
}

export function stopAskAgain() {
  stopDrop?.()
  store?.stop()
  store = null
}

const clean = (raw: unknown, max: number) => (typeof raw === 'string' ? raw.trim().slice(0, max) : '')
const reply = (res: http.ServerResponse, status: number, body: unknown) => (sendJson(res, status, body), true)

export async function handleAskAgain(req: http.IncomingMessage, res: http.ServerResponse, path: string) {
  if (!['/murmur/ask-again', '/murmur/ask-again/cancel', '/murmur/ask-again/now',
    '/murmur/ask-again/recover', '/murmur/ask-again/taken'].includes(path)) return false
  if (!store) startAskAgain()
  const target = requestTarget(req)
  if (!target) return reply(res, 409, { error: 'hermes_gone' })

  const token = req.headers['murmur-operation']
  const operation = typeof token === 'string' && /^[a-zA-Z0-9_-]{16,64}$/.test(token) ? token : ''
  if (path === '/murmur/ask-again' && req.method === 'GET') {
    const outcome = await store!.outcome(target.id, operation)
    return reply(res, 200, { held: store!.list(target.id), outcome })
  }
  if (req.method !== 'POST') return false
  const body = ((await readJson(req, 4096).catch(() => null)) ?? {}) as {
    profile?: unknown; chat?: unknown; id?: unknown; at?: unknown; row?: number; key?: unknown; receipt?: unknown; hash?: string; shown?: unknown
  }
  const chat = typeof body.chat === 'string' && body.chat.length <= 256 ? body.chat.trim() : ''
  if (!chat) return reply(res, 422, { error: 'Say which chat.' })

  // A malformed id mustn't turn into the page's unqualified Cancel.
  const id = typeof body.id === 'string' ? body.id : ''
  const which = body.id !== undefined ? id : typeof body.at === 'number' ? body.at : undefined
  // The page needs the receipt alone. A phone also needs a fresh
  // reading, which can take several trips to Hermes.
  const press = async (receipt: object) => reply(res, 200, req.headers.prefer === 'return=minimal'
    ? receipt : { ...receipt, live: await currentWork(target.id, chat) })
  if (path === '/murmur/ask-again/cancel') {
    if (body.id === undefined && body.at !== undefined && typeof body.at !== 'number') return reply(res, 422, { ok: false })
    const receipt = await store!.once(target.id, operation, async () => {
      const ok = store!.cancel(target.id, chat, which)
      return { ok, result: ok ? 'cancelled' : store!.tooLate(target.id, chat, which) ? 'tooLate' : 'stale' }
    })
    return press(receipt)
  }
  const profile = clean(body.profile, 128)
  const at = typeof body.at === 'number' && Number.isFinite(body.at) ? body.at : NaN
  if (path === '/murmur/ask-again/now') {
    const receipt = await store!.once(target.id, operation, async () => ({
      result: await store!.tryNow(target.id, chat, which ?? NaN),
    }))
    return press(receipt)
  }
  if (!profile) return reply(res, 422, { error: 'Say which agent.' })
  if (path === '/murmur/ask-again/recover')
    return reply(res, 200, { question: await store!.recover(target.id, profile, chat) })
  if (path === '/murmur/ask-again/taken') {
    const key = clean(body.key, 128)
    const receipt = clean(body.receipt, 128)
    const ok = !!key && !!receipt && await store!.acknowledge(target.id, profile, chat, key, receipt, body)
    return reply(res, ok === undefined ? 503 : 200, { ok })
  }
  if (!(at > Date.now()) || at - Date.now() > FURTHEST_MS) return reply(res, 422, { error: 'That time has passed.' })
  const wait = await store!.once(target.id, operation, async () => {
    const kept = await store!.hold(target.id, profile, chat, at, body.row, operation || undefined)
    return kept ? { ok: true, ...kept } : { ok: false }
  })
  if (!wait.ok) return reply(res, 422, { error: 'There’s nothing to ask again in that chat.' })
  return reply(res, 200, wait)
}
