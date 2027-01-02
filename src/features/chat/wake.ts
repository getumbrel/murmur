// Hermes wakes an agent on its own now and then: helpers it sent off are back
// (every helper works in the background), a command it left running has
// finished, or a reply a restart cut off picks up again. The wake
// is saved as a message from you, so the model reads it in turn, but Hermes
// marks the row with what it is (`display_kind`) and a few facts about it
// (`display_metadata`), the same fields Hermes Desktop draws it from. These
// read those. The text is written for the model, and is read only for what
// the counts leave out, how each helper went; when it doesn't read, the counts
// stand.

import type { ChatItem, WakeReason } from './types'
import { ENDED, WHY } from './live'
import { absorbedOf, isYours, joined, kindOf, namesOf, record, unjoin, wordsOf, type Marked, type SavedRow } from '@shared/wake.ts'
import { yoursIn } from '@/features/media/parse'

type Of<K extends ChatItem['kind']> = Extract<ChatItem, { kind: K }>

const REASONS: Record<string, WakeReason> = {
  async_delegation_complete: 'helpers',
  process_complete: 'command',
  auto_continue: 'resume',
  // A wake in a chat that runs through Hermes's messaging gateway (Telegram, WhatsApp).
  internal_notification: 'update',
}

/** Marked messages that are only notes to the model, never a turn of their own. */
const NOTES = new Set(['hidden', 'model_switch', 'personality_switch'])

/**
 * Why Hermes woke the agent, when this message is a wake. A kind newer than
 * this page is one too when the agent answered it (`answered`): it still
 * opens a turn of its own, as a plain "checked back in".
 */
export function wakeReason(row: Marked, answered = false): WakeReason | undefined {
  const kind = row.role === 'user' && !isYours(row) ? kindOf(row)! : undefined
  // (Nor is Hermes's word in a routine's run that something typed there went on in a new chat.)
  if (!kind || record(row.display_metadata)?.continued_session_id) return undefined
  return REASONS[kind] ?? (answered && !NOTES.has(kind) ? 'update' : undefined)
}

/**
 * Your message in a wake Hermes joined it with, as yours; the message (its row) is yours too.
 * None where it's shown on its own (`kept`: the ids of messages of yours that are).
 */
function yoursWith(row: SavedRow, id: string, kept?: ReadonlySet<string>): Of<'user'>[] {
  const taken = absorbedOf(row)
  if (kept && taken.length && taken.every((uid) => kept.has(uid))) return []
  const yours = yoursIn(unjoin(row)?.yours ?? '', { id: `${id}-you`, at: (row.timestamp ?? 0) * 1000, names: namesOf(row) })
  return yours ? [{ ...yours, ...(row.id != null && { rowId: row.id }) }] : []
}

type Json = Record<string, unknown>

const count = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined

/** How one helper went, by the report under the wake. */
type Outcome = { status: Of<'helper'>['status']; took?: number; line?: string; summary?: string }

/**
 * How an errand went, as the wake that brought its helpers back tells it:
 * the counts, and each helper by its place in the call that sent it.
 */
type Return = {
  at: number
  helpers: number
  /** How many didn't finish. */
  failed: number
  took?: number
  tasks?: Map<number, Outcome>
  /** How they all ended, where the report says only that the errand as a whole didn't finish. */
  ended?: 'stopped' | 'error'
  /** Read from a wake Hermes joined your next message onto (`joined`). */
  joined?: true
}

/**
 * Helpers sent off together: what each was asked, who went (their ids key
 * their cards and faces) and, once they're back, how it went.
 */
export type Errand = {
  goals: string[]
  subagentIds: (string | undefined)[]
  back?: Return
  /** Ones that failed while the rest worked on, as Hermes tells it at once, by their place in the call. */
  early?: Map<number, Early>
}

/** One helper that failed ahead of the rest: how, when Hermes said so, and who. */
type Early = Outcome & { at: number; subagentId?: string }

/** The parts of one call that report back on their own: each part's errand id, and which tasks it took. */
function partsOf(sent: Json) {
  return (Array.isArray(sent.units) ? (sent.units as unknown[]) : []).flatMap((part) => {
    const unit = record(part)
    if (typeof unit?.delegation_id !== 'string' || !Array.isArray(unit.task_indexes)) return []
    return [{ id: unit.delegation_id, tasks: unit.task_indexes.filter((i): i is number => typeof i === 'number') }]
  })
}

/** What a background delegate_task call sent: `{status: "dispatched", delegation_id, goals, subagent_ids}`. */
function dispatchOf(row: SavedRow) {
  if (row.role !== 'tool' || row.tool_name !== 'delegate_task') return undefined
  const sent = record(row.content)
  return sent?.status === 'dispatched' && typeof sent.delegation_id === 'string'
    ? (sent as Json & { delegation_id: string })
    : undefined
}

// The report under a helpers' wake has a block for each one: a line like
// "--- ✓ TASK 1/2: <goal>  (status=completed, api_calls=3, 39.5s) ---", then
// what it came back with (agent/completion_notices/rendering.py).
const TASK =
  /^--- \S+ TASK (\d+)\/\d+[^\n]*?\(status=([a-z_]+)(?:, api_calls=\d+)?(?:, ([\d.]+)s)?(?:, (?:TRUNCATED|INCOMPLETE|SCHEMA)[^)\n]*)?\) ---$/gmu
/**
 * The helper's own words, which Hermes frames since 1.1.3, under a line that tells the agent they're a
 * report and no orders. (What's wrong with an answer that had to take a certain form is framed first.)
 */
const FRAMED = /^<subagent_result>\n[^\n]*\n\n(?!Schema errors:\n)([^]*?)\n<\/subagent_result>$/m
/**
 * What Hermes adds to a helper's own words before 1.1.3: that it was cut short, where its transcript is, what it
 * left running, and (under the last, where the gateway keeps the chats) its note to the agent that
 * the whole message is its own, not the person's.
 */
const ASIDE = /^(\[TRUNCATED|Full live transcript|Handed off to you:|Child left |Child's process |\[INTERNAL NOTIFICATION)/

/** How each helper went, by its place in the call: its block in the report. */
function outcomesOf(text: string): Map<number, Outcome> {
  const heads = [...text.matchAll(TASK)]
  return new Map(
    heads.map((m, n) => {
      const [, place, word, secs] = m
      // (One Hermes will pick up again by itself reports again later: no word back from it yet.)
      const status = word === 'waiting_to_resume' ? 'unheard' : (ENDED[word] ?? 'error')
      const block = text.slice(m.index + m[0].length, heads[n + 1]?.index ?? text.length)
      const words = FRAMED.exec(block)?.[1] ?? block.split('\n').filter((l) => !ASIDE.test(l)).join('\n')
      const said = words.trim()
      const outcome: Outcome = {
        status,
        ...(secs && { took: Math.round(Number(secs) * 1000) }),
        ...(status === 'error' && WHY[word] && { line: WHY[word] }),
        ...(status === 'done' && said && { summary: said }),
      }
      return [Number(place) - 1, outcome]
    }),
  )
}

// The report's head names the errand, and says how long it all took. A Hermes whose gateway keeps its
// chats keeps none of that with the row as data, only in these words.
const BATCH = /^\[ASYNC DELEGATION (?:BATCH )?COMPLETE\W+(deleg_[\w-]+)\]/m
const TOOK = /\bTotal duration: ([\d.]+)s\b/
/** A report with no word from any one helper, only that the errand as a whole didn't finish, and why. */
const UNFINISHED = /^--- ERROR ---\nThe batch did not complete successfully: (.*)$/m
/** Why, when Hermes went down while they were out (a restart): they stopped, how far they got unknown. */
const CUT_OFF = /\bowner exited before recording a terminal result\b/

/**
 * Hermes's word, ahead of the errand's report, that one of its helpers failed while the rest work on
 * (agent/subagents/background.py, push_task_failure_notice): the errand, and the task's place in the
 * call, counted from 1. Hermes's messaging gateway notes the place, counted from 0, with the row.
 */
const FAILED_ONE = /^\[ASYNC DELEGATION TASK FAILED\W+(deleg_[\w-]+), task (\d+)\/\d+\]/m
const FAILED_HOW = /^Status: ([a-z_]+)\s+Duration: ([\d.]+)s/m

/** One helper failed ahead of the rest: which, by its place in the call, and how. */
function earlyOf(row: SavedRow) {
  const meta = record(row.display_metadata) ?? {}
  const text = wordsOf(row)
  const head = FAILED_ONE.exec(text)
  const noted = typeof meta.delivery_notice === 'string' && meta.delivery_notice.startsWith('task_failure:')
  if (!head && !noted) return undefined
  const place = noted ? /^task_failure:(\d+)$/.exec(meta.delivery_notice as string)?.[1] : undefined
  const task = place != null ? Number(place) : head ? Number(head[2]) - 1 : undefined
  const [, word = 'failed', secs] = FAILED_HOW.exec(text) ?? []
  const status = ENDED[word] ?? 'error'
  const outcome: Outcome = {
    status,
    ...(secs && { took: Math.round(Number(secs) * 1000) }),
    ...(status === 'error' && WHY[word] && { line: WHY[word] }),
  }
  return { id: errandIdOf(row) ?? head?.[1], task, outcome, at: (row.timestamp ?? 0) * 1000 }
}

/** The errand a helpers' wake brings back. */
function errandIdOf(row: SavedRow) {
  const meta = record(row.display_metadata) ?? {}
  if (typeof meta.delegation_id === 'string' && meta.delegation_id) return meta.delegation_id
  return BATCH.exec(wordsOf(row))?.[1]
}

/** A helpers' wake, read: which errand it brings back, and how that went. */
function returnOf(row: SavedRow, errand?: Errand): Return & { delegationId?: string } {
  const meta = record(row.display_metadata) ?? {}
  const text = wordsOf(row)
  const tasks = text ? outcomesOf(text) : undefined
  // Joined with your next message, and not known where they end, the last helper's words are left out.
  const last = joined(row) && !unjoin(row)?.exact && tasks?.size ? [...tasks.keys()].at(-1)! : undefined
  if (last != null) tasks!.set(last, { ...tasks!.get(last)!, summary: undefined })
  const helpers = errand?.goals.length || count(meta.task_count) || tasks?.size || 1
  const took = count(meta.duration_seconds) ?? count(Number(TOOK.exec(text)?.[1]))
  const why = tasks?.size ? undefined : UNFINISHED.exec(text)?.[1]
  const ended = why == null ? undefined : CUT_OFF.test(why) ? 'stopped' : 'error'
  // (One stopped didn't finish either.)
  const failed = ended
    ? helpers
    : tasks?.size
      ? [...tasks.values()].filter((t) => t.status !== 'done').length
      : (count(meta.failed_count) ?? 0)
  return {
    delegationId: errandIdOf(row),
    at: (row.timestamp ?? 0) * 1000,
    helpers,
    failed: Math.min(failed, helpers),
    ...(took != null && { took: took * 1000 }),
    ...(tasks?.size && { tasks }),
    ...(ended && { ended }),
    ...(joined(row) && { joined: true as const }),
  }
}

/**
 * Every errand the agent sent off in these messages, by its id: delegate_task
 * answers a background call with what it sent, and Hermes wakes the agent
 * with the errand's id when its helpers are back. When the parts of one call
 * report back on their own, each part is listed too.
 */
export function errandsOf(rows: SavedRow[]): Map<string, Errand> {
  const errands = new Map<string, Errand>()
  // Which tasks of the call each part took, where the call split them up.
  const places = new Map<string, number[]>()
  for (const row of rows) {
    if (wakeReason(row) === 'helpers') {
      const early = earlyOf(row)
      if (early) {
        // Only the one that failed is back; where Hermes doesn't say which, none is.
        const errand = early.id ? errands.get(early.id) : undefined
        if (!errand || early.task == null) continue
        const at = places.get(early.id!)?.indexOf(early.task) ?? early.task
        const subagentId = errand.subagentIds[at]
        const told = { ...early.outcome, at: early.at, ...(subagentId && { subagentId }) }
        errand.early = new Map(errand.early).set(early.task, told)
        continue
      }
      const { delegationId, ...back } = returnOf(row)
      const errand = delegationId ? errands.get(delegationId) : undefined
      const helpers = errand?.goals.length || back.helpers
      // (Hermes can show the wake on its own as well as joined: the one of its own tells it whole.)
      if (errand && !(back.joined && errand.back)) errand.back = { ...back, helpers, ...(back.ended && { failed: helpers }) }
      continue
    }
    const sent = dispatchOf(row)
    if (!sent) continue
    const goals = Array.isArray(sent.goals) ? sent.goals.map((g) => (typeof g === 'string' ? g.trim() : '')) : []
    const ids = Array.isArray(sent.subagent_ids) ? sent.subagent_ids : []
    // One id per helper that went; a task Hermes turned away leaves the two lists out of step.
    const subagentIds = ids.length === goals.length ? ids.map((s) => (typeof s === 'string' && s ? s : undefined)) : []
    // (A copy of the call read after its wake, as summarizing can leave one, is still back.)
    const heard = (id: string) => {
      const { back, early } = errands.get(id) ?? {}
      return { ...(back && { back }), ...(early && { early }) }
    }
    errands.set(sent.delegation_id, { goals, subagentIds, ...heard(sent.delegation_id) })
    for (const part of partsOf(sent)) {
      places.set(part.id, part.tasks)
      errands.set(part.id, {
        goals: part.tasks.map((i) => goals[i] ?? ''),
        subagentIds: part.tasks.map((i) => subagentIds[i]),
        ...heard(part.id),
      })
    }
  }
  return errands
}

/**
 * The helpers a background delegate_task sent off, as cards in the turn that
 * sent them (in place of the step): who went and what each was asked, and how
 * it went once the wake that brings them back is saved. Until then, whether
 * they're still out working is Hermes's to say (`withUnheard`).
 */
export function sentItems(row: SavedRow, errands: Map<string, Errand>): Of<'helper'>[] {
  const sent = dispatchOf(row)
  const errand = sent && errands.get(sent.delegation_id)
  if (!sent || !errand) return []
  const at = (row.timestamp ?? 0) * 1000
  const parts = partsOf(sent)
  return errand.goals.map((goal, i): Of<'helper'> => {
    // Hermes's own id when the call names it; otherwise its place in the call (live.ts withErrand).
    const key = errand.subagentIds[i] ?? `${sent.delegation_id}-${i}`
    const part = parts.find((p) => p.tasks.includes(i))
    const back = (part && errands.get(part.id)?.back) ?? errand.back
    const early = (part && errands.get(part.id)?.early?.get(i)) ?? errand.early?.get(i)
    const told = back?.tasks?.get(i) ?? early
    // Without its own block in the report, how it went is only known when they all went the same way.
    const status =
      told?.status ??
      (!back ? 'unasked' : (back.ended ?? (!back.failed ? 'done' : back.failed >= back.helpers ? 'error' : 'back')))
    // (One with no word back from it yet has no end, and works on in the background.)
    const out = OUT.has(status)
    const took = told?.took ?? back?.took
    const ended = back?.at ?? early?.at
    return {
      kind: 'helper',
      id: `helper-${key}`,
      subagentId: key,
      goal,
      status,
      ...(told?.line && { line: told.line }),
      tools: 0,
      startedAt: at,
      ...(!out && ended != null && { endedAt: took != null ? at + took : ended }),
      ...(told?.summary && { summary: told.summary }),
      delegationId: sent.delegation_id,
      ...(out && { background: true }),
    }
  })
}

/**
 * A wake as a chat item. When helpers are back it says how many and how it
 * went; the helpers themselves stay in the turn that sent them.
 * `answered`: the agent's reply comes next. A wake Hermes joined your next
 * message onto is followed by your words, and the message (its row) is yours.
 */
export function wakeItems(
  row: SavedRow,
  id: string,
  errands: Map<string, Errand>,
  answered = false,
  kept?: ReadonlySet<string>,
): ChatItem[] {
  const reason = wakeReason(row, answered)
  if (!reason) return []
  const at = (row.timestamp ?? 0) * 1000
  const yours = yoursWith(row, id, kept)
  const wake: Of<'wake'> = { kind: 'wake', id, reason, at, ...(!yours.length && { rowId: row.id }) }
  if (reason !== 'helpers') return [wake, ...yours]
  const early = earlyOf(row)
  if (early) {
    // One helper failed ahead of the rest: it alone is back.
    const told = early.id && early.task != null ? errands.get(early.id)?.early?.get(early.task) : undefined
    const { status, took } = told ?? early.outcome
    return [
      {
        ...wake,
        ...(early.id && { delegationId: early.id }),
        helpers: 1,
        failed: status === 'done' ? 0 : 1,
        ...(took != null && { took }),
        subagentIds: told?.subagentId ? [told.subagentId] : [],
      },
      ...yours,
    ]
  }
  const errandId = errandIdOf(row)
  const errand = errandId ? errands.get(errandId) : undefined
  // Hermes shows the wake on its own too: it's that one.
  if (joined(row) && errand?.back && !errand.back.joined) return yours
  const { delegationId, helpers, failed, took } = returnOf(row, errand)
  const subagentIds = errand?.subagentIds.filter((s): s is string => !!s)
  return [
    {
      ...wake,
      delegationId,
      helpers,
      failed,
      ...(took != null && { took }),
      ...(subagentIds?.length && { subagentIds }),
    },
    ...yours,
  ]
}

/**
 * Helpers read back from history, with what this page saw of them live: how
 * each one went, what it said and how long it took.
 */
export function withSeenHelpers(items: ChatItem[], seen: ChatItem[]): ChatItem[] {
  const live = new Map(seen.flatMap((i) => (i.kind === 'helper' ? [[i.subagentId, i] as const] : [])))
  if (!live.size) return items
  return items.map((i) => {
    const was = i.kind === 'helper' ? live.get(i.subagentId) : undefined
    if (i.kind !== 'helper' || !was) return i
    // How it went, as seen here, until the chat says. (What Hermes said of one with no word back
    // stands until it's asked again.)
    const status = !OUT.has(was.status) ? was.status : OUT.has(i.status) && was.status !== 'unasked' ? was.status : i.status
    return {
      ...i,
      goal: i.goal || was.goal,
      status,
      line: status === was.status ? was.line : i.line,
      summary: was.summary ?? i.summary,
      tools: was.tools,
      startedAt: was.startedAt,
      // (One with no word back has no end to tell.)
      endedAt: OUT.has(was.status) ? i.endedAt : (was.endedAt ?? i.endedAt),
    }
  })
}

/** A helper with no word back from it: out working, or not, as Hermes says. */
const OUT = new Set<Of<'helper'>['status']>(['running', 'unasked', 'unheard'])

/**
 * Who Hermes says is at work for an agent (`subagent.roster`): each of its
 * chats with helpers out, and those helpers.
 */
export type Roster = { session_id: string; subagents?: number; tasks?: { subagent_id?: string }[] }[]

/**
 * Helpers sent out of this page's sight (read back from history, or before the
 * connection came back), whose report isn't in: at work only while Hermes says
 * so. Those it no longer has at work haven't been heard from, rather than out
 * working ever after. Their report may still come (Hermes holds it back after
 * a Stop until you write again, and behind a reply under way), so they read as
 * sent, nothing more; once it's in, it says how they went. Sent together,
 * they're out while any one of them is (the rest wait their turn). Only this
 * chat's own count: one continued from another holds the call that sent that
 * chat's helpers. `from`: where the turn under way begins, whose helpers this
 * page sees go (read back mid-turn, out working as it sends them).
 */
export function withUnheard(items: ChatItem[], chat: string, roster: Roster, from = items.length): ChatItem[] {
  // This chat's own: a chat continued from another holds the call that sent that chat's helpers, ids and all.
  const mine = roster.find((s) => s.session_id === chat)
  const working = new Set(mine?.tasks?.flatMap((t) => (t.subagent_id ? [t.subagent_id] : [])) ?? [])
  // Whether this chat has any out at all, for a call that didn't name its own.
  const busy = (mine?.subagents ?? 0) > 0
  const errand = (h: Of<'helper'>) => h.delegationId ?? h.id
  const unnamed = (h: Of<'helper'>) => !!h.delegationId && h.subagentId.startsWith(`${h.delegationId}-`)
  const out = new Set(
    items.flatMap((i) =>
      i.kind === 'helper' && OUT.has(i.status) && (working.has(i.subagentId) || (unnamed(i) && busy))
        ? [errand(i)]
        : [],
    ),
  )
  return items.map((i, n): ChatItem => {
    if (i.kind !== 'helper' || !OUT.has(i.status)) return i
    // The turn under way's go as this page watches: out working as it sends them, whatever Hermes said
    // before it had them on its books.
    const status = n >= from || out.has(errand(i)) ? 'running' : 'unheard'
    return i.status === status ? i : { ...i, status, line: undefined }
  })
}
