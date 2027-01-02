// Live chats. Hermes streams events for every session over one socket; this
// store folds them into ChatItems that the UI renders.
//
// Ids: Hermes gives each chat a stored id (permanent, e.g. "20261013_122615_…")
// and a runtime id while it's live in memory (8 hex chars, reaped ~20s after
// the last viewer leaves). Everything here is keyed by the stored id; the
// runtime id is only used to talk to Hermes and to route its events.

import { create } from 'zustand'
import { chatModel, countWorking, gateway, openSoon, rpc, untilThere, useConnection, whenRestarted, wireOf, type GatewayEvent, type ServerRequest } from '@/hermes/gateway'
import { noteRestart, openedSince } from '@/hermes/restarts'
import { membership, requestId, type GatewayWire } from '@shared/chat-wire.ts'
import { api, HermesError, on } from '@/hermes/rest'
import { attachmentsDir, fitPhoto, isPhoto, upload } from '@/features/media/upload'
import { restoreChatConnect, talkPastConnect } from '@/state/hosted-apps-chat'
import type { ConnectionRequestPayload } from '@/hermes/vendor/gateway-contract.generated'
import { cardUsedOn, withAnswered, withCardUsed } from '@/features/chat/answered'
import { foundSubjects, readingLabel, resultLabel, toolLabel, tookFor } from '@/features/chat/tool-labels'
import { chatTag, SECRET_ASKS } from '@shared/notes.ts'
import { INTERRUPTED } from '@shared/said.ts'
import type { Selection } from './native-selection'
import { askKey, liveAsk, pageAsk } from '@shared/live.ts'
import { approvalText } from '@/features/chat/approval-text'
import { askedWith, canBeAbout, isCallTo, toolAsked, type ToolCall } from '@shared/approval-text.ts'
import {
  LIMIT_WAIT,
  LOCAL_WAIT,
  WAITING_ON_LIMIT,
  explainError,
  limitWait,
  localWait,
  replyFailure,
} from '@/features/chat/errors'
import { untilText } from '@/state/limits'
import type { ApprovalChoice, ChatItem, ChatStatus, ClarifyQuestion, Reaction, Speaker } from '@/features/chat/types'
import { fileRef, parseUserMessage, picturesIn, rememberUpload, yoursIn, type UserAttachment } from '@/features/media/parse'
import { toolMedia } from '@/features/media/tool-media'
import { cardBeside, cardOf } from '@/features/chat/plugin-card'
import { shotOf } from '@/features/machine/shots'
import { foundIn, pendingIn } from '@/features/umbrel/finds'
import { unaskedOf, type Unasked } from '@/features/chat/asking'
import { cardOwner, firstHermes, hermesIds, hermesOf, hermesVersion, homeOf, mainOn, noteHome, scoped } from '@/hermes/instance'
import { forgetFrames } from '@/state/browser-frames'
import { MissingWait, recoveredQuestion, shownQuestion, tookQuestion } from '@/state/ask-again'
import { carries, isCarried, notCarried } from '@/state/carry'
import { claimNext, held, hold, outboxKey, release, waitingHere, type Held } from '@/state/outbox'
import {
  isTodoTool,
  planFromResult,
  reactionsOf,
  settleHelpers,
  startsTurn,
  errandOf,
  todosOf,
  toggled,
  withErrand,
  withHelper,
  withPlan,
  withPreview,
  withReactions,
} from '@/features/chat/live'
import { errandsOf, sentItems, wakeItems, wakeReason, withSeenHelpers, withUnheard, type Errand, type Roster } from '@/features/chat/wake'
import { endsReply, isSet, leftByUndo, setAside } from '@shared/undone.ts'
import { absorbedOf, beginsTurn, holdsSummary, isYours, namesOf, roleOf, yoursOf } from '@shared/wake.ts'
import { sameRunning, stillRunning, type Kept, type Running } from '@/features/chat/running'
import { spokenIds } from '@/features/talk/spoken'
import { notedBy, offeredIn, startedFrom, toldBy, toSend, type Told } from '@shared/projects.ts'
import { along, asItWent, CARD_NOTE, isRunBrief, madeRoutine, proposedRoutine, soundsScheduled, toldIn, withoutNotes, type Carried } from '@shared/routines.ts'
import { isOffer, keeping, keptOf, readSuggestion } from '@shared/routine-approval.ts'
import { finalWords } from '@shared/silence.ts'
import { reportHere, reportKept } from '@/state/routines'
import { answerSuggested } from '@/state/suggestions'
import { agentRemoved, deletedChats, keepChat, keptChat, onForgetKeptFor, recoverySlot, stillOn } from '@/state/kept'
import { tellTabs } from './tabs'
import { atAddress } from './connection'
import { dataUrl } from '@/lib/data-url'
import { readingRow } from '@/lib/restore'
import { forgetSaid } from '@/state/said'

// These two items are displayed after history. Neither belongs to a turn
// Hermes knows about, even if another device sends the very same words.
type Draft = {
  mine: Extract<ChatItem, { kind: 'user' }>
  error: Extract<ChatItem, { kind: 'error' }>
  slot: string
  /** The last write we could verify, if any. */
  stored?: string
  saved: string
}

export type Chat = {
  draft?: Draft
  claim?: { id: symbol; resting?: Extract<ChatItem, { kind: 'error' }> }
  id: string
  profile: string
  runtimeId?: string
  items: ChatItem[]
  status: ChatStatus
  title?: string
  model?: string
  provider?: string
  reasoning?: string
  /** History has been loaded (or the chat is brand new). */
  ready: boolean
  /**
   * Hermes hasn't been read yet: these are the messages
   * as this device last saw them, then (state/kept.ts). Gone once it's read.
   */
  asOf?: number
  /** The last words seen mid-reply, until the live connection takes over from history. */
  preview?: ChatItem[]
  /** This device kept no copy of it to show meanwhile. */
  unkept?: boolean
  /** It couldn't be read or opened for a while: it's still being tried, and you can ask for it now. */
  stalled?: boolean
  /** Hermes has older history than what's been read: loadOlder brings it in. */
  older?: boolean
  /** Its own row has been read, so `title` is what Hermes has (none, if it's unset). */
  named?: boolean
  /** Speaker for one-to-one chats; group chats tag items individually. */
  speaker?: Speaker
  /** Counts finished replies, so widgets know to re-read files the agent may have rewritten. */
  turns?: number
  /** How the last of them ended (Hermes's word): only one that came to its end is felt (features/chat/arrivals.ts). */
  ended?: 'complete' | 'interrupted' | 'error'
  /** Hermes said it summarized the chat just now, a summary you asked for included; its history says so afterwards. */
  summarized?: boolean
  /** What the agent is working toward (/goal), while one is set. */
  goal?: Goal
  /**
   * Whether the agent goes ahead here without asking for your OK first: in
   * this chat, because you said so, or everywhere, because asking is off in
   * Hermes itself. False while it asks; unset until Hermes has said.
   */
  unasked?: Unasked
  /** Counts the times you've been sweet to the agent (thanks, <3), so its face can show it. */
  vibes?: number
  /** A turn begun elsewhere (a helper back, say) that this page hasn't shown yet: working, for lists. */
  starting?: boolean
  /** The agent has been told how routines report in this chat (shared/routines.ts). */
  told?: boolean
  /** The agent has been told it can offer to make this chat a project (shared/projects.ts). */
  offered?: boolean
  /** Which project it's in, as Hermes names it, and the folder it works in, once its own row has said. */
  place?: { project?: string; cwd?: string }
  /**
   * The chat this one was carried on from (Continue in a new chat, or a copy
   * Hermes made itself): which, what Hermes calls it, and when the copy was
   * made. Everything said before then came over with it.
   */
  from?: { id: string; title: string; at: number }
  /** Commands the agent started and left going, past the end of its reply (features/chat/running.ts). */
  running?: Running
  /** You asked for them to be stopped; Hermes hasn't said they have yet. */
  stopping?: boolean
  /** Messages for after a reply that was stopped or failed: their words go back in the box (takeBack). */
  returned?: { id: string; text: string }[]
}

export type Goal = { title: string; status: string }

type State = { chats: Record<string, Chat> }

export const useChats = create<State>(() => ({ chats: {} }))

// Two servers can use the same name for a live reply too.
const runtimeKey = (runtime: string, hermes = firstHermes()) => (hermes ?? '') + ':' + runtime
const runtimeToStored = new Map<string, string>()
/** The chat a live one's events belong to, if this page has it open. */
export const chatOfLive = (runtime: string, hermes?: string | null) => runtimeToStored.get(runtimeKey(runtime, hermes ?? undefined))
const requests = new Map<string, ServerRequest>()
const requestKey = (id: string, request: string) => JSON.stringify([hermesOfChat(id), id, request])
/**
 * What you answered in each chat, by request, until its reply is over. An answer can go down with the connection (you
 * tap just as the phone wakes), and nothing says so. But Hermes still waits then, and asks again once the chat is back
 * on: the same ask gets the same answer. A login or a key is in here too, so this stays in memory.
 */
const told = new Map<string, Map<string, { ask: string; result: Record<string, unknown> }>>()
/** Requests for a runtime id we haven't bound yet: `session.resume` delivers
 *  its open_requests just before its own result, so they wait for the bind. */
const parked = new Map<string, ServerRequest[]>()
let attaching = 0
/**
 * What's said in a chat as this page gets on it, from a turn's start or end there: Hermes says so at once, and what tells
 * which chat that is can take a moment longer (a gateway is asked two more things). It's heard once that's known (`resume`).
 */
const early = new Map<string, (GatewayEvent | ServerRequest)[]>()
const STARTS_OR_ENDS = new Set<string>(['message.start', 'message.complete', 'error'])
/** The ones another store routes (`resumeHolding`): what comes for them is for it to hear. */
const elsewhere = new Set<string>()
function heardEarly(key: string, heard: GatewayEvent | ServerRequest) {
  const from = 'type' in heard && STARTS_OR_ENDS.has(heard.type)
  if (!attaching || elsewhere.has(key) || !(from || early.has(key))) return false
  early.set(key, [...(early.get(key) ?? []), heard])
  return true
}
/** Reasoning that may just echo the answer (a Codex quirk) — held until complete. */
const pendingReasoning = new Map<string, string>()
/** Each chat's tool calls still running, so an approval about one can say what it will act on. */
const runningCalls = new Map<string, Map<string, ToolCall>>()
/** What the calls history leaves unfinished were given, by their steps. (Not on the step: this device keeps those, and a password can be in it.) */
const given = new Map<string, unknown>()

let n = 0
const uid = (p: string) => `${p}-${Date.now().toString(36)}-${(n++).toString(36)}`

// ── Store helpers ───────────────────────────────────────────────────────────

function patch(id: string, fn: (c: Chat) => Partial<Chat> | void) {
  flushWords(id)
  useChats.setState((s) => {
    const chat = s.chats[id]
    if (!chat) return s
    const draft = chat.draft
    const history = draft ? { ...chat, items: chat.items.filter((i) => i !== draft.mine && i !== draft.error) } : chat
    const next = fn(history)
    if (!next) return s
    const updated = { ...history, ...next }
    if (updated.draft && !isBusy(updated) && !updated.starting) {
      updated.items = [...updated.items, updated.draft.mine, updated.draft.error]
    }
    return { chats: { ...s.chats, [id]: updated } }
  })
}

// A copy on another server can take this one's place and give way to it
// again while history or a live reply is on the way.
const copies = new Map<string, symbol>()
function stillHere(id: string, hermes = hermesOfChat(id)) {
  const copy = copies.get(id)
  const valid = stillOn(hermes)
  return () => copies.get(id) === copy && valid()
}

function ensure(id: string, profile: string) {
  noteHome(id, hermesOf(profile))
  const previous = getChat(id)
  if (previous && previous.profile !== profile) forget(id)
  if (previous?.profile !== profile) {
    copies.set(id, Symbol())
    useChats.setState((s) => ({
      chats: { ...s.chats, [id]: { id, profile, items: [], status: 'idle', ready: false } },
    }))
  }
}

/** The Hermes a chat is on: its agent's. */
const hermesOfChat = (id: string) => {
  const chat = getChat(id)
  return chat ? hermesOf(chat.profile) : (homeOf(id) ?? firstHermes())
}

function bindRuntime(id: string, runtimeId: string) {
  const hermes = hermesOfChat(id)
  const previous = getChat(id)?.runtimeId
  if (previous && previous !== runtimeId) runtimeToStored.delete(runtimeKey(previous, hermes))
  runtimeToStored.set(runtimeKey(runtimeId, hermes), id)
  // Calls that name only the live chat go to its Hermes (hermes/route.ts).
  noteHome(runtimeId, hermes)
  patch(id, () => ({ runtimeId }))
  const key = runtimeKey(runtimeId, hermes)
  const waiting = parked.get(key)
  parked.delete(key)
  waiting?.forEach(onServerRequest)
}

/**
 * Resume a runtime that another store routes (a group member's copy of a
 * room). What it re-delivers waits with ours, and is handed back with it.
 */
export async function resumeHolding<T extends { session_id: string }>(call: () => Promise<T>, hermes = firstHermes()) {
  attaching++
  try {
    const res = await call()
    const key = runtimeKey(res.session_id, hermes)
    elsewhere.add(key)
    const held = [...(parked.get(key) ?? []), ...(early.get(key) ?? []).flatMap((it) => ('type' in it ? [] : it))]
    for (const kept of [parked, early]) kept.delete(key)
    return { res, held }
  } finally {
    attaching--
  }
}

// A direct read (copy, save, send, leave) needs everything heard so far.
// Rendering reads the published snapshot through useChats.
export function getChat(id: string) {
  flushWords(id)
  return useChats.getState().chats[id]
}

// ── History ─────────────────────────────────────────────────────────────────

export type Row = {
  id?: number
  role: string
  content?: string | null
  /** What the agent read, where that isn't just your words: what Murmur added (`asItWent`), or an answer you cut in on (`changedCourse`). */
  api_content?: unknown
  /** The pictures saved in your message itself, when Hermes saved it in parts. */
  pictures?: string[]
  tool_calls?: { id?: string; call_id?: string; function?: { name: string; arguments?: string } }[] | null
  tool_call_id?: string | null
  tool_name?: string | null
  reasoning?: string | null
  finish_reason?: string | null
  /** Hermes's flags: whether the agent still reads it, and whether a summary took its place. */
  active?: unknown
  compacted?: unknown
  display_kind?: string | null
  /** `submission_id`: what the request was sent as (a group's turn names its room task there). */
  submission_id?: string
  display_metadata?: { reactions?: unknown; submission_id?: unknown; submission_ids?: unknown; error_surface?: unknown; notification_category?: unknown; _queued_prompt?: unknown } | null
  /** What Hermes shows for your message when that isn't its content: one sent mid-reply, or carried inside a chat's summary. */
  display_content?: string | null
  /** Hermes's flag on a message that holds its summary of the chat so far. */
  _compressed_summary?: boolean
  /** Hermes's own id for a message, and those of yours it joined onto one (`absorbedOf`). */
  message_uid?: string | null
  absorbed_message_uids?: unknown
  timestamp?: number
  /** What it has waiting for the turn under way to end (`inTurn`). */
  queued?: string
}

/** The agent's tapbacks land on the message itself; a step saying so would narrate it. */
const QUIET_TOOLS = new Set(['react_to_message'])
/** Hermes's note on a reply its restart (or shutdown) cut off: "Gateway restarting: this turn was interrupted…". */
const RESTARTED = /^\s*Gateway (?:restarting|shutting down):/
/** What a reply cut off by Hermes restarting says. */
const CUT_BY_RESTART = 'Hermes restarted before this reply finished.'
/** Hermes's note on a message stopped before the agent had begun on it, which it doesn't keep. */
const NOT_BEGUN = /Your message was not processed/

/** A stored call, or the calls a "tool_call" made: `{"calls":[{"name":"mcp__umbrel__…","arguments":{…}}]}`. */
function viaToolCall(name = 'tool', args?: unknown): { name: string; args?: unknown }[] {
  if (name !== 'tool_call') return [{ name, args }]
  try {
    const parsed = (typeof args === 'string' ? JSON.parse(args) : args) as { calls?: unknown }
    const calls = Array.isArray(parsed?.calls) ? (parsed.calls as { name?: unknown; arguments?: unknown }[]) : []
    const named = calls.filter((c) => typeof c?.name === 'string')
    if (named.length) return named.map((c) => ({ name: String(c.name), args: c.arguments }))
  } catch {
    /* not the shape we know: keep the call as it was */
  }
  return [{ name, args }]
}

/** What a saved call was given, which Hermes keeps as JSON. */
function givenIn(args: unknown): unknown {
  try {
    return typeof args === 'string' ? JSON.parse(args) : args
  } catch {
    return undefined
  }
}

/** Reading an email the agent found earlier in the chat: "Reading ‘<its subject>’" from the start. */
function mailRead(name: string, args: unknown, subjects: Map<string, string> | undefined) {
  if (name !== 'email_read' || !subjects) return undefined
  let parsed = args
  try {
    if (typeof args === 'string') parsed = JSON.parse(args)
  } catch {
    return undefined
  }
  const id = (parsed as { id?: unknown } | null)?.id
  const subject = typeof id === 'string' ? subjects.get(id) : undefined
  return subject ? readingLabel(subject) : undefined
}

/** Per live chat: what its email searches found (message id → subject). */
const mailSubjects = new Map<string, Map<string, string>>()

/** Where the agent started the chat from, if it did with this message, and all of it: that's what goes when it's asked again. */
function startedOf(raw: string) {
  const from = startedFrom(raw)
  return from && { ...from, whole: raw }
}

/** `errands`: the helpers the agent sent off, from these rows or a wider look at the chat. */
function rowsToItems(rows: Row[], speaker?: Speaker, errands: Map<string, Errand> = errandsOf(rows), previous?: number): ChatItem[] {
  const items: ChatItem[] = []
  const tools = new Map<string, Extract<ChatItem, { kind: 'tool' }>[]>()
  const argsOf = new Map<Extract<ChatItem, { kind: 'tool' }>, unknown>()
  const plans = new Set<string>()
  // What the agent's email searches found, so a read says which email.
  const subjects = new Map<string, string>()
  // Messages of yours shown on their own: not again where Hermes joined them onto a wake.
  const kept = new Set(rows.flatMap((r) => (r.message_uid && r.display_kind !== 'hidden' && isYours(r) ? [r.message_uid] : [])))
  for (const [n, row] of rows.entries()) {
    const at = (row.timestamp ?? 0) * 1000
    const key = `h${row.id ?? items.length}`
    // Where Hermes summarized the chat so far, the step says so. (A summary
    // folded into a message is shown with that message, below. One folded into
    // the agent's last reply can be followed by that reply, saved again.)
    const summary = (row.role === 'user' || row.role === 'assistant') && holdsSummary(row)
    const again = summary && !!row.message_uid && rows[n + 1]?.message_uid === row.message_uid
    const shown = typeof row.display_content === 'string' && !again ? row.display_content : undefined
    const bare = summary && shown == null
    if (bare && !row.tool_calls?.length) {
      if (items.at(-1)?.kind !== 'compaction') items.push({ kind: 'compaction', id: key, status: 'done', speaker })
      continue
    }
    // A hidden row's words aren't for the person: a plugin goes over what the agent writes before anyone
    // reads it, or a wake may leave nothing to say. What the agent did there still shows, as it did live.
    // (Nothing showed of a turn Hermes muted, about a warning of its own.)
    const hidden = row.display_kind === 'hidden'
    const muted = row.display_metadata?.notification_category === 'diagnostic'
    if (hidden && (muted || row.role !== 'assistant' || !row.tool_calls?.length)) continue
    // Hermes writing in the person's name: waking the agent (a helper back, say) or a note to the model.
    if (row.role === 'user' && !isYours(row)) {
      items.push(...wakeItems(row, key, errands, rows[n + 1]?.role === 'assistant', kept))
      // The summary was folded into it: the reply it wakes the agent for begins there.
      if (summary) items.push({ kind: 'compaction', id: `${key}-sum`, status: 'done', speaker })
      continue
    }
    if (row.role === 'user') {
      const raw = shown ?? row.content ?? ''
      const yours = yoursIn(raw, { id: key, at, pictures: row.pictures, names: namesOf(row), steered: row.display_kind === 'steer' })
      if (yours) {
        items.push({
          ...yours,
          rowId: row.id,
          ...(changedCourse(row) && previous != null && row.timestamp != null && {
            stoppedAfter: Math.max(1, Math.round(row.timestamp - previous)),
          }),
          reactions: reactionsOf(row.display_metadata?.reactions),
          started: startedOf(raw),
          brief: isRunBrief(raw, row.display_metadata) || undefined,
          knows: toldBy(asItWent({ ...row, content: raw })),
        })
      }
      previous = row.timestamp
      // Its reply begins where Hermes summarized what came before.
      if (summary) items.push({ kind: 'compaction', id: `${key}-sum`, status: 'done', speaker })
    } else if (row.role === 'assistant') {
      if (row.display_kind === 'failed_turn') {
        // Hermes keeps why with the row. Say what happened just as we did live.
        const failure = replyFailure(row.display_metadata?.error_surface)
        items.push(
          failure
            ? { kind: 'error', id: key, ...failure }
            : {
                kind: 'notice',
                id: key,
                text: RESTARTED.test(row.content ?? '') ? CUT_BY_RESTART : 'This reply was stopped before it finished.',
              },
        )
        continue
      }
      // Stop pressed mid-reply: Hermes saves its own note as the reply. Say what it said live.
      if (INTERRUPTED.test(row.content ?? '') && !row.tool_calls?.length) {
        if (items.at(-1)?.kind !== 'notice') items.push({ kind: 'notice', id: key, text: 'Stopped' })
        continue
      }
      if (summary) items.push({ kind: 'compaction', id: `${key}-sum`, status: 'done', speaker })
      if (row.reasoning?.trim()) {
        items.push({
          kind: 'thinking',
          id: `${key}-r`,
          text: row.reasoning.trim(),
          streaming: false,
          startedAt: at,
          endedAt: at,
          speaker,
        })
      }
      // The model writes before it calls tools: its words go first.
      const text = hidden || bare ? '' : (shown ?? row.content)?.trim()
      if (text) {
        const reactions = reactionsOf(row.display_metadata?.reactions)
        items.push({ kind: 'assistant', id: key, text, streaming: false, at, speaker, rowId: row.id, reactions })
      }
      for (const call of row.tool_calls ?? []) {
        const callId = call.id ?? call.call_id
        // Tools reached through Hermes's tool search are stored as one "tool_call" wrapping the real calls.
        const calls = viaToolCall(call.function?.name, call.function?.arguments)
        // The checklist (and the agent's tapbacks) show as themselves, not as steps.
        if (calls.every((c) => isTodoTool(c.name) || QUIET_TOOLS.has(c.name))) {
          if (calls.some((c) => isTodoTool(c.name))) for (const id of [call.id, call.call_id]) if (id) plans.add(id)
          continue
        }
        const steps = calls.map(({ name, args }, n) => {
          const label = toolLabel(name, args)
          const tool: Extract<ChatItem, { kind: 'tool' }> = {
            kind: 'tool',
            id: `${key}-${callId}${n ? `-${n}` : ''}`,
            callId: n ? undefined : callId,
            name,
            label: mailRead(name, args, subjects) ?? label.label,
            detail: label.detail,
            app: label.app,
            page: label.page,
            // Done once its result row turns up; one still waiting (on your OK, say) is still going.
            status: 'running',
            startedAt: at,
            speaker,
          }
          argsOf.set(tool, args)
          given.set(tool.id, givenIn(args))
          return tool
        })
        items.push(...steps)
        if (call.id) tools.set(call.id, steps)
        if (call.call_id) tools.set(call.call_id, steps)
      }
    } else if (row.role === 'tool' && row.tool_call_id && plans.has(row.tool_call_id)) {
      const plan = planFromResult(row.content)
      if (plan) items.splice(0, items.length, ...withPlan(items, plan.todos, plan.revision, `${key}-plan`))
    } else if (row.role === 'tool' && row.tool_call_id) {
      const steps = tools.get(row.tool_call_id) ?? []
      // Helpers sent off to work in the background: their card takes the place of the step that sent them.
      const sent = sentItems(row, errands)
      if (sent.length) {
        const gone = new Set<ChatItem>(steps)
        items.splice(0, items.length, ...items.filter((i) => !gone.has(i)), ...sent)
        continue
      }
      for (const tool of steps) {
        given.delete(tool.id)
        tool.status = /"exit_code":\s*-1|BLOCKED:|"error":\s*"/.test(row.content ?? '') ? 'error' : 'done'
        tool.endedAt = (row.timestamp ?? 0) * 1000
        tool.label = resultLabel(tool.name, row.content) ?? tool.label
        tool.took = tookFor(tool.name, row.content)
        for (const [id, subject] of foundSubjects(tool.name, row.content)) subjects.set(id, subject)
        const media = toolMedia(tool.name, row.content)
        if (media.length) tool.media = media
        const shot = tool.status === 'done' ? shotOf(tool.name, argsOf.get(tool), row.content) : null
        if (shot) tool.shot = shot
        const found = tool.status === 'done' ? foundIn(tool.name, argsOf.get(tool), row.content) : undefined
        if (found) tool.found = found
        const made = tool.status === 'done' ? madeRoutine(tool.name, row.content) : undefined
        if (made) tool.routineId = made
        const proposed = tool.status === 'done' ? proposedRoutine(tool.name, row.content) : undefined
        if (proposed) {
          tool.proposed = proposed
          tool.suggests = readSuggestion(argsOf.get(tool), proposed, tool.startedAt)
        }
        const noted = tool.status === 'done' ? notedBy(tool.name, argsOf.get(tool)) : undefined
        if (noted) tool.noted = noted
        const card = tool.status === 'done' ? cardOf(row.content) : undefined
        if (card) tool.card = card
        const used = tool.callId && cardUsedOn(tool.name, row.content)
        if (used) items.splice(0, items.length, ...withCardUsed(items, tool.callId!, used, speaker))
      }
    }
  }
  return items
}

/**
 * The steps in a stretch of saved rows, named for their calls as the live
 * stream names them, so a step keeps its place from when it starts to after
 * it's read back. How a group finds its agents' steps (state/group-steps.ts).
 */
export function stepsIn(rows: Row[]): Extract<ChatItem, { kind: 'tool' }>[] {
  return rowsToItems(rows).flatMap((item) =>
    item.kind === 'tool' ? [{ ...item, id: `tool-${item.id.replace(/^h\d+-/, '')}` }] : [],
  )
}

/** A message's words, when Hermes saved it in parts (text beside a picture): the text, without the rest (picturesIn reads your pictures). */
function words(content: unknown): string | null {
  if (typeof content === 'string' || content == null) return content ?? null
  const parts = Array.isArray(content) ? content : [content]
  return parts
    .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
    .join('')
}

/** A saved row as this page reads it: whatever shape Hermes kept its words in, they're text here, and your pictures beside them. */
function plain(row: Row): Row {
  const calls = Array.isArray(row.tool_calls) ? row.tool_calls.filter((c) => c && typeof c === 'object') : null
  const role = roleOf(row)
  const pictures = role === 'user' ? picturesIn(row.content) : []
  return {
    ...row,
    role,
    content: words(row.content),
    pictures: pictures.length ? pictures : undefined,
    reasoning: typeof row.reasoning === 'string' ? row.reasoning : null,
    tool_calls: calls,
  }
}

/** The most rows Hermes sends at once. A page that full may have older rows behind it. */
const PAGE = 500

/**
 * A chat's saved rows, oldest first: its newest page, or the one `offset`
 * rows back from its end. Every message, including the ones Hermes has
 * since summarized for the model (its own clients read them the same way).
 * `pictures: false` leaves the pictures in messages out, for a read that's
 * only after the steps.
 */
export async function readRows(id: string, profile: string, offset = 0, { limit = PAGE, pictures = true } = {}) {
  const query =
    `profile=${encodeURIComponent(profile)}&order=latest&limit=${limit}&include_compacted=true` +
    (pictures ? '' : '&inline_images=false')
  const { messages } = await api.get<{ messages: Row[] }>(
    `/api/sessions/${encodeURIComponent(id)}/messages?${query}${offset ? `&offset=${offset}` : ''}`,
    // A server that has gone out of reach can leave a request hanging for minutes: give up, and try again.
    { signal: AbortSignal.timeout(30_000) },
  )
  const rows = messages.map(plain)
  // What Undo left behind says nothing. (Its rows still count: Hermes gives the pages by them.)
  const left = leftByUndo(rows, messages.length < limit)
  return inTurn(rows.map((row) => (left.has(row) ? unsaid(row) : row)))
}

const unsaid = ({ id, role, timestamp }: Row): Row => ({ id, role, timestamp, display_kind: 'hidden' })

/** Whether a turn answers this message: not one that steered a reply under way. */
const opensTurn = (row: Row) => beginsTurn(row) && row.display_kind !== 'steer'

/**
 * A message for after the turn under way, a dashboard saves at once, among that turn's steps, and anew when its own
 * begins, and this first copy goes just after that. So till then its row says nothing, but for what's `queued` in it
 * (`resume`). (News for the agent can be answered before it.) One that a Stop left without a turn stays so for good: it
 * goes before what you asked next, if that isn't it again.
 */
function inTurn(rows: Row[]) {
  const waits = (row: Row) => row.display_metadata?._queued_prompt === true
  if (!rows.some(waits)) return rows
  const waiting: Row[] = []
  const placed = rows.flatMap((row, n) => {
    if (waits(row)) return waiting.push(row), []
    const asked = opensTurn(row) ? yoursOf(row) : undefined
    if (asked == null) return row
    const again = (one: Row) => isAmong(one.content ?? '', asked)
    // (Sent at the same moment as this, it can be saved just ahead of it, with no turn under way yet: it waits for this one.)
    const next = n > 1 && waits(rows[n - 1]) && endsReply(rows[n - 2]) && !again(rows[n - 1]) ? waiting.splice(-1) : []
    return [...waiting.splice(0, Infinity, ...next).map((left) => (again(left) ? unsaid(left) : left)), row]
  })
  return [...placed, ...waiting.map((row) => ({ ...unsaid(row), queued: row.content ?? undefined }))]
}

/**
 * How far back each chat's history has been read: the oldest rows read, how
 * many rows from the end they reach, the wakes bringing helpers back read
 * in the rows after them (helpers sent further back come back in any of them),
 * and every call sending helpers off read so far (a wake read later settles
 * their cards).
 */
const reach = new Map<string, { rows: Row[]; offset: number; backs?: Row[]; sends?: Row[] }>()
const sendsIn = (rows: Row[]) => rows.filter((r) => r.role === 'tool' && r.tool_name === 'delegate_task')
/** `more` added to `rows`, each row once, in the order they were saved (older or newer, `more` goes in its place). */
const adding = (rows: Row[] = [], more: Row[]) => {
  const have = new Set(rows.map((r) => r.id))
  return [...more.filter((r) => !have.has(r.id)), ...rows].sort((a, b) => (a.id ?? 0) - (b.id ?? 0))
}
/** The newest row of each chat read here (the rows on screen say the rest). */
const newest = new Map<string, number>()
const newestOf = (rows: Row[]) => rows.reduce((max, r) => Math.max(max, r.id ?? 0), 0)

// The latest answer can already be here while the question it answers is
// still missing. Remember how far to read even across a dropped connection.
const gaps = new Map<string, number>()
const checkingWords = (c?: Chat) => c?.items.some((i) => i.kind === 'user' && i.checkingAfter != null)

/** Each chat's read of what was said elsewhere: until it's in, your last message here may not be your last (`upToDate`). */
const coming = new Map<string, Promise<unknown>>()

async function fillGap(id: string, through: number, followUp = false) {
  const valid = stillHere(id)
  gaps.set(id, through)
  const waits = [0, 250, 1000, 4000]
  for (let attempt = 0; ; attempt++) {
    const wait = waits[attempt] ?? 30_000
    if (attempt >= waits.length && !checkingWords(getChat(id))) return
    if (wait) await nextTry(id, wait)
    if (!valid() || gaps.get(id) !== through || (wait && !viewing.has(id))) return
    // A message on its way could be in what's read. Once its turn is heard starting, all from before it can come in
    // (and doesn't wait for its end: that can be hours, on a card nobody has answered).
    if (wait && isBusy(getChat(id)) && !turnBegan.has(id)) continue
    // Older chats finish the first answer before starting a late correction
    // as a second question. A match can be used at once, a miss needs a
    // second look once that next question has had a chance to start.
    const read = catchUp(id, false, undefined, undefined, { followUp: followUp && attempt < 2 })
    coming.set(id, read)
    if (await read) return
  }
}

const reading = new Map<string, Promise<void>>()

/** Bring in the page of a chat's history before the oldest one read. */
export function loadOlder(id: string) {
  let task = reading.get(id)
  if (!task) {
    task = readOlder(id).finally(() => {
      if (reading.get(id) === task) reading.delete(id)
    })
    reading.set(id, task)
  }
  return task
}

/**
 * Read a chat back to its first message, for what needs all of it: finding
 * something said in it, or handing the whole of it over. Nothing to do for a
 * chat that fits in one page, which is most of them.
 */
export async function loadWhole(id: string) {
  const valid = stillHere(id)
  while (valid() && getChat(id)?.older) {
    const before = reach.get(id)?.offset
    await loadOlder(id)
    // (A read that got nowhere would be asked again for ever.)
    if (reach.get(id)?.offset === before) break
  }
}

async function readOlder(id: string) {
  const chat = getChat(id)
  const read = reach.get(id)
  if (!chat?.older || !read) return
  const valid = stillHere(id)
  const page = await readRows(id, chat.profile, read.offset)
  if (!valid() || !getChat(id)) return
  // Rows saved since push every page back a little: what's already read is left out.
  const have = new Set(read.rows.map((r) => r.id))
  const overlap = page.findIndex((r) => r.id != null && have.has(r.id))
  const rows = overlap < 0 ? page : page.slice(0, overlap)
  const backs = rows.length ? adding(read.backs, read.rows.filter((r) => wakeReason(r) === 'helpers')) : read.backs
  reach.set(id, { rows: rows.length ? rows : read.rows, offset: read.offset + page.length, backs, sends: adding(read.sends, sendsIn(rows)) })
  // Read with the rows after them, so a step whose result is on the newer page shows as done, and
  // helpers as they came back, however much later.
  const items = rowsToItems([...rows, ...read.rows], chat.speaker, errandsOf([...rows, ...read.rows, ...(read.backs ?? [])]))
  patch(id, (c) => {
    const shown = new Set(c.items.map((i) => i.id))
    const at = items.findIndex((i) => shown.has(i.id))
    return { items: [...items.slice(0, at < 0 ? items.length : at), ...c.items], older: page.length >= PAGE }
  })
  void askAfterHelpers(id)
}

const rowOf = (i: ChatItem) => (i.kind === 'user' || i.kind === 'assistant' || i.kind === 'wake' ? i.rowId : undefined)

// Hermes keeps these words separately from what the person wrote. A plain
// nudge can start another answer too, but has no interruption checkpoint.
const changedCourse = (row: Row) =>
  row.role === 'user' && typeof row.api_content === 'string' &&
  row.api_content.startsWith('[Context from the interrupted assistant response]\n[This response was interrupted by a user correction.]')

/** The new answer can be streaming by the time its question arrives. Keep
 * what it has said since the split, replacing only the earlier part. */
async function readChange(id: string) {
  const valid = stillHere(id)
  const before = new Set(getChat(id)?.items.map((i) => i.id))
  const turn = ends.get(id)
  for (const wait of [0, 200, 400, 800, 1600]) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait))
    if (!valid() || ends.get(id) !== turn || !isBusy(getChat(id))) return
    if (await catchUp(id, true, before, undefined, { split: true })) return
  }
}

type Sent = Extract<ChatItem, { kind: 'user' }>

/** Whether a message's words are all there in what Hermes answered as one, with this `between` each. */
const isAmong = (text: string, all: string, between = '\n\n') => !!text && (between + all + between).includes(between + text + between)

/** Match each saved row once. Leave just the unsaved messages in yours.
 * A reload needs the same boundaries and order as a live history read. */
function matchSent(yours: Sent[], rows: ChatItem[], checks: Held[], shown?: Map<number, ChatItem>) {
  for (const check of checks) {
    const at = yours.findIndex((y) => y.id === check.id)
    if (at < 0) continue
    const mine = yours[at]
    // The first question may still have had no row number when the same
    // words were sent again. Reserve its first occurrence for that question.
    if (check.original) {
      const first = rows.find((i) => i.kind === 'user' && i.text === check.original && (i.rowId ?? 0) > (check.after ?? 0))
      if (first?.kind === 'user') yours[at] = { ...mine, checkingAfter: first.rowId }
    }
    // Acknowledged neighbours no longer need a place in the outbox, but
    // their words can still be part of the row that proves delivery.
    if (check.group) {
      let insert = at
      for (const note of check.group) {
        const known = yours.findIndex((y) => y.id === note.id)
        if (known >= 0) insert = known + 1
        else yours.splice(insert++, 0, { ...note, kind: 'user', at: mine.at, steered: true })
      }
    }
  }
  const saved = new Map<string, Sent>()
  const joined: string[] = []
  const take = (i: Sent, its: Sent[]) => {
    saved.set(i.id, its[0])
    joined.push(...its.slice(1).map((y) => y.id))
    for (const y of its) yours.splice(yours.indexOf(y), 1)
  }
  for (const i of [...rows].reverse()) {
    if (i.kind !== 'user' || i.rowId == null || shown?.has(i.rowId)) continue
    // By what it was sent under, or where Hermes doesn't keep that, by its words.
    const named = (y: Sent) => (y.names && i.names ? y.names.some((name) => i.names!.includes(name)) : undefined)
    const mine = yours.findLast((y) => y.text === i.text && (i.rowId ?? 0) > (y.checkingAfter ?? -1) && named(y) !== false)
    if (mine) {
      take(i, [mine])
      continue
    }
    const unsure = yours.some((y) => y.checkingAfter != null)
    let group: Sent[] = []
    if (i.text.includes('\n') && unsure) {
      // Several corrections taken together are one row. Require the whole
      // row in order, including every newline, and consume each note once.
      for (let end = yours.length - 1; end > 0; end--) {
        let words = ''
        let uncertain = false
        let start = end
        for (; start >= 0; start--) {
          const note = yours[start]
          if (!note.steered || (i.rowId ?? 0) <= (note.checkingAfter ?? -1)) break
          uncertain ||= note.checkingAfter != null
          words = words ? note.text + '\n' + words : note.text
          if (words.length >= i.text.length) break
        }
        if (!uncertain || words !== i.text) continue
        group = yours.slice(start, end + 1)
        break
      }
    }
    // Others' can be in it too. Those Hermes has said it has are among them (docs/hermes/chat-protocol.md, §4.1).
    const among = (y: Sent) =>
      !y.pending && !unsure && (y.steered ? isAmong(y.text, i.text, '\n') : unstarted.has(y.id) && isAmong(y.text, i.text))
    if (!group.length) group = yours.filter((y) => named(y) ?? among(y))
    if (group.length) take(i, group)
  }
  return { saved, joined }
}

/**
 * A turn this page didn't start: sent from another device, or an edit, retry
 * or queued turn begun elsewhere. Its message never came through here, but
 * Hermes saved it before the turn began, so take the chat as saved up to that
 * message and keep what has streamed in since. With `live` false the turn is
 * over (we were away for it) and the whole saved chat is taken. Messages
 * already on screen stay as they are; `before` is what was on screen when
 * the turn began, so what has come in since stays too. Says whether anything
 * was missing.
 */
async function catchUp(
  id: string,
  live: boolean,
  before = new Set(getChat(id)?.items.map((i) => i.id)),
  since?: number,
  { split, followUp }: { split?: boolean; followUp?: boolean } = {},
) {
  const chat = getChat(id)
  if (!chat?.ready) return false
  const turn = ends.get(id)
  const valid = stillHere(id)
  const page = await readRows(id, chat.profile).catch(() => null)
  const current = getChat(id)
  if (!page || !valid() || !current) return false
  // The next turn may already be on screen. An earlier answer mustn't replace it.
  const latest = newestOf(page)
  if (latest < newestHere(id) || latest < (gaps.get(id) ?? 0)) return false
  const shown = new Map(current.items.flatMap((i) => (rowOf(i) != null ? [[rowOf(i)!, i] as const] : [])))
  // The turn ended while we read: its end takes the whole saved chat instead.
  if (live && (split ? turn !== ends.get(id) || !isBusy(current) : !begunElsewhere.has(id))) return false
  // A turn heard starting brings its own steps, whichever read this is: what's here from before it is what was on screen
  // then, and what's saved from before it is what was there then. Its message came after.
  const under = split ? undefined : turnBegan.get(id)
  if (under) before = under.before
  const rows = under && !live ? page.filter((r) => (r.id ?? 0) <= under.after) : page
  // The turn's own message (yours or Hermes's), hidden ones included. Rows
  // after it are the turn's steps so far, which are already streaming in.
  const at = rows.findLastIndex((r) => (split ? beginsTurn(r) : opensTurn(r)) && (!live || (r.id ?? 0) > (under?.after ?? 0)))
  if (split && (at < 0 || !changedCourse(rows[at]) || shown.has(rows[at].id ?? -1))) return false
  if (split) splitTurns.add(id)
  // Compared with what started a turn on screen: a reply this page saw can be saved after that message.
  const opened = chat.items.flatMap((i) => (startsTurn(i) && rowOf(i) != null ? [rowOf(i)!] : []))
  // (`since`: the newest row this page had, when anything saved after it is missing: a reply to a message on screen, say.)
  const checking = !live && !current.starting && !isBusy(current) && checkingWords(current)
  const newer = checking || (!live && gaps.has(id)) || (since != null && latest > since)
  if ((!rows.length && !checking) || (!newer && (at < 0 || (rows[at].id ?? 0) <= Math.max(0, ...opened)))) return false
  const errands = errandsOf(rows)
  const said = rowsToItems(rows.slice(0, live ? at : rows.length), chat.speaker, errands)
  const asking = live ? rowsToItems([rows[at]], chat.speaker, errands, rows.slice(0, at).findLast(isYours)?.timestamp) : []
  // A message of yours stays the one on screen once it's saved, though its row isn't known here yet:
  // one that steered a reply (in that reply, or as the turn Hermes answered next), or one sent while
  // this read. It has only its words to be known by: each goes with the newest saved message in them.
  const yours = current.items.filter((i): i is Extract<ChatItem, { kind: 'user' }> => i.kind === 'user' && i.rowId == null && i !== current.draft?.mine)
  const checks = checkingWords(current) ? held(chat).filter((m) => m.checking) : []
  const sentUnder = new Map(yours.flatMap((i) => (i.names ?? []).map((name) => [name, i] as const)))
  const { saved, joined } = matchSent(yours, [...said, ...asking], checks, shown)
  // One of yours answered before the turn began isn't its message, which isn't saved yet. (Known
  // only by its words until Hermes says which row it is. A reply whose row is from before it
  // answered another.)
  const mine = live && asking[0] ? saved.get(asking[0].id) : undefined
  const now = current.items
  const answers = (i: ChatItem) => i.kind === 'assistant' && before.has(i.id) && (i.rowId ?? Infinity) > (rows[at].id ?? 0)
  if (mine && now.slice(now.findIndex((i) => i.id === mine.id) + 1).some(answers)) return false
  // (A step that came in as this was read is in both.)
  const steps = new Map(now.flatMap((i) => (i.kind === 'tool' && !before.has(i.id) ? [[i.id, i] as const] : [])))
  const known = (i: ChatItem): ChatItem => {
    const was = shown.get(rowOf(i) ?? -1) ?? (i.kind === 'tool' ? steps.get(`tool-${i.callId}`) : undefined)
    const mine = saved.get(i.id)
    if (was || !mine || i.kind !== 'user') return was ?? i
    // (Said when you sent it, not when Hermes got to it; and asked again, still the one first sent.)
    const as = (i: Sent, mine?: Sent): Sent => (mine ? { ...i, id: mine.id, at: mine.at, ...(mine.was && { was: mine.was }) } : i)
    return { ...as(i, mine), ...(i.parts && { parts: i.parts.map((part) => as(part, sentUnder.get(part.names![0]))) }) }
  }
  const earlier = said.map(known)
  const prompt = asking.map(known)
  const unsaved = new Set(yours.map((i) => i.id))
  // A steer has no submission id to retry under. Once the reply is over and
  // history is current, give back any words it can't account for as a draft.
  const backToBox = checking ? yours.filter((i) => i.checkingAfter != null && before.has(i.id)) : []
  if (followUp && backToBox.length) return false
  for (const i of backToBox) unsaved.delete(i.id)
  // On its way to Hermes, or waiting there for its turn, or, while one's under way, for a step of it to take it in.
  const going = (i: Sent) =>
    !!i.pending || i.checkingAfter != null || unstarted.has(i.id) || (i.steered ? !!i.steering || live || !!under : !!i.names)
  // Helpers sent further back, on pages read before, are back by the wakes read now (and so are those read later).
  const read = reach.get(id)
  const backs = rows.filter((r) => wakeReason(r) === 'helpers')
  const sends = adding(read?.sends, sendsIn(rows))
  const returned = backs.length ? errandsOf([...sends, ...rows]) : undefined
  const settled = new Map(returned ? sends.flatMap((r) => sentItems(r, returned)).map((h) => [h.id, h] as const) : [])
  if (read) reach.set(id, { ...read, sends, backs: adding(read.backs, backs) })
  patch(id, (c) => {
    // Only a full page can leave earlier rows off the front. Otherwise
    // the first familiar item might be the reply to a rewound question.
    const ids = new Set(earlier.map((i) => i.id))
    const from = page.length < PAGE ? 0 : c.items.findIndex((i) => ids.has(i.id))
    const back = c.items.slice(0, Math.max(0, from))
    const items = [
      ...(back.some((i) => (rowOf(i) ?? Infinity) < (rows[0].id ?? 0)) ? back.map((i) => settled.get(i.id) ?? i) : []),
      ...earlier,
      // Side questions and commands live only on this page, and a message of yours on its way isn't
      // saved yet. (Or it was after what's read here: the turn under way's.)
      ...c.items.flatMap((i) => {
        if (!before.has(i.id)) return []
        if (isSide(i) || (under && !live && (rowOf(i) ?? 0) > under.after)) return i
        if (i.kind !== 'user' || !unsaved.has(i.id) || !going(i)) return []
        // (Said too late for the reply before, it's for this one.)
        return live && i.steered ? { ...i, steering: true } : i
      }),
      ...prompt,
      ...c.items.filter((i) => !before.has(i.id)),
    ]
    // A read that overlapped another brings in what that one already did: each item once.
    const seen = new Set<string>()
    const once = items.filter((i) => !seen.has(i.id) && seen.add(i.id))
    // Helpers this page watched keep what it saw of them (what each said, how long it took), and the cards answered on
    // it stay where they were.
    return {
      items: withAnswered(withSeenHelpers(once, c.items), c.items),
      ...(backToBox.length && { returned: backInBox(c, backToBox) }),
    }
  })
  for (const mine of saved.values()) {
    onceSaved(mine.id)
    if (mine.checkingAfter != null) release(chat, [mine.id])
  }
  joined.forEach(onceSaved)
  if (joined.length) release(chat, joined)
  if (!live) gaps.delete(id)
  newest.set(id, Math.max(newest.get(id) ?? 0, newestOf(live ? rows.slice(0, at + 1) : rows)))
  // Helpers read back with it: Hermes is asked whether they're at work.
  void askAfterHelpers(id)
  return true
}

/**
 * A turn begun elsewhere, brought in as it starts. Hermes saves its message
 * just after it starts the turn, once the agent's ready to answer it (a few
 * seconds on a small box), so look again
 * a few times, keeping what streams in meanwhile; the turn's end catches up
 * on anything still missing.
 * Not `live`: a turn joined part-way on a new connection, whose steps so far are read too.
 */
async function catchUpTurn(id: string, live = true, before = new Set(getChat(id)?.items.map((i) => i.id)), since?: number) {
  const turn: Untold = { live, before }
  untold.set(id, turn)
  for (const wait of [0, 250, 500, 1000, 2000, 4000]) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait))
    // (Brought in meanwhile, by the agent's first words, or the turn's over.)
    if (untold.get(id) !== turn || !begunElsewhere.has(id)) return
    if (await catchUp(id, live, before, live ? undefined : since)) return void (untold.get(id) === turn && untold.delete(id))
  }
}

// ── Helpers out of sight ────────────────────────────────────────────────────

const asking = new Map<string, Promise<void>>()

/**
 * Helpers this page didn't see go, out working as the chat reads (their report
 * isn't saved): Hermes is asked whether they still are. Asked whenever the chat
 * has been read again (caught up, or further back) or got back on (opened, or
 * after the connection dropped), and only once it's on: then it's known
 * whether a turn is under way, whose helpers go as this page watches. Those
 * Hermes no longer has at work haven't been heard from since.
 */
function askAfterHelpers(id: string) {
  let task = asking.get(id)
  if (!task) {
    task = askRoster(id).finally(() => {
      if (asking.get(id) === task) asking.delete(id)
    })
    asking.set(id, task)
  }
  return task
}

/** Where the turn under way begins (its helpers go as this page watches), or the end of the chat. */
const watchedFrom = (c: Chat) => (isBusy(c) ? c.items.findLastIndex(startsTurn) + 1 : c.items.length)
/**
 * Helpers with no word back from them as this page has the chat, that it didn't see go (or read back
 * unasked); and the turn under way's not yet out working.
 */
const helpersOut = (c: Chat) =>
  c.items.some(
    (i, n) =>
      i.kind === 'helper' &&
      (i.status === 'unasked' || (n < watchedFrom(c) ? ['running', 'unheard'].includes(i.status) : i.status === 'unheard')),
  )

async function askRoster(id: string) {
  const chat = getChat(id)
  if (!chat?.ready || !chat.runtimeId || joining.has(id) || !helpersOut(chat)) return
  const valid = stillHere(id)
  const on = joined.get(id)
  let roster: Roster
  try {
    roster = (await rpc<{ sessions?: Roster }>('subagent.roster', { profile: chat.profile }, undefined, hermesOfChat(id))).sessions ?? []
  } catch {
    return // Out of reach: it's asked again once back.
  }
  // Getting back on meanwhile: that asks again once it's on. (Got back on: what it asked may be this.)
  if (!valid() || joining.has(id)) return
  if (joined.get(id) !== on) return askRoster(id)
  patch(id, (c) => (helpersOut(c) ? { items: withUnheard(c.items, id, roster, watchedFrom(c)) } : undefined))
}

// ── Opening and creating chats ──────────────────────────────────────────────

type LiveInfo = Parameters<typeof unaskedOf>[0]

type ResumeResult = {
  session_id: string
  running?: boolean
  status?: string
  inflight?: { assistant?: string; streaming?: boolean }
  info?: { model?: string; provider?: string; reasoning_effort?: string; title?: string } & LiveInfo
  todo_state?: { todos?: unknown; revision?: number } | null
  /** An app the agent asked to connect, still waiting on the person (state/hosted-apps-chat.ts). */
  pending_connection?: ConnectionRequestPayload | null
  /** The cards still waiting on the person. (The dashboard leaves it out when there are none.) */
  open_requests?: OpenRequest[]
  /** What it's answering, and what waits for that (a gateway only: `queuedRows`). */
  pending?: InQueue[]
}

const opening = new Map<string, Promise<void>>()
/** Chats on screen. A reconnect re-attaches these (and anything busy); the rest wait until they're needed. */
const viewing = new Set<string>()
/** When each chat last started a turn here, so a resume answered from before it can't call it idle. */
const asked = new Map<string, number>()
/** Chats in a turn this page didn't start (sent elsewhere, or Hermes waking the agent). */
const begunElsewhere = new Set<string>()
type Untold = { live: boolean; before: Set<string>; tried?: boolean }
/**
 * Such a turn whose message hasn't come in yet, and how to bring it in. Hermes saves it
 * once the agent's ready to answer, which a busy box can take longer over than catchUpTurn
 * looks for; by the agent's first words it has, so they bring it in (onEvent).
 */
const untold = new Map<string, Untold>()
/**
 * Each chat's turn under way, as heard starting here: when (a message sent after that is answered next), what was on
 * screen, and the newest row saved by then. What it answers: `names`, by what each was sent under (`hearQueue`), or
 * `asks`, in their words, where Hermes says so as it starts.
 */
const turnBegan = new Map<string, { at: number; before: Set<string>; after: number; names?: string[]; asks?: string }>()

/** The turn under way answers someone else, or more than what this page sent: what it's about is read, as one begun elsewhere. */
function notOnlyYours(id: string) {
  if (begunElsewhere.has(id)) return
  begunElsewhere.add(id)
  void catchUpTurn(id).catch(() => {})
}

/** Load a stored chat and attach to it so its live events reach us. */
export function openChat(id: string, profile: string, speaker?: Speaker): Promise<void> {
  if (agentRemoved(profile) || deletedChats(profile)?.has(id)) return Promise.reject(new Error('Chat deleted'))
  ensure(id, profile)
  patch(id, () => ({ speaker }))
  viewing.add(id)
  const chat = getChat(id)!
  if (chat.ready && chat.runtimeId) {
    if (!isBusy(chat) && checkingWords(chat)) {
      const wake = unread.get(id)
      if (wake) wake()
      else void fillGap(id, gaps.get(id) ?? newestHere(id))
    }
    return Promise.resolve()
  }
  const existing = opening.get(id)
  if (existing) return existing
  const titled = chat.named ? undefined : readTitle(id, profile)
  if (!chat.ready && !chat.asOf) void findKept(id, profile)
  const valid = stillHere(id, hermesOf(profile))
  const task = (async () => {
    try {
      if (!chat.ready && !(await readHistory(id, profile, speaker))) return
      // The connection was down for its row, and isn't now: what it's called and where it is still matter.
      void titled?.then(() => (valid() && !getChat(id)?.place && !absent.has(id) ? readTitle(id, profile) : undefined))
      // Anything said since it was read (read before and let go since, say) is read once it's on.
      if (valid()) await open(id)
    } finally {
      if (valid()) opening.delete(id)
    }
  })()
  opening.set(id, task)
  return task
}

/**
 * Read a chat's history until it's read: a read that fails, or rows this page
 * can't make sense of, is tried again, soon and then less often, and at once
 * when the app or Hermes comes back or you ask. Only a chat Hermes doesn't
 * have yet opens empty; one that can't be read never does. False if the chat
 * was left first.
 */
async function readHistory(id: string, profile: string, speaker?: Speaker) {
  const valid = stillHere(id, hermesOf(profile))
  for (let tries = 0; ; tries++) {
    let rows: Row[]
    let older: boolean
    let items: ChatItem[]
    try {
      // Hermes doesn't have it: new, or gone. Opening it says which.
      let missing = false
      rows = await readRows(id, profile).catch((e): Row[] => {
        if (!(e instanceof HermesError && e.status === 404)) throw e
        missing = true
        return []
      })
      if (!valid()) return false
      // Read back to the start of what the phone drew, even if the line being read
      // was just inside the latest page. Losing the rows above it would move it.
      const savedRow = /^(?:turn-)?h(\d+)/
      const anchor = readingRow(id, 'first')?.match(savedRow) ?? readingRow(id)?.match(savedRow)
      const wanted = anchor && Number(anchor[1])
      older = rows.length >= PAGE
      while (wanted && valid() && viewing.has(id) && older && (rows[0]?.id ?? 0) > wanted) {
        const page = await readRows(id, profile, rows.length)
        older = page.length >= PAGE
        if (!page.length || (page[0]?.id ?? 0) >= (rows[0]?.id ?? 0)) break
        rows = adding(rows, page)
      }
      if (!valid()) return false
      if (missing) absent.add(id)
      else absent.delete(id)
      items = rowsToItems(rows, speaker)
    } catch {
      if (!valid()) return false
      // It can't be read right now: as it was last seen here, meanwhile.
      showKept(id)
      // A few seconds of trying, then it says so.
      if (tries === 2) patch(id, () => ({ stalled: true }))
      await nextTry(id, Math.min(30_000, 1000 * 2 ** tries))
      if (!valid() || !viewing.has(id)) return false
      continue
    }
    reach.set(id, { rows, offset: rows.length, sends: sendsIn(rows) })
    queuedRows.set(id, rows.flatMap((r) => (r.queued ? [{ text: r.queued }] : [])))
    newest.set(id, newestOf(rows))
    // Anything sent while it loaded comes after the history, once: a message
    // Hermes saved meanwhile is in the history already.
    const saved = new Set(items.map(rowOf))
    // What stood in for it meanwhile (state/kept.ts) gives way to it.
    const kept = lastSeen.get(id)?.items
    const stoodIn = new Set(kept?.map((i) => i.id))
    const tail = kept?.at(-1)
    const question = kept?.findLast((i) => i.kind === 'user')
    const sameTurn = question && question.text === items.findLast((i) => i.kind === 'user')?.text
    lastSeen.delete(id)
    patch(id, (c) => ({
      items: [...items, ...c.items.filter((i) => !stoodIn.has(i.id) && (rowOf(i) == null || !saved.has(rowOf(i))))],
      ready: true,
      asOf: undefined,
      // History can end at the question until the reply is complete. Keep the words on screen, separate
      // from the items Hermes is about to continue, so they're never appended to themselves.
      preview: sameTurn && tail?.kind === 'assistant' && tail.streaming && items.at(-1)?.kind !== 'assistant' ? kept : undefined,
      unkept: undefined,
      stalled: undefined,
      older,
      told: c.told || rows.some((r) => r.role === 'user' && toldIn(asItWent(r))),
      offered: c.offered || rows.some((r) => r.role === 'user' && offeredIn(asItWent(r))),
    }))
    return true
  }
}

/** Chats being opened that this device kept a copy of, to show if Hermes can't be read. */
const lastSeen = new Map<string, { items: ChatItem[]; title?: string; at: number }>()

/** Look up the opening chat alongside the lists, before the page paints. */
export async function findKept(id: string, profile: string, opening = false) {
  const valid = stillHere(id, hermesOf(profile))
  const kept = await keptChat(id, profile, readingRow(id))
  if (!valid() || agentRemoved(profile) || deletedChats(profile)?.has(id)) return
  const chat = getChat(id)
  if (chat?.ready || (!opening && !viewing.has(id))) return
  if (opening && kept) ensure(id, profile)
  if (!kept) return patch(id, () => ({ unkept: true }))
  lastSeen.set(id, kept)
  showKept(id)
}

/** The chat as it was last seen here, while it can't be read. Nothing to do once anything of it is on screen. */
function showKept(id: string) {
  const kept = lastSeen.get(id)
  if (!kept) return
  patch(id, (c) => (c.ready || c.items.length ? undefined : { items: kept.items, asOf: kept.at, title: c.title ?? kept.title }))
}

/** Chats Hermes had no history for when asked: new ones, and ones that are gone. */
const absent = new Set<string>()

/** Hermes saying a chat doesn't exist, as opposed to refusing to open one it has. */
const saysGone = (e: unknown) => {
  const { code, message, reason } = e as { code?: number; message?: string; reason?: string }
  if (code === 4001) return reason === 'not_found'
  return code === 4007 && /\bnot found\b/i.test(message ?? '')
}

/**
 * Attach a chat being opened, until it's attached. Hermes can turn an open
 * away for a moment (it's letting the chat go for another app, or settling a
 * reply that was cut off) or for longer; either way it's tried again like
 * history is, quietly at first, and then the chat says it can't be opened and
 * keeps trying. Only a chat Hermes has neither history nor a place for is
 * gone: that one throws.
 */
async function open(id: string) {
  const valid = stillHere(id)
  for (let tries = 0; ; tries++) {
    try {
      await attach(id, true)
      if (!valid()) return
      patch(id, (c) => (c.stalled ? { stalled: undefined } : undefined))
      return
    } catch (e) {
      if (!valid() || !getChat(id)) return
      if (absent.has(id) && saysGone(e)) {
        chatGone(id, getChat(id)!.profile)
        throw e
      }
      if (tries === 2) patch(id, () => ({ stalled: true }))
      await nextTry(id, Math.min(30_000, 1000 * 2 ** tries))
      if (!valid() || !viewing.has(id)) return
    }
  }
}

/**
 * A chat's name, from its own row: the lists hold only an agent's newest
 * chats, so an older one isn't in them. One said live since is newer.
 */
async function readTitle(id: string, profile: string) {
  const valid = stillHere(id, hermesOf(profile))
  const before = getChat(id)?.title
  const row = await readSession(id, profile)
  if (!valid()) return
  patch(id, (c) => ({
    named: true,
    ...(c.title === before && row?.title ? { title: row.title } : {}),
    ...(row && !c.place && { place: { project: row.project_id ?? undefined, cwd: row.cwd ?? undefined } }),
  }))
  // Carried on from another chat: Hermes keeps which on the copy. One that's gone leaves nothing to go back to.
  const parent = configOf(row)._branched_from
  if (typeof parent !== 'string' || !parent || parent === id || getChat(id)?.from) return
  const origin = await readSession(parent, profile)
  if (origin && valid()) patch(id, (c) => (c.from ? undefined : { from: { id: parent, title: origin.title ?? '', at: (row?.started_at ?? 0) * 1000 } }))
}

type SessionRow = { title?: string | null; model_config?: unknown; started_at?: number; project_id?: string | null; cwd?: string | null }

/** A chat's own row, or null when Hermes doesn't have it (or can't be asked). */
const readSession = (id: string, profile: string) =>
  api.get<SessionRow>(`/api/sessions/${encodeURIComponent(id)}?profile=${encodeURIComponent(profile)}`).catch(() => null)

/** What Hermes keeps beside a chat's model (it's stored as text), as an object. */
function configOf(row: { model_config?: unknown } | null | undefined): Record<string, unknown> {
  let config = row?.model_config
  if (typeof config === 'string') {
    try {
      config = JSON.parse(config)
    } catch {
      return {}
    }
  }
  return config && typeof config === 'object' && !Array.isArray(config) ? (config as Record<string, unknown>) : {}
}

/** Chats waiting to try their history again, and how to stop the wait. */
const unread = new Map<string, () => void>()

function nextTry(id: string, ms: number) {
  return new Promise<void>((resolve) => {
    const timer = window.setTimeout(go, ms)
    function go() {
      window.clearTimeout(timer)
      unread.delete(id)
      resolve()
    }
    unread.set(id, go)
  })
}

/** Read any history that couldn't be read, now. */
export function readUnread() {
  for (const go of [...unread.values()]) go()
}

/** The chat is off screen. Hermes lets it go once nothing holds it (see the reconnect below). */
export function leaveChat(id: string) {
  viewing.delete(id)
  if (!getChat(id)?.asOf) lastSeen.delete(id)
  // Its history stops being tried; coming back tries at once.
  unread.get(id)?.()
}

const resuming = new Map<string, Promise<void>>()
/** Chats getting on, which Hermes hasn't yet said whether a turn is under way in. */
const joining = new Set<string>()
/** How many times each chat has got on. */
const joined = new Map<string, number>()

/** `first`: the chat is being opened, so adopt any in-flight reply. */
function attach(id: string, first = false) {
  let task = resuming.get(id)
  if (!task) {
    joining.add(id)
    // (However it ends: turned away, it isn't getting on any more.)
    task = resume(id, first).finally(() => {
      if (resuming.get(id) !== task) return
      joining.delete(id)
      resuming.delete(id)
    })
    resuming.set(id, task)
  }
  return task
}

async function resume(id: string, first: boolean) {
  const chat = getChat(id)
  if (!chat) return
  const valid = stillHere(id)
  const since = Date.now()
  // Mid-turn when the connection dropped: if the turn is over now, this page never saw it end.
  const wasBusy = isBusy(chat)
  const turns = chat.turns ?? 0
  const started = turnBegan.get(id)
  const up = cardsUp(chat)
  // (What was heard as it tried before is old.)
  if (!attaching) early.clear()
  attaching++
  let res: ResumeResult
  try {
    res = await rpc<ResumeResult>('session.resume', {
      session_id: id,
      profile: chat.profile,
      // The agent is rebuilt on resume, and its sense of where it is comes from
      // this, not the stored chat. Unsaid, Hermes assumes its terminal ("no
      // attachments here") and the agent stops sending files.
      source: 'desktop',
      omit_messages: true,
      lazy: true,
    }, undefined, hermesOf(chat.profile), valid)
  } finally {
    attaching--
  }
  if (!valid() || !getChat(id)) return
  // Hermes replays what a page missed only on the live connection it was on, from the last thing
  // it heard there. On another one (Hermes let that one go while no page was on it), nothing is.
  const anew = res.session_id !== chat.runtimeId
  bindRuntime(id, res.session_id)
  restoreChatConnect(res.session_id, res.pending_connection, { was: chat.runtimeId, since })
  const key = runtimeKey(res.session_id, hermesOf(chat.profile))
  const heard = early.get(key)
  early.delete(key)
  if (!attaching) for (const kept of [parked, early]) kept.clear()
  // A replay can reach the page before the resume that requested it
  // returns. Its start or end is newer than the running flag we asked for.
  const overtaken = (getChat(id)?.turns ?? 0) !== turns || turnBegan.get(id) !== started
  const busy = overtaken ? isBusy(getChat(id)) : res.running || ['working', 'streaming', 'starting'].includes(res.status ?? '')
  // A message sent while we asked started a turn this answer doesn't know about.
  const fresher = (asked.get(id) ?? 0) >= since
  const stopped = !busy && !fresher && stoppingReply.has(id)
  const before = new Set(getChat(id)?.items.map((i) => i.id))
  patch(id, (c) => {
    const here = stillAsked(id, c.items, up, res.open_requests)
    // Steps from history with no result are still going only if the turn is.
    let items = busy ? here : fresher ? stepsDone(here) : callsOver(id, here)
    // A reply was mid-stream when we arrived: show what it has so far.
    // (On a reconnect, the replayed events carry it instead. So does what was heard meanwhile, from its start or at its end.)
    const seen = c.preview?.at(-1)
    const partial = first && !overtaken && !heard ? res.inflight?.assistant?.trimStart() || (seen?.kind === 'assistant' ? seen.text : undefined) : undefined
    if (busy && partial && flowTail(items).item?.kind !== 'assistant' && !saidSinceAsked(items, partial)) {
      items = [
        ...items,
        { kind: 'assistant', id: uid('a'), text: partial, streaming: true, at: Date.now(), speaker: c.speaker },
      ]
    }
    // Mid-reply: its checklist as it stands now.
    const todos = busy && !overtaken ? todosOf(res.todo_state?.todos) : null
    if (todos) items = withPlan(items, todos, Number(res.todo_state?.revision) || 0, uid('plan'))
    return {
      items: stopped ? settle(items) : busy ? items : takeIn(items, isWaiting),
      preview: busy || fresher ? undefined : c.preview,
      status: hasPending(items) ? 'waiting' : busy ? 'working' : fresher && isBusy(c) ? c.status : 'idle',
      model: res.info?.model ?? c.model,
      provider: res.info?.provider ?? c.provider,
      reasoning: res.info?.reasoning_effort ?? c.reasoning,
      unasked: unaskedOf(res.info) ?? c.unasked,
    }
  })
  joining.delete(id)
  const waiting = queuedRows.get(id)
  queuedRows.delete(id)
  if (res.pending) hearQueue(id, res.pending)
  else if (busy && waiting) showWaiting(id, waiting)
  // Nothing under way, nor sent meanwhile: whatever turn this page was in is over, its end heard or not.
  if (!busy && !fresher && !overtaken) turnOver(id)
  for (const it of heard ?? []) 'type' in it ? onEvent(it) : onServerRequest(it)
  // In a turn whose start this page didn't hear, nor its end.
  const midway = busy && !heard
  if (stopped) afterReply(id, false)
  // Still at it, as Stop didn't get there: it goes again.
  else if (midway && unheard.has(id)) void onChat(id, 'session.interrupt').then(() => unheard.delete(id)).catch(() => {})
  joined.set(id, (joined.get(id) ?? 0) + 1)
  bringBackNext(id)
  if (!midway && !fresher && checkingWords(getChat(id))) void fillGap(id, gaps.get(id) ?? newestHere(id))
  // What was said while this page wasn't on the chat, then (once, after it) whether helpers out are at work.
  const read = missed(id, { first, busy: midway, fresher, anew, wasBusy, turns, since, before })
    .catch(() => {})
    .finally(() => {
      if (!valid()) return
      // If the last words arrived between history and reconnect, replace the preview only after catching up.
      if (chat.preview) patch(id, (c) => c.preview === chat.preview ? { preview: undefined } : undefined)
      askAfterHelpers(id)
    })
  coming.set(id, read)
  if (first) void restorePick(id, res.info)
  void readGoal(id)
}

/** The newest row this page has of a chat: read, or said here and saved since. */
function newestHere(id: string) {
  const shown = (getChat(id)?.items ?? []).reduce((max, i) => Math.max(max, rowOf(i) ?? 0), 0)
  return Math.max(newest.get(id) ?? 0, shown, ...(hiddenRows.get(id) ?? []))
}

/**
 * What a chat getting back on missed, brought in. Opened, it was read just
 * before (or before Hermes turned it away a while): only something saved
 * since is missing, which its newest row says.
 */
async function missed(
  id: string,
  { first, busy, fresher, anew, wasBusy, turns, since, before }: { first: boolean; busy: boolean; fresher: boolean; anew: boolean; wasBusy: boolean; turns: number; since: number; before: Set<string> },
) {
  const valid = stillHere(id)
  const had = first ? newestHere(id) : undefined
  if (had != null) {
    const chat = getChat(id)
    const saved = chat && (await readRows(id, chat.profile, 0, { limit: 1, pictures: false }).then(newestOf, () => Infinity))
    if (!valid() || (!gaps.has(id) && (!saved || saved <= had))) return
  }
  // Back on with a reply under way that this page wasn't in: it began while the page was off, and
  // its start may never get here. Bring in what was asked, and on a new connection the steps so
  // far too (on the same one they're replayed). Its end brings in what started it if that isn't
  // saved yet.
  if (busy) {
    if (fresher || !(anew || !wasBusy)) return
    if (anew) turnBegan.delete(id)
    begunElsewhere.add(id)
    return catchUpTurn(id, !anew, before, had)
  }
  if (fresher) return
  // Finished while we were away: give any replay a moment, then catch up on
  // turns it couldn't bring back. The turn this page was in counts as ended
  // only once its end arrives, which bumps `turns`. (Opened again, nothing is replayed.)
  // A retry accepted on the server can already have its answer on disk.
  await new Promise((resolve) => window.setTimeout(resolve, first || getChat(id)?.claim ? 0 : 1500))
  const c = getChat(id)
  if (!valid() || !c || isBusy(c) || (asked.get(id) ?? 0) >= since) return
  let caught = await catchUp(id, false, undefined, had)
  if (!valid()) return
  // Try now can finish before the page rejoins. The old row was cut,
  // so a failed first read needs the new turn, not just rows after the old one.
  if (c.claim && getChat(id)?.claim === c.claim) {
    patch(id, () => ({ claim: undefined }))
    if (!caught && !isBusy(getChat(id)) && (asked.get(id) ?? 0) < since) caught = await catchUp(id, false)
    if (!valid()) return
  }
  if (!caught && wasBusy && (getChat(id)?.turns ?? 0) === turns) return takeSavedTurn(id, since)
  if (wasBusy && askAgainIfCut(id)) return
  // What waited for the reply is asked now that it's over (a nudge it turned away, say).
  afterReply(id, true)
}

/**
 * The turn this page was in when the connection dropped has ended, and
 * nothing replayed its end: a long turn outruns Hermes's replay window (512
 * events), or Hermes restarted. Settle what was still live, then show the
 * turn as Hermes saved it, everything after the message that started it.
 */
async function takeSavedTurn(id: string, since: number) {
  const valid = stillHere(id)
  const chat = getChat(id)
  if (!chat || (asked.get(id) ?? 0) >= since || chat.status === 'waiting') return
  patch(id, (c) => ({ items: settle(c.items), status: 'idle' }))
  const start = chat.items.findLast(startsTurn)
  const row = start && rowOf(start)
  const rows = start && row != null ? await readRows(id, chat.profile).catch(() => [] as Row[]) : []
  if (!valid()) return
  const at = rows.findIndex((r) => r.id === row)
  const saved = at < 0 ? [] : rowsToItems(rows.slice(at + 1), chat.speaker, errandsOf(rows))
  if (saved.length)
    patch(id, (c) => {
      const from = c.items.findIndex((i) => i.id === start?.id)
      if (from < 0 || (asked.get(id) ?? 0) >= since) return
      // Side questions and commands live only on this page.
      const items = [...c.items.slice(0, from + 1), ...saved, ...c.items.slice(from + 1).filter(isSide)]
      // Helpers this page watched keep what it saw of them.
      return { items: withSeenHelpers(items, c.items) }
    })
  if (askAgainIfCut(id)) return
  // Ended with its answer, as far as Hermes saved it: what waited for it is asked now.
  afterReply(id, saved.at(-1)?.kind === 'assistant')
}

// ── Per-chat model choices ──────────────────────────────────────────────────
// A Hermes whose dashboard runs the chats opens one again on the agent's own model and
// thinking, whatever the chat was on, so this browser remembers both and puts them back.
// Where the gateway keeps the chats, it keeps both with the chat itself.

type Pick = { model?: string; provider?: string; reasoning?: string }
// Kept with the Hermes the chat is on.
const pickKey = (id: string) => scoped('murmur:chat-pick:', hermesOfChat(id)) + id

function readPick(id: string): Pick | null {
  try {
    return JSON.parse(localStorage.getItem(pickKey(id)) ?? 'null') as Pick | null
  } catch {
    return null
  }
}

function savePick(id: string, next: Pick | null) {
  try {
    const merged = next && { ...readPick(id), ...next }
    if (merged && Object.values(merged).some(Boolean)) localStorage.setItem(pickKey(id), JSON.stringify(merged))
    else localStorage.removeItem(pickKey(id))
  } catch {
    /* private mode: the choice lasts as long as the chat stays live */
  }
}

async function restorePick(id: string, info: ResumeResult['info']) {
  const saved = readPick(id)
  if (!saved) return
  const valid = stillHere(id)
  try {
    // Where the gateway keeps them, it says the chat's own on opening: one picked on another device stays.
    if (await wireOf(hermesOfChat(id)) || !valid()) return
    if (saved.reasoning) patch(id, () => ({ reasoning: saved.reasoning }))
    if (saved.model && saved.provider && saved.model !== info?.model) {
      // (Switching models re-applies the thinking level too.)
      await setChatModel(id, saved.model, saved.provider)
    } else if (saved.reasoning && saved.reasoning !== info?.reasoning_effort) {
      await setChatReasoning(id, saved.reasoning)
    }
  } catch {
    /* it shows what Hermes is really using */
  }
}

type ControlSnapshot = { goal?: { title?: string; status?: string } | null }

function goalOf(control?: ControlSnapshot): Goal | undefined {
  const goal = control?.goal
  return goal?.title && goal.status !== 'cleared' && goal.status !== 'done' ? { title: goal.title, status: goal.status ?? 'active' } : undefined
}

/** Any goal (/goal) the chat is working toward. */
async function readGoal(id: string) {
  const chat = getChat(id)
  if (!chat?.runtimeId) return
  const valid = stillHere(id)
  try {
    const res = await rpc<{ control?: ControlSnapshot }>('session.control.read', {
      session_id: chat.runtimeId,
      profile: chat.profile,
    }, undefined, hermesOf(chat.profile), valid)
    if (valid()) patch(id, () => ({ goal: goalOf(res.control) }))
  } catch {
    /* no stored chat yet: no goal to show */
  }
}

type CreateResult = { session_id: string; stored_session_id: string; info?: { model?: string; provider?: string } & LiveInfo }

/** Start a fresh chat with an agent. Hermes only saves it once the first message is sent. */
export async function createChat(
  profile: string,
  opts: { speaker?: Speaker; model?: string; provider?: string; reasoning?: string; title?: string; project?: { id: string; folder: string } } = {},
) {
  const hermes = hermesOf(profile)
  const valid = stillOn(hermes)
  const res = await rpc<CreateResult>('session.create', {
    profile,
    // Murmur is a graphical chat, so it runs as Hermes's desktop surface: the
    // agent learns it can deliver files (MEDIA:) and inline widgets
    // (::preview). Its pane-driving tools (terminal, preview, tours) ask for
    // things Murmur doesn't have; those requests are answered "not supported"
    // and the agent moves on.
    source: 'desktop',
    ...(opts.model && opts.provider ? { model: opts.model, provider: opts.provider } : {}),
    ...(opts.reasoning ? { reasoning_effort: opts.reasoning } : {}),
    ...(opts.title ? { title: opts.title } : {}),
    ...(opts.project && { project_id: opts.project.id, cwd: opts.project.folder }),
  }, undefined, hermes, valid)
  if (!valid()) throw new Error('The server changed.')
  const id = res.stored_session_id
  if (getChat(id)) forget(id)
  copies.set(id, Symbol())
  noteHome(id, hermesOf(profile))
  useChats.setState((s) => ({
    chats: {
      ...s.chats,
      [id]: {
        id,
        profile,
        items: [],
        status: 'idle',
        ready: true,
        // Brand new: any name it gets arrives live.
        named: true,
        ...(opts.title ? { title: opts.title } : {}),
        place: { project: opts.project?.id, cwd: opts.project?.folder },
        speaker: opts.speaker,
        model: res.info?.model,
        provider: res.info?.provider,
        reasoning: opts.reasoning,
        unasked: unaskedOf(res.info),
      },
    },
  }))
  bindRuntime(id, res.session_id)
  if (opts.model || opts.reasoning) savePick(id, { model: opts.model, provider: opts.provider, reasoning: opts.reasoning })
  return id
}

/** Make sure the chat is live in Hermes, re-attaching if it was reaped. */
async function live(id: string) {
  const chat = getChat(id)
  if (!chat) throw new Error('Unknown chat')
  const valid = stillHere(id)
  if (!chat.runtimeId) await attach(id)
  if (!valid()) throw new Error('The chat changed.')
  return getChat(id)!.runtimeId!
}

/** Run an RPC on a chat, re-attaching once if Hermes forgot the runtime id. */
async function onChat<T>(id: string, method: string, params: Record<string, unknown> = {}) {
  const hermes = hermesOfChat(id)
  const valid = stillHere(id, hermes)
  let runtime: string
  const call = async () => {
    runtime = await live(id)
    if (!valid()) throw new Error('The chat changed.')
    return rpc<T>(method, { session_id: runtime, ...params }, undefined, hermes, valid)
  }
  try {
    return await call()
  } catch (e) {
    if (valid() && (e as { code?: number }).code === 4001) {
      // (Unless it's back on under another already.)
      patch(id, (c) => (c.runtimeId === runtime ? { runtimeId: undefined } : undefined))
      return call()
    }
    throw e
  }
}

// ── Sending ─────────────────────────────────────────────────────────────────

/** The full prompt each message went out with (refs included), for Try again. */
const prompts = new Map<string, string>()

/** A message Hermes doesn't have yet: its words and files, so Try again can finish sending it. */
const unsent = new Map<string, { text: string; files: File[] }>()

/** Pictures you sent, shown from memory until their chat goes away. */
const pictures = new Map<string, string[]>()

/** What a message shows for its files: thumbnails for pictures, chips for the rest. */
export function attachmentsOf(files: File[]): UserAttachment[] {
  return files.map((f) =>
    isPhoto(f)
      ? { kind: 'image', name: f.name || 'Image', url: URL.createObjectURL(f) }
      : { kind: 'file', name: f.name || 'File', size: f.size },
  )
}

type SendOptions = {
  /** Send now already took this message from the waiting list. */
  claimed?: boolean
  /** Change course on the reply in progress. Never fall through to a fresh submission. */
  redirect?: boolean
  /** A caller that already showed the message keeps its id (and its thumbnails, from attachmentsOf(files)). */
  itemId?: string
  attachments?: UserAttachment[]
  /** What the bubble says, when it differs from what's sent (a command's message). */
  shown?: string
  /**
   * Said out loud on a call: Hermes answers it as a voice turn (fast, brief,
   * speakable), with the recent spoken exchange for context and whether you
   * cut the last answer off.
   */
  voice?: { interrupted?: boolean; context?: string }
}

/**
 * Send a message, with any files. Photos go to the model natively; other
 * files go to the agent's attachments on Hermes and are referenced as
 * `@file:`, which Hermes reads into the prompt when they're small enough.
 */
export async function send(id: string, text: string, files: File[] = [], opts: SendOptions = {}) {
  const chat = getChat(id)
  if (!chat) return
  const valid = stillHere(id)
  if (!valid()) return
  const { itemId = uid('u'), shown = text } = opts
  const busy = isBusy(chat)
  const stopping = stoppingReply.get(id)
  // Only thinking, the agent has no step coming for a nudge to ride in on: your words change its course now.
  const rethink = !opts.redirect && busy && !stopping && !files.length && !opts.voice && !opts.claimed && !waitingOn(chat) &&
    onlyThinking(chat) && useConnection.getState(hermesOf(chat.profile)).state === 'open'
  const reply = opts.redirect || rethink ? ends.get(id) ?? 0 : undefined
  const attachments = opts.attachments ?? attachmentsOf(files)
  const urls = attachments.flatMap((a) => (a.kind === 'image' && a.url ? [a.url] : []))
  if (urls.length) pictures.set(id, [...(pictures.get(id) ?? []), ...urls])
  const item: ChatItem = {
    kind: 'user',
    id: itemId,
    text: shown,
    attachments: attachments.length ? attachments : undefined,
    at: Date.now(),
    pending: true,
    // For the reply under way (deliver steers it with this): it waits at the end, the reply carrying on above it.
    ...((stopping || (busy && !files.length && !waitingOn(chat))) && { steered: true, steering: true }),
  }
  if (!stopping) asked.set(id, Date.now())
  const after = Math.max(-1, ...chat.items.map((i) => rowOf(i) ?? -1))
  // Waiting for the connection, it isn't thinking yet: that starts once Hermes is there to take it.
  const now = busy || useConnection.getState(hermesOf(chat.profile)).state !== 'open' ? undefined : 'thinking'
  patch(id, (c) => ({ items: [...(busy ? c.items : takeIn(c.items, isWaiting)), item], status: now ?? c.status }))
  unsent.set(itemId, { text, files })
  const saving = !opts.claimed && hold(chat, { id: itemId, text: shown, ...(files.length ? { files: files.map((f) => f.name) } : {}), after })
  // Stop can be acknowledged while Hermes still accepts (then discards)
  // corrections. Keep these words here until that reply actually ends.
  if (stopping) await new Promise<void>((resolve) => stopping.add(resolve))
  if (saving) await saving
  if (!valid() || !unsent.has(itemId)) return
  // (A copy's first message: Hermes names the chat from it.)
  await releaseStandIn(id)
  if (!valid()) return
  await deliver(id, itemId, { steer: busy && !stopping, change: reply, soft: rethink, queued: !!stopping, voice: opts.voice, now: opts.claimed })
}

/** Working with nothing under way to lose: no step running, no words being written. */
const onlyThinking = (c: Chat) =>
  !c.items.some((i) => ('status' in i && i.status === 'running') || (i.kind === 'assistant' && i.streaming))

/**
 * Ask next (/queue): a message for after the reply under way, instead of one
 * that steers it. It waits at the end of the chat, kept in the outbox so a
 * page closed meanwhile gives its words back (heldBack), and goes once the
 * reply has ended (afterReply). Murmur holds it, not Hermes, to give its words
 * back on a Stop. (Where Hermes's dashboard keeps the chats, a Stop leaves one
 * Hermes was holding saved in the chat, never answered.)
 */
export async function sendNext(id: string, text: string) {
  const chat = getChat(id)
  if (!chat || !stillHere(id)()) return
  if (!isBusy(chat)) return send(id, text)
  const item: ChatItem = { kind: 'next', id: requestId(), text, at: Date.now() }
  const saving = hold(chat, { id: item.id, text, after: newestHere(id), next: true })
  patch(id, (c) => ({ items: [...c.items, item] }))
  await saving
}

/** Spoken messages waiting for the reply's end: asked then as spoken still. */
const spokenNext = new Map<string, NonNullable<SendOptions['voice']>>()

/** Claim only a message still waiting here. By the time the menu is picked
 * the reply can already have ended and the message be on its way. */
export function changeNext(id: string, itemId: string, action: 'now' | 'edit' | 'back') {
  const chat = getChat(id)
  if (!chat) return
  const valid = stillHere(id)
  return claimNext(chat, itemId, (take) => {
    const item = getChat(id)?.items.find((i) => i.id === itemId)
    if (!valid() || item?.kind !== 'next') return
    // (Under a name of its own, as one asked at the reply's end is: should it go as a message after all, with
    // Stop settling, say, a receipt that never comes has Try again read the chat rather than ask twice.)
    const mine = take(action === 'now' ? { id: itemId, text: item.text, after: newestHere(id), checking: true, submission: requestId() } : undefined)
    if (mine === undefined) return
    const voice = spokenNext.get(itemId)
    spokenNext.delete(itemId)
    const original = unsent.get(itemId)
    patch(id, (c) => ({ items: c.items.filter((i) => i !== item) }))
    if (mine && action === 'now') {
      void send(id, original?.text ?? item.text, [], { itemId, shown: item.text, voice, claimed: true })
      return
    }
    unsent.delete(itemId)
    prompts.delete(itemId)
    if (mine && action === 'edit') return item.text
  })
}

/** Nothing is cleared from the box unless the reply can still be changed. */
export function changeCourse(id: string, text: string) {
  const chat = getChat(id)
  if (!isBusy(chat) || stoppingReply.has(id) || waitingOn(chat) || !stillHere(id)()) return false
  void send(id, text, [], { redirect: true })
  return true
}

/** A message that came too late to steer the reply: it waits for the reply's end, to be asked then. */
function forAfterReply(id: string, itemId: string, voice?: SendOptions['voice']) {
  const chat = getChat(id)
  if (!chat) return
  if (voice) spokenNext.set(itemId, voice)
  patch(id, (c) => ({
    items: c.items.map((i): ChatItem => (i.id === itemId && i.kind === 'user' ? { kind: 'next', id: i.id, text: i.text, at: i.at } : i)),
  }))
  const kept = held(chat).find((m) => m.id === itemId)
  if (kept) hold(chat, { ...kept, checking: undefined, next: true })
}

/**
 * Messages for after a reply, kept from a page that closed before the reply
 * ended: while it's still under way they wait for it again; otherwise their
 * words go back in the box (takeBack). Once Hermes says whether it's busy.
 */
function bringBackNext(id: string) {
  const chat = getChat(id)
  if (!chat) return
  const here = new Set([...chat.items, ...(chat.returned ?? [])].map((i) => i.id))
  const absent = held(chat).filter((m) => !here.has(m.id))
  const checks = absent.filter((m) => m.checking)
  if (checks.length) {
    const yours = checks.map((m): Sent => ({
      kind: 'user', id: m.id, text: m.text, at: Date.now(), pending: true,
      checkingAfter: m.after ?? 0, steered: true, steering: true,
    }))
    const { saved, joined } = matchSent(yours, chat.items, checks)
    release(chat, [...joined, ...Array.from(saved.values(), (i) => i.id)])
    const restored = yours.filter((i) => i.checkingAfter != null)
    if (restored.length) patch(id, (c) => ({ items: [...c.items, ...restored] }))
  }
  const kept = absent.filter((m) => m.next)
  if (!kept.length) return
  if (!isBusy(chat)) return patch(id, (c) => ({ returned: backInBox(c, kept) }))
  const at = Date.now()
  patch(id, (c) => ({ items: [...c.items, ...kept.map((m): ChatItem => ({ kind: 'next', id: m.id, text: m.text, at }))] }))
}

/**
 * The reply your messages for after it waited on is over. Finished, the
 * first is asked now, as a message of its own (any others wait on its reply).
 * Stopped or failed, they all go back in the box (takeBack).
 */
function afterReply(id: string, finished: boolean) {
  const chat = getChat(id)
  const next = chat?.items.filter((i) => i.kind === 'next') ?? []
  // (Another reply already under way: they wait on that one.)
  if (!chat || !next.length || isBusy(chat)) return
  if (!finished) {
    next.forEach((i) => spokenNext.delete(i.id))
    return patch(id, (c) => ({
      items: c.items.filter((i) => i.kind !== 'next'),
      returned: backInBox(c, next),
    }))
  }
  const valid = stillHere(id)
  const first = next[0]
  void claimNext(chat, first.id, (take) => {
    const current = getChat(id)
    if (!valid() || !current || isBusy(current) || !current.items.includes(first)) return
    const submission = requestId()
    const taken = take({ id: first.id, text: first.text, after: newestHere(id), checking: true, submission })
    if (taken === undefined) return
    if (!taken) {
      spokenNext.delete(first.id)
      unsent.delete(first.id)
      prompts.delete(first.id)
      return patch(id, (c) => ({ items: c.items.filter((i) => i !== first) }))
    }
    askNext(current, first)
  })
}

function askNext(chat: Chat, first: Extract<ChatItem, { kind: 'next' }>) {
  const id = chat.id
  const rest = chat.items.filter((i) => i.kind === 'next' && i !== first)
  const mine: ChatItem = { kind: 'user', id: first.id, text: first.text, at: Date.now(), pending: true }
  asked.set(id, mine.at)
  // (As in send: with the connection down, it isn't thinking yet.)
  const thinking = useConnection.getState(hermesOf(chat.profile)).state === 'open'
  patch(id, (c) => ({ items: [...c.items.filter((i) => i.kind !== 'next'), mine, ...rest], ...(thinking && { status: 'thinking' }) }))
  // (One that came too late to steer still has what it was to say: a command's message, say.)
  unsent.set(first.id, unsent.get(first.id) ?? { text: first.text, files: [] })
  // (Queued: should Hermes still be wrapping the last reply up, it's asked straight after.)
  const voice = spokenNext.get(first.id)
  spokenNext.delete(first.id)
  void deliver(id, first.id, { queued: true, voice })
}

/** Messages whose words go back in the box, after any there already (see `returned`). */
const backInBox = (chat: Chat, messages: { id: string; text: string }[]) =>
  [...(chat.returned ?? []), ...messages.map(({ id, text }) => ({ id, text }))]

/** The words of what a reply took with it (see `returned`), once: for the message box. */
export function takeBack(id: string) {
  const chat = getChat(id)
  const back = chat?.returned
  if (!back?.length) return []
  patch(id, () => ({ returned: undefined }))
  // In the box now (till then, a page closed gives them back from the outbox).
  release(chat, back.map((m) => m.id))
  return back.map((m) => m.text)
}

/**
 * Messages that were still waiting on Hermes when this chat's page last
 * closed, and never reached it: out of the outbox, for their words to go back
 * in the box. One Hermes saved after all (its answer was lost) stays out.
 */
export function heldBack(id: string): Held[] {
  const chat = getChat(id)
  if (!chat) return []
  const items = chat.items
  // (What a reply took with it comes back by takeBack; what was for after it, by bringBackNext.)
  const here = new Set([...items, ...(chat?.returned ?? [])].map((i) => i.id))
  const gone = held(chat).filter((m) => !here.has(m.id) && !m.next && !m.checking && !m.recovery && !isCarried(m.id))
  release(chat, gone.map((m) => m.id))
  const saved = (m: Held) => items.some((i) => i.kind === 'user' && (i.rowId ?? -1) > (m.after ?? -1) && i.text === m.text)
  return gone.filter((m) => !saved(m))
}

type Waiting = { chat: string; profile: string; id: string; text: string; shown: string; files: File[]; after?: number }

// Signing in again takes the page away (carry.ts): what was waiting for the connection goes once it's back.
carries<Waiting>('messages', {
  take: () =>
    Object.values(useChats.getState().chats).flatMap((chat) =>
      chat.items.flatMap((i) => {
        const going = i.kind === 'user' && i.pending ? unsent.get(i.id) : undefined
        if (!going || i.kind !== 'user') return []
        const after = held(chat).find((m) => m.id === i.id)?.after
        return [{ chat: chat.id, profile: chat.profile, id: i.id, ...going, shown: i.text, after }]
      }),
    ),
  bring: (messages) => {
    for (const chat of new Set(messages.map((m) => m.chat))) void sendCarried(chat, messages.filter((m) => m.chat === chat))
  },
})

async function sendCarried(id: string, messages: Waiting[]) {
  const { profile } = messages[0]
  try {
    await openChat(id, profile)
  } catch {
    return messages.forEach((m) => notCarried(m.id))
  }
  for (const m of messages) {
    const chat = getChat(id)
    if (!chat) return
    // Hermes had it after all, and only its answer was lost.
    if (chat.items.some((i) => i.kind === 'user' && (i.rowId ?? -1) > (m.after ?? -1) && i.text === m.shown)) await release(chat, [m.id])
    else await send(id, m.text, m.files, { itemId: m.id, shown: m.shown })
  }
  // (Written in one chat, signed in from another.)
  if (!location.pathname.endsWith(`/${id}`)) leaveChat(id)
}

/**
 * A message's files, up to Hermes: a picture waits with the chat for the message to go, any other file is named in it
 * (what comes back). Run again, only what isn't there goes up. A picture that is gets queued once more by where it is:
 * still queued if Hermes kept the chat, gone if it didn't, so it's there once either way.
 */
async function bring(id: string, itemId: string, files: File[], agent: string, valid: () => boolean) {
  const hermes = hermesOf(agent)
  const refs: string[] = []
  let dir: string | undefined
  for (const [i, file] of files.entries()) {
    const up = attachmentOf(id, itemId, i)?.path
    if (isPhoto(file)) {
      if (up) {
        await onChat(id, 'image.detach', { path: up })
        if (!valid()) return
        await onChat(id, 'image.attach', { path: up })
        if (!valid()) return
        continue
      }
      const photo = await fitPhoto(file)
      const data = await dataUrl(photo)
      if (!valid()) return
      const res = await onChat<{ path?: string }>(id, 'image.attach_bytes', {
        content_base64: data.split(',')[1] ?? '',
        filename: photo.name || 'image.png',
      })
      if (!valid()) return
      if (res.path) {
        patchAttachment(id, itemId, i, { path: res.path })
        if (file.name) rememberUpload(res.path, file.name)
      }
    } else {
      if (up) {
        refs.push(fileRef(up))
        continue
      }
      // Onto Hermes's disk, then attached from there. (PDFs too: pdf.attach
      // needs poppler, which Hermes may not have.)
      dir ??= await attachmentsDir(agent)
      if (!valid()) return
      const path = await upload(file, dir, (progress) => patchAttachment(id, itemId, i, { progress }), hermes).finally(() =>
        patchAttachment(id, itemId, i, { progress: undefined }),
      )
      if (!valid()) return
      const res = await onChat<{ path?: string; ref_path?: string; uploaded?: boolean }>(id, 'file.attach', { path })
      if (!valid()) return
      // Outside the chat's folder, Hermes copies it to where it already is, under a second name: ours will do.
      if (res.uploaded && res.path) void api.delete('/api/files', { path: res.path }, on(hermes)).catch(() => {})
      const ref = res.uploaded ? path : res.ref_path
      if (ref) {
        refs.push(fileRef(ref))
        patchAttachment(id, itemId, i, { path: ref })
      }
    }
  }
  return refs
}

/**
 * Get a message to Hermes: its files up, then its words. Run again by Try
 * again, it sends only what didn't get there.
 */
async function deliver(
  id: string,
  itemId: string,
  { steer = false, change, soft, voice, queued = false, now }: {
    steer?: boolean
    change?: number
    /** A change of course Murmur chose for you: one Hermes won't take steers the reply instead. */
    soft?: boolean
    voice?: SendOptions['voice']
    queued?: boolean
    now?: boolean
  } = {},
) {
  const chat = getChat(id)
  const message = unsent.get(itemId)
  if (!chat || !message) return
  const hermes = hermesOf(chat.profile)
  const valid = stillHere(id, hermes)
  const { text, files } = message
  const stopsThen = stops.get(id)
  try {
    // Held while the connection's down, or about to go with a restart; it's thinking from when it goes.
    await whenRestarted(hermes)
    if (!valid()) return
    // (A nudge for the reply under way starts nothing of its own: it's asked when it goes as a message.)
    const asking = () => {
      asked.set(id, Date.now())
      patch(id, (c) => (isBusy(c) ? undefined : { status: 'thinking' }))
    }
    const refs = await untilThere(hermes, () => {
      // (Each time it goes: back on after a cut, the chat finds nothing under way at Hermes.)
      if (!steer) asking()
      return bring(id, itemId, files, chat.profile, valid)
    })
    if (!refs || !valid()) return
    // What the chat's routines reported since your last message goes along, and once, how they report here.
    const found = reports.get(id)?.(lastAsked(getChat(id)?.items ?? [], itemId)) ?? []
    const routines = found.length > 0 || chat.items.some((i) => i.kind === 'tool' && !!i.routineId)
    const note = !getChat(id)?.told && (routines || soundsScheduled(text))
    const more = steer ? undefined : await company.along(getChat(id)!, itemId, { voice: !!voice }).catch(() => undefined)
    if (!valid()) return
    // Stopped before it went: Hermes had nothing to stop, and isn't to get it now. Its words are back in the box.
    // (Not with files along: those can't be put back.)
    if (!steer && !files.length && stops.get(id) !== stopsThen) {
      unsent.delete(itemId)
      release(chat, [itemId])
      patch(id, (c) => ({
        status: 'idle',
        items: c.items.filter((i) => i.id !== itemId),
        returned: backInBox(c, [{ id: itemId, text }]),
      }))
      return finishStop(id)
    }
    const extra = along({ found, note, card: cardBeside(getChat(id)!.items, itemId), more: more?.texts })
    const prompt = [promptOf(refs, text), extra].filter(Boolean).join('\n\n')
    prompts.set(itemId, prompt)
    // Written while the agent waits on a question, it's the reply: Hermes would hold it behind the
    // question until the wait ran out, so the wait ends and it goes in as a message of its own.
    let redirect = change != null
    const question = steer && (!redirect || soft) ? waitingOn(getChat(id)) : undefined
    if (question) await replyInstead(id, question)
    if (!valid()) return
    // While it's working, a new message steers the current reply instead of
    // waiting its turn — the way you'd interrupt a person mid-thought. (Before
    // the agent is up, a Hermes that keeps its chats in its dashboard can't
    // steer it yet: then it's for after the reply, as one that comes as the
    // reply ends is.)
    let steering: 'queued' | 'redirected' | 'rejected' | 'refused' | 'unknown' | undefined
    let name: string | undefined
    if (!question && steer && !files.length) {
      const after = newestHere(id)
      const kept = held(chat).find((m) => m.id === itemId)
      const keep = async () => {
        if (!kept) return
        const before = chat.items.slice(0, chat.items.findIndex((i) => i.id === itemId))
        const start = before.findLastIndex((i) => i.kind === 'user' && (!i.steered || i.rowId != null))
        const question = before[start]
        const original = question?.kind === 'user' && question.rowId == null ? question.text : undefined
        const others = before.slice(start + 1).flatMap((i) => i.kind === 'user' && i.steered ? [{ id: i.id, text: i.text }] : [])
        const group = !redirect && others.length ? [...others, { id: itemId, text: kept.text }] : undefined
        await hold(chat, { ...kept, after, checking: true, original, group })
      }
      const correct = async (): Promise<NonNullable<typeof steering>> => {
        await keep()
        if (!valid()) return 'unknown'
        try {
          type Verdict = { status?: string; refused?: boolean; voice_stopped?: boolean; execution_generation?: number; submission_id?: string }
          const current = () => valid() && (ends.get(id) ?? 0) === change && isBusy(getChat(id)) && !stoppingReply.has(id)
          const res = redirect
            ? await rpc<Verdict>('session.redirect', { session_id: await live(id), text: prompt }, undefined, hermes, current)
            : await onChat<Verdict>(id, 'session.steer', { text: prompt })
          name = res?.submission_id
          // (Turned down with no word on whether it landed, as Hermes does between the agent's
          // model calls: a change you asked for by name waits to be sure; Murmur's own nudges instead.)
          const verdict = res?.voice_stopped || res?.status === 'queued' ? 'queued'
            : redirect && res?.status === 'redirected' ? 'redirected'
            : res?.status === 'rejected' || (soft && redirect && res?.refused) ? 'rejected' : 'unknown'
          if (verdict === 'queued') talkPastConnect(getChat(id)?.runtimeId)
          // A dashboard that keeps the chats streams straight through the change,
          // with no second first step. Keep the earlier words until its rows arrive.
          if (verdict === 'redirected' && res.execution_generation == null && current()) {
            splitTurns.add(id)
            patch(id, (c) => ({ items: settle(c.items) }))
            void readChange(id)
          }
          return verdict
        } catch (e) {
          const code = (e as { code?: number } | null)?.code
          return code === 4010 ? 'rejected' : code === 4009 ? 'refused' : 'unknown'
        }
      }
      steering = await correct()
      if (!valid()) return
      // Not one you asked for by name, a change Hermes won't take is the nudge it would have been.
      if (soft && redirect && (steering === 'rejected' || steering === 'refused')) {
        redirect = false
        steering = await correct()
        if (!valid()) return
      }
      if (redirect && (steering === 'rejected' || steering === 'refused')) {
        unsent.delete(itemId)
        prompts.delete(itemId)
        return patch(id, (c) => ({
          items: c.items.filter((i) => i.id !== itemId),
          returned: backInBox(c, [{ id: itemId, text }]),
        }))
      }
      if (steering === 'unknown' || (now && steering === 'queued')) {
        // Even a queued Send now can go missing on a chat begun in a
        // terminal. Keep its words until the saved reply accounts for them.
        // A lost receipt needs replay too. Neither is a reason to resend.
        unsent.delete(itemId)
        const mine = getChat(id)?.items.find((i) => i.id === itemId)
        if (mine?.kind !== 'user') return
        if (mine.rowId != null) return release(chat, [itemId])
        patch(id, (c) => ({ items: c.items.map((i) => (i === mine ? { ...mine, checkingAfter: after, pending: steering === 'unknown' } : i)) }))
        if (steering === 'unknown') return reattach(id)
        if (!isBusy(getChat(id))) void fillGap(id, newestHere(id), true)
        return
      }
      if (kept && (steering === 'rejected' || steering === 'refused')) await hold(chat, kept)
      if (!valid()) return
    }
    const steered = steering === 'queued' || steering === 'redirected'
    // Too late: the reply's over at Hermes, its end still on its way here. It's for after the reply,
    // asked once that ends here, as a message sent with Ask next is (afterReply).
    if (steering === 'rejected' && isBusy(getChat(id))) return forAfterReply(id, itemId, voice)
    if (note) patch(id, () => ({ told: true }))
    if (more) patch(id, (c) => ({
      ...(more.offered && { offered: true }),
      items: c.items.map((i) => (i.id === itemId && i.kind === 'user' ? { ...i, knows: more.knows } : i)),
    }))
    // Steering, it's part of the reply under way (Hermes saves it there, or answers it next by itself).
    // Otherwise it's a message like any other, after what's there.
    patch(id, (c) => {
      const at = c.items.findIndex((i) => i.id === itemId)
      const mine = c.items[at]
      if (mine?.kind !== 'user' || !!mine.steered === steered) return
      if (steered) return { items: replaceAt(c.items, at, { ...mine, steered, steering: true }) }
      const { steered: _, steering: __, ...message } = mine
      return { items: [...c.items.filter((i) => i !== mine), message] }
    })
    if (!steered) {
      const spoken = voice
        ? {
            voice_turn: true,
            surface: 'voice-live',
            // What you said, for Hermes's titler, which would otherwise see mostly its note for the model.
            title_preview: text,
            ...(voice.context ? { voice_context: voice.context } : {}),
            ...(voice.interrupted ? { interrupted: true } : {}),
          }
        : {}
      if (steer) asking()
      const submission = held(chat).find((m) => m.id === itemId)?.submission
      let went = turnsAt(id)
      // For a turn of its own: another device's message getting in first isn't cut off by it (docs/hermes/chat-protocol.md, §4.1).
      const turn = queued || !steer || !!steering
      const submit = () => {
        if (!valid()) throw new Error('The chat changed.')
        went = turnsAt(id)
        return onChat<SubmitResult>(id, 'prompt.submit', {
          ...toSend(prompt), profile: chat.profile, ...spoken, ...(turn && { queued: true }), ...(submission && { submission_id: submission }),
        })
      }
      const res = question ? await whileSettling(submit) : await submit()
      if (!valid()) return
      // Taken only now (sent again, say, once Hermes was back): an answer asked for meanwhile can't know of it.
      asked.set(id, Date.now())
      taking(id, itemId, res, went)
      company.taken(getChat(id)!)
      talkPastConnect(getChat(id)?.runtimeId)
    }
    unsent.delete(itemId)
    release(chat, [itemId])
    taken(id, itemId, steered ? name : undefined)
  } catch (e) {
    if (!valid()) return
    taken(id, itemId)
    const sending = held(chat).find((m) => m.id === itemId && m.submission)
    if (sending) {
      unsent.delete(itemId)
      patch(id, (c) => ({ items: c.items.map((i) => i.id === itemId && i.kind === 'user' ? { ...i, checkingAfter: sending.after } : i) }))
    }
    patch(id, (c) => ({
      status: 'error',
      items: [...c.items, { kind: 'error', id: uid('e'), message: attachError(e), retryable: true }],
    }))
  }
}

/**
 * An exchange the live voice answered by itself, into the chat as ordinary messages. It only ever
 * reached OpenAI, so Hermes files it through the image's plugin: through the dashboard, or where
 * the gateway keeps the chats, on the chat's own socket. Throws while a turn is running (409):
 * Hermes's history can't change under one.
 */
export async function keepSpoken(id: string, you: string, voice: string, itemId: string) {
  const chat = getChat(id)
  if (!chat) return
  const { rows } = (await wireOf(hermesOfChat(id)))
    ? await spokenOnGateway(id, you, voice)
    : await api.post<{ rows: [number, number] }>(`/api/plugins/murmur-voice/spoken?profile=${encodeURIComponent(chat.profile)}`, {
        chat: id,
        you,
        voice,
      })
  const at = Date.now()
  patch(id, (c) => ({
    items: [
      ...c.items,
      { kind: 'user', id: itemId, text: you, at, rowId: rows[0] },
      { kind: 'assistant', id: uid('a'), text: voice, streaming: false, at, speaker: c.speaker, rowId: rows[1] },
    ],
  }))
}

async function spokenOnGateway(id: string, you: string, voice: string) {
  const res = await onChat<{ rows?: [number, number]; busy?: boolean }>(id, 'plugin.murmur-voice.spoken', { you, voice })
  if (res.busy || !res.rows) throw new HermesError(409, 'The agent is working in this chat')
  return { rows: res.rows }
}

/** Hermes has the message (`name`: what it has it under), or answered it with an error: it's waiting on nothing now. */
function taken(id: string, itemId: string, name?: string) {
  const how = { pending: undefined, ...(name && { names: [name] }) }
  patch(id, (c) => ({ items: c.items.map((i) => (i.id === itemId && i.kind === 'user' ? { ...i, ...how } : i)) }))
}

/** What a chat's project adds to a message there, and does once it's taken (state/projects.ts). */
type Company = {
  along: (chat: Chat, itemId: string, how: { voice: boolean }) => Promise<{ texts: string[]; offered?: boolean; knows?: Told } | undefined>
  taken: (chat: Chat) => void
}
let company: Company = { along: async () => undefined, taken: () => {} }
export const keepCompany = (theirs: Company) => void (company = theirs)

/** Which project a chat is in now, said by whoever moved it. */
export const chatPlaced = (id: string, place: Chat['place']) => patch(id, () => ({ place }))

/** Each open chat's routines' reports since a time, for a message there to take along (state/findings.ts). */
const reports = new Map<string, (since: number) => Carried[]>()

/** Hear what a chat's routines report, or stop. */
export function hearReports(id: string, since?: (at: number) => Carried[]) {
  if (since) reports.set(id, since)
  else reports.delete(id)
}

/** When you last wrote in a chat, before this message. */
function lastAsked(items: ChatItem[], itemId: string) {
  const end = items.findIndex((i) => i.id === itemId)
  const before = items.slice(0, end < 0 ? items.length : end)
  return before.findLast((i): i is Extract<ChatItem, { kind: 'user' }> => i.kind === 'user')?.at ?? 0
}

/** A message's words with its files' refs ahead of them, the way it goes to Hermes. */
const promptOf = (refs: string[], text: string) =>
  [refs.join('\n'), text].filter(Boolean).join('\n\n') || 'What do you see in this image?'

/** The same message, whether or not Hermes keeps what Murmur added in with your words. */
const sameWords = (a: string, b: string) => withoutNotes(a).trim() === withoutNotes(b).trim()

function attachmentOf(id: string, itemId: string, index: number) {
  const item = getChat(id)?.items.find((i) => i.id === itemId)
  return item?.kind === 'user' ? item.attachments?.[index] : undefined
}

/**
 * News of one of a message's files: how far along it is going up, or where it
 * landed on Hermes (what lets it be sent again without sending it twice).
 */
function patchAttachment(id: string, itemId: string, index: number, news: { path?: string; progress?: number }) {
  patch(id, (c) => ({
    items: c.items.map((i) =>
      i.id === itemId && i.kind === 'user' && i.attachments?.[index]
        ? { ...i, attachments: i.attachments.map((a, at) => (at === index ? { ...a, ...news } : a)) }
        : i,
    ),
  }))
}

type SubmitResult = { status?: string; user_row_id?: number | null; submission_id?: string; admission_id?: string }

/**
 * Your message by what it was sent under, for a turn to say which one it answers where Hermes can't
 * name the saved message when it takes it (a gateway, for one waiting its turn).
 */
const sentAs = (id: string, name: string) =>
  getChat(id)?.items.find((i): i is Sent => i.kind === 'user' && !!i.names?.includes(name))
/** Messages Hermes took for after the turn under way (queued), or into it: not saved as it took them. */
const unstarted = new Set<string>()
const AFTER = new Set(['queued', 'steered', 'redirected'])
/** Of those, the ones it took into the turn under way: no turn is theirs, so no turn's row is. */
const joinedIn = new Set<string>()
/** Chats whose turn under way a message sent from here started: a dashboard says so as it takes it. */
const startedHere = new Set<string>()
/** How many turns each chat has seen end here, so a message knows if the one it was held behind is over. */
const ends = new Map<string, number>()
/** One turn answering several messages. Only its last answer is named at the end. */
const splitTurns = new Set<string>()
/**
 * A chat's turn under way is over, its end heard or not (an error, or Hermes idle on getting back on):
 * what was held behind it is next. A hidden message's turn isn't looked for any more either (once a
 * turn fails or stops, Hermes answers nothing it held), unless `hidingStill`: another's came to its end.
 */
function turnOver(id: string, hidingStill = false) {
  finishStop(id)
  told.delete(id)
  splitTurns.delete(id)
  if (!hidingStill) hiding.delete(id)
  turnBegan.delete(id)
  startedHere.delete(id)
  ends.set(id, (ends.get(id) ?? 0) + 1)
  // (Over before what started it was in: the next can start at once.)
  patch(id, (c) => (c.starting ? { starting: false } : undefined))
}

/** How a chat's turns stand as a message goes: how many have ended here, and the one under way. */
const turnsAt = (id: string) => ({ ended: ends.get(id) ?? 0, under: turnBegan.get(id) })

function taking(id: string, itemId: string, res: SubmitResult, went: ReturnType<typeof turnsAt>) {
  const now = turnsAt(id)
  if (res.status && AFTER.has(res.status)) unstarted.add(itemId)
  const into = res.status === 'steered' || res.status === 'redirected'
  if (into) joinedIn.add(itemId)
  if (res.user_row_id != null) {
    // (Its turn may be over already.)
    if (now.ended === went.ended) startedHere.add(id)
    if (!now.under) patch(id, (c) => ({ items: asNext(c.items, itemId) }))
    return setRowId(id, itemId, res.user_row_id)
  }
  // Held behind the turn under way here, unless that's the one answering it, as the newer dashboards say. With none, it's
  // behind one that hasn't been heard, if none has ended since. (A gateway Hermes takes every message queued, with an
  // admission: then it's behind one only if a turn was heard starting.)
  const held = !into && res.status === 'queued' && !res.submission_id
  const { under } = now
  const prompt = prompts.get(itemId) ?? ''
  const waits = held && (under ? !isAmong(prompt, under.asks ?? '') : now.ended === went.ended && !res.admission_id)
  const how = { names: res.submission_id ? [res.submission_id] : undefined, waits: waits || undefined }
  patch(id, (c) => ({ items: c.items.map((i) => (i.id === itemId && i.kind === 'user' ? { ...i, ...how } : i)) }))
  // Not started from here, that turn is someone else's, who got in first, or answers theirs along with this.
  if (held && under && under.asks !== prompt && !startedHere.has(id)) notOnlyYours(id)
}

function setRowId(id: string, itemId: string, rowId: number) {
  onceSaved(itemId)
  patch(id, (c) => ({ items: c.items.map((i) => (i.id === itemId && i.kind === 'user' ? { ...i, rowId } : i)) }))
}

/** A message of yours Hermes has saved: nothing waits on how it took it any more. */
function onceSaved(itemId: string) {
  unstarted.delete(itemId)
  joinedIn.delete(itemId)
}

/** What was waiting for the turn under way as a chat's rows were read, where only they say so (a dashboard's), till it's on. */
const queuedRows = new Map<string, InQueue[]>()

/** What a gateway keeps of a message till its turn is over: its words, what it was sent under, and whether it's waiting or being answered. */
type InQueue = { input_id?: string; status?: string; steering?: boolean; text?: string; automation?: boolean; display_kind?: string | null }

/**
 * A gateway says what it's answering, and what waits for that, as a turn starts and whenever it changes. So a message of
 * yours another device's got in ahead of waits after it, and one it's answered along with is read with it. (A
 * dashboard says only that a message waits, as it takes it: `taking`.)
 */
function hearQueue(id: string, queue: InQueue[]) {
  const named = (status: string) => queue.flatMap((m) => (m.status === status && !m.steering && m.input_id ? [m.input_id] : []))
  const [answering, queued] = [named('started'), named('queued')]
  if (answering.length) showWaiting(id, queue.filter((m) => m.input_id && queued.includes(m.input_id) && !m.automation && m.display_kind !== 'hidden'))
  const waits = (i: Sent) => !!i.names?.some((name) => queued.includes(name)) && (!!i.waits || answering.length > 0)
  const changed = (i: ChatItem) => i.kind === 'user' && !!i.names && i.rowId == null && !!i.waits !== waits(i)
  // (Taken back where it was written, it goes here too.)
  const takenBack = (i: ChatItem) => isWaiting(i) && !prompts.has(i.id) && !!i.names && !queue.some((m) => i.names!.includes(m.input_id ?? ''))
  patch(id, (c) => {
    if (!c.items.some(changed)) return
    const items = takeIn(c.items.filter((i) => !takenBack(i)), (i) => isWaiting(i) && changed(i))
    return { items: items.map((i) => (changed(i) ? { ...i, waits: true } : i) as ChatItem) }
  })
  const turn = turnBegan.get(id)
  if (!turn || turn.names || !answering.length) return
  turn.names = answering
  const [name, ...others] = answering
  const sentHere = prompts.has(sentAs(id, name)?.id ?? '') || hiding.get(id)?.submission === name
  if (others.length || !sentHere) notOnlyYours(id)
}

/**
 * Messages of yours waiting for the turn under way that aren't here: sent from another device, or from here before the
 * chat was opened again. Hermes has them, so each goes on as one sent from here does.
 */
function showWaiting(id: string, queue: InQueue[]) {
  const here = getChat(id)?.items.filter((i) => i.kind === 'user') ?? []
  const added = queue.flatMap(({ input_id: name, text = '' }) => {
    // (One just sent has no name yet.)
    const known = here.some((i) => (!!name && i.names?.includes(name)) || (i.rowId == null && sameWords(prompts.get(i.id) ?? i.text, text)))
    const yours = known ? undefined : yoursIn(text, { id: name ?? requestId(), at: Date.now(), names: name ? [name] : [] })
    if (!yours) return []
    unstarted.add(yours.id)
    return [{ ...yours, waits: true }]
  })
  if (added.length) patch(id, (c) => ({ items: [...c.items, ...added] }))
}

const isBusy = (c?: Chat) => !!c && c.status !== 'idle' && c.status !== 'error'

/** Your last message, if Hermes has it and nothing's running: it can be asked again in its place. */
function savedMessage(c?: Chat) {
  if (!c || isBusy(c)) return undefined
  const last = c.items.findLast((i) => i.kind === 'user')
  return last?.kind === 'user' && last.rowId != null ? last : undefined
}

type Refusal = { code?: unknown; data?: { field?: unknown; detail?: unknown } } | null
/** Whether Hermes can't go back to a message where this page last saw it. (Its dashboard says so as 4018.) */
const hasMoved = (e: unknown) => (e as Refusal)?.data?.field === 'target_message_id' || (e as Refusal)?.code === 4018
/** Whether that's for a summary having taken its place: the agent no longer has that part of the chat to pick up from. */
export const isSummarized = (e: unknown) => String((e as Refusal)?.data?.detail ?? '').startsWith('compacted:')

/**
 * Where your last message is now that Hermes has summarized the chat: saved again, or taken into the reply that holds
 * the summary. Undefined when only the summary is left of it.
 */
async function placeNow(id: string, profile: string, mine: Sent) {
  const rows = await readRows(id, profile, 0, { pictures: false })
  const yoursIn = (row: Row) => {
    const taken = absorbedOf(row)
    return yoursOf(row) ?? rows.filter((r) => r.message_uid && taken.includes(r.message_uid)).map(yoursOf).findLast((words) => words != null)
  }
  const last = rows.findLast((r) => !setAside(r) && yoursIn(r) != null)
  // (Something sent from elsewhere since isn't this one.)
  return last && parseUserMessage(yoursIn(last)!).text === mine.text ? last.id : undefined
}

/** Your last message, if it can be edited and sent again: saved, text only, and nothing running. */
export function editableMessage(c?: Chat) {
  const last = savedMessage(c)
  return last && !last.attachments?.length && !last.images?.length && !last.parts ? last : undefined
}

/** How long going back in a chat waits for a page that's just waking to be back on. After that, the page says Hermes is away. */
const BACK_ON_MS = 5000

/**
 * Settles once your last message here is your last in the chat, for what goes back to it. One you sent from elsewhere
 * can still be on its way in, right as its reply ends or as this page gets back on, and going back to the one before
 * would forget both. Throws if more was said than you'd seen when you asked, or if Hermes is out of reach.
 */
async function upToDate(id: string) {
  const last = () => getChat(id)?.items.findLast(startsTurn)
  const was = last()?.id
  const seen = Math.max(newestHere(id), gaps.get(id) ?? 0)
  if (!(await openSoon(hermesOfChat(id), BACK_ON_MS))) throw new Error('Hermes is out of reach.')
  await opening.get(id)
  await (resuming.get(id) ?? live(id))
  if (!isBusy(getChat(id))) await coming.get(id)
  if (isBusy(getChat(id))) return
  const now = last()
  const row = now && rowOf(now)
  // (One that came in for the reply you saw is from before it.)
  if (gaps.has(id) || (now?.id !== was && !(row && row <= seen))) throw new Error('The chat has gone on since.')
}

/**
 * Change your last message and ask again: Hermes forgets everything from that
 * message on and answers the new text. Throws (with the thread restored) if
 * it couldn't.
 */
export async function resend(id: string, itemId: string, text: string) {
  await upToDate(id)
  const target = editableMessage(getChat(id))
  if (!target || target.id !== itemId) throw new Error('That message can’t be edited now.')
  return askAgain(id, target, text, text, true)
}

/** A rewind went through and the send didn't. Leave the words to try
 * again, without a saved row (the next try mustn't cut anything). */
// Leave another receipt alone. If storage fills up, the open page still
// has both the words and the id they went under.
function keepDraft(slot: string, saved: string, stored?: string) {
  try {
    if (localStorage.getItem(slot) === (stored ?? null)) localStorage.setItem(slot, saved)
    if (localStorage.getItem(slot) === saved) return saved
  } catch {
    // Try the write again on the next send.
  }
  return stored
}

function clearDraft(slot: string, stored?: string) {
  try {
    if (stored && localStorage.getItem(slot) === stored) localStorage.removeItem(slot)
  } catch {
    // A later look can still recognise a saved turn by its id.
  }
}

// Look for a lost receipt while the person decides. A tap can use
// the answer only if it has already arrived.
const receipts = new WeakMap<Draft, Row[] | 'conflict'>()

function afterRewind(id: string, before: ChatItem[], mine: Draft['mine'], slot: string, saved: string, stored: string | undefined, error?: unknown) {
  const draft: Draft = {
    mine, slot, saved, stored,
    error: { kind: 'error', id: uid('e'), message: errorText(error ?? ''), retryable: true },
  }
  patch(id, () => ({ items: before, draft, status: 'error' }))
  const profile = getChat(id)?.profile
  if (profile) {
    void savedDraft(id, profile, JSON.parse(saved)).then((sent) => {
      if (sent && getChat(id)?.draft === draft) receipts.set(draft, sent)
    }).catch(() => {})
  }
}

type Pending = Held & { local?: boolean; taken?: boolean; attempt?: string; attachments?: Draft['mine']['attachments'] }

// The send can have reached Hermes even if its answer never came back.
// Only that submission, with all its original words, can retire this copy.
async function savedDraft(id: string, profile: string, entry: Pending) {
  if (!entry.attempt) return
  let before = Infinity
  const later: Row[][] = []
  for (let offset = 0; ; offset += PAGE) {
    const rows = await readRows(id, profile, offset, { pictures: false })
    const next = rows[0]?.id
    if (next != null && next >= before) throw Error()
    for (const [index, row] of rows.entries()) {
      if (row.role !== 'user') continue
      const ids = [row.submission_id, row.display_metadata?.submission_id].filter((v) => v != null)
      if (!ids.includes(entry.attempt)) continue
      if (ids.some((v) => v !== entry.attempt) || !sameWords(row.content ?? '', entry.text)) return 'conflict' as const
      return [...rows.slice(index), ...later.reverse().flat()]
    }
    if (rows.length < PAGE || (next && next <= (entry.after ?? 0))) return
    if (!next) throw Error()
    before = next
    later.push(rows)
  }
}

function forgetDraft(id: string, profile: string, entry: Pending, slot: string, stored?: string) {
  clearDraft(slot, stored)
  if (entry.recovery) void shownQuestion(profile, id, entry.recovery.key, entry.id).catch(() => {})
}

// The very read that proved delivery supplies the missing turn. Replace
// both draft items together, keeping later turns and anything queued here.
function showSaved(id: string, rows: Row[]) {
  patch(id, (c) => {
    const items = rowsToItems(rows, c.speaker)
    const known = new Map(c.items.flatMap((i) => rowOf(i) == null ? [] : [[rowOf(i), i] as const]))
    const byId = new Map(c.items.map((i) => [i.id, i]))
    const merged = [...c.items]
    let at = merged.findIndex((i) => i.kind === 'next' || (rowOf(i) ?? 0) >= (rows[0].id ?? Infinity))
    if (at < 0) at = merged.length
    for (const item of items) {
      const old = known.get(rowOf(item)) ?? byId.get(item.id)
      if (old) at = merged.indexOf(old) + 1
      else merged.splice(at++, 0, item)
    }
    return { items: merged, draft: undefined, status: 'idle' }
  })
  newest.set(id, Math.max(newest.get(id) ?? 0, newestOf(rows)))
  const last = rows.at(-1)
  if (last?.role === 'assistant') afterReply(id, last.display_kind !== 'failed_turn')
}

const receiving = new Set<string>()
/** Pick up a failed scheduled send only while its own conversation is
 * open. Keep its receipt in the outbox across a lost answer or a reload. */
export async function recoverQuestion(id: string, profile: string) {
  const valid = stillHere(id)
  const here = () => {
    const chat = getChat(id)
    return valid() && !!cardOwner(profile) && viewing.has(id) && chat?.profile === profile && chat.ready && chat.runtimeId &&
      !isBusy(chat) && document.visibilityState === 'visible'
  }
  const place = JSON.stringify([hermesOf(profile), profile, id])
  if (!here() || receiving.has(place)) return
  receiving.add(place)
  const receive = async () => {
    if (!here()) return
    // A separate slot keeps writes to the regular outbox (including
    // from another tab) from overwriting a winning receipt.
    const slot = recoverySlot(id, profile)
    const read = () => localStorage.getItem(slot)
    const raw = read()
    const old = held({ id, profile }).find((m) => m.recovery?.profile === profile)
    const present = getChat(id)?.draft
    const savedHere = present?.saved ?? raw
    let pending: Pending | undefined = savedHere ? JSON.parse(savedHere) : old
    if (savedHere && pending?.attempt) {
      const sent = await savedDraft(id, profile, pending)
      if (!here() || read() !== raw || getChat(id)?.draft !== present || sent === 'conflict') return
      if (sent) {
        showSaved(id, sent)
        forgetDraft(id, profile, pending, slot, present ? present.stored : savedHere)
        return
      }
    }
    if (present) return
    if (!pending) {
      const question = await recoveredQuestion(profile, id)
      // Without Web Locks another tab can have saved its receipt during
      // that read. Leave it in place even if this offer is for the same words.
      if (!question || !here() || read() !== null) return
      const { text, key, row, submission } = question
      pending = { id: requestId(), text, recovery: { profile, key, row, submission } }
    }
    const { text, id: receipt } = pending
    const shown = parseUserMessage(text).text || text
    if (pending.local) {
      prompts.set(receipt, text)
      return afterRewind(id, getChat(id)!.items, { kind: 'user', id: receipt, text: shown,
        attachments: pending.attachments, at: Date.now() }, slot, raw!, raw!)
    }
    const { key, row, submission } = pending.recovery!
    let saved = JSON.stringify(pending)
    if (!raw) localStorage.setItem(slot, saved)
    if (read() !== saved) return
    if (old?.id === receipt) release({ id, profile }, [receipt])
    const forget = () => {
      if (read() === saved) localStorage.removeItem(slot)
    }
    if (!pending.taken && !(await tookQuestion(profile, id, key, receipt, row, text))) return forget()
    if (read() !== saved || !here()) return
    const items = getChat(id)!.items
    if (!pending.taken) {
      const later = items.find((i) => i.kind === 'user' && (i.rowId ?? 0) > row)
      if (later?.kind === 'user' && later.text === shown && (!submission || later.names?.includes(submission))) {
        forget()
        void shownQuestion(profile, id, key, receipt).catch(() => {})
        return
      }
      saved = JSON.stringify({ ...pending, taken: true })
      localStorage.setItem(slot, saved)
      if (read() !== saved) return
    }
    const index = items.findIndex((i) => i.kind === 'user' && i.rowId === row && i.text === shown)
    // Still showing the stopped turn: take its steps and resting note
    // away too. Leave anything the person wrote since alone.
    const before = [...items]
    if (index >= 0) {
      let end = index + 1
      while (items[end]?.kind === 'thinking') end++
      if (items[end]?.kind === 'error' || items[end]?.kind === 'notice') end++
      before.splice(index, end - index)
    }
    const original = items[index]
    const mine: ChatItem = { kind: 'user', id: receipt, text: shown, at: Date.now(), was: original?.id }
    prompts.set(mine.id, text)
    afterRewind(id, before, mine, slot, saved, saved)
  }
  try {
    // Tabs share an outbox. Keep two of them from finishing the same
    // receipt together, including after a reload with an answer missing.
    const locks = globalThis.navigator?.locks
    if (locks) await locks.request('murmur:recover:' + place, { ifAvailable: true }, (lock) => lock ? receive() : undefined)
    else await receive()
  } catch {
    // Ask again on the next look, with the same receipt if the words arrived.
  } finally {
    receiving.delete(place)
  }
}

/**
 * Send a saved message again in its own place: Hermes forgets it and what came
 * after, and takes `prompt` instead. Its pictures go again from where they
 * are on Hermes; its files ride in the prompt as refs. Written anew (`fresh`),
 * it takes along what the first one did. Throws (with the thread restored) if
 * it couldn't.
 */
async function askAgain(id: string, target: Extract<ChatItem, { kind: 'user' }>, words: string, shown: string, fresh = false) {
  const chat = getChat(id)
  if (!chat) return
  const valid = stillHere(id)
  const before = chat.items
  const index = before.findIndex((i) => i.id === target.id)
  // A new id, so the old reply leaves and the new one arrives; the bubble stays put.
  const next: ChatItem = {
    kind: 'user',
    id: uid('u'),
    text: shown,
    attachments: target.attachments,
    at: Date.now(),
    was: target.was ?? target.id,
    started: startedOf(words),
    knows: target.knows,
  }
  asked.set(id, Date.now())
  patch(id, () => ({ items: [...before.slice(0, index), next, ...before.slice(index).filter((i) => i.kind === 'next')], status: 'thinking' }))
  const stopsThen = stops.get(id)
  const more = fresh ? await company.along(chat, target.id, { voice: false }).catch(() => undefined) : undefined
  if (!valid()) return
  if (stops.get(id) !== stopsThen) {
    patch(id, () => ({ items: before, status: chat.status }))
    finishStop(id)
    throw new Error('Stopped before it went.')
  }
  if (more) patch(id, (c) => ({
    ...(more.offered && { offered: true }),
    items: c.items.map((i) => (i.id === next.id && i.kind === 'user' ? { ...i, knows: more.knows } : i)),
  }))
  // (A prompt that goes again as it was may say so already.)
  const card = cardBeside(before, target.id) && !words.includes(CARD_NOTE)
  const prompt = [words, along({ found: [], card, more: more?.texts })].filter(Boolean).join('\n\n')
  const slot = recoverySlot(id, chat.profile)
  const attempt = requestId()
  const saved = JSON.stringify({ id: next.id, text: prompt, local: true, attempt, after: target.rowId, attachments: next.attachments })
  const stored = keepDraft(slot, saved)
  prompts.set(next.id, prompt)
  const queued = (target.attachments ?? []).flatMap((a) => (a.kind === 'image' && a.path ? [a.path] : []))
  const submit = (inPlaceOf?: number) =>
    onChat<SubmitResult>(id, 'prompt.submit', {
      ...toSend(prompt),
      profile: chat.profile,
      submission_id: attempt,
      // Asking the very first message again empties the chat before it's answered.
      ...(inPlaceOf != null && { truncate_before_row_id: inPlaceOf, confirm_truncate: true, confirm_empty_truncate: true }),
    })
  try {
    for (const path of queued) {
      await onChat(id, 'image.attach', { path })
      if (!valid()) return
    }
    const went = turnsAt(id)
    const res = await submit(target.rowId).catch(async (e) => {
      if (!hasMoved(e)) throw e
      const now = await placeNow(id, chat.profile, target)
      if (!valid()) throw e
      // Only the summary has it, so there's no asking it in its place: it goes as a new message.
      if (now == null) patch(id, (c) => ({
        items: [...before.filter((i) => i.kind !== 'next'), ...c.items.slice(index).map((i) => (i.id === next.id ? { ...i, was: undefined } : i))],
      }))
      return submit(now)
    })
    if (valid()) {
      taking(id, next.id, res, went)
      company.taken(getChat(id)!)
    }
  } catch (e) {
    if (!valid()) return
    // A picture queued for this try mustn't ride along with your next message.
    for (const path of queued) void onChat(id, 'image.detach', { path }).catch(() => {})
    // Hermes forgot it and what came after already (a gateway Hermes cuts the chat, then asks): the
    // chat stays as Hermes has it, the new words there to try again.
    if ((e as { rewound?: boolean } | null)?.rewound)
      return afterRewind(id, [...before.slice(0, index), ...getChat(id)!.items.filter((i) => i.kind === 'next')], next, slot, saved, stored, e)
    patch(id, () => ({ items: before, status: chat.status }))
    clearDraft(slot, stored)
    throw e
  }
  clearDraft(slot, stored)
}

/** Messages (by the one first sent) already asked again after a restart cut them off: once only. */
const askedAfterRestart = new Set<string>()

/**
 * Your message, which Hermes restarting cut off before the agent did anything
 * with it: asked again in its place once Hermes is back, as Hermes itself says
 * to. It waits the way a message sent while Hermes is away does. Should the
 * chat have moved on meanwhile (a message from elsewhere), or the asking fail,
 * it says the restart stopped it, as a reply that had got further does.
 */
async function askWhenBack(id: string, itemId: string) {
  const chat = getChat(id)
  if (!chat) return
  const valid = stillHere(id)
  const mineThen = chat.items.find((i) => i.id === itemId)
  if (mineThen?.kind === 'user') askedAfterRestart.add(mineThen.was ?? mineThen.id)
  // Said where its reply would be: after it and what the agent got to, before anything said since.
  const stop = () =>
    patch(id, (c) => {
      const at = c.items.findIndex((i) => i.id === itemId)
      if (at < 0) return undefined
      const next = c.items.findIndex((i, n) => n > at && startsTurn(i))
      const end = next < 0 ? c.items.length : next
      const items = c.items.map((i) => (i.id === itemId && i.kind === 'user' ? { ...i, pending: undefined } : i))
      if (items[end - 1]?.kind !== 'notice') items.splice(end, 0, { kind: 'notice', id: uid('n'), text: CUT_BY_RESTART })
      return { items }
    })
  try {
    await whenRestarted(hermesOf(chat.profile))
  } catch {
    if (valid()) stop()
    return
  }
  if (!valid()) return
  const now = getChat(id)
  const mine = now?.items.find((i) => i.id === itemId)
  if (!now || mine?.kind !== 'user' || now.items.findLast((i) => i.kind === 'user') !== mine || isBusy(now)) return stop()
  // Saved, though the turn's end didn't say where: Hermes's own rows do. (Not found there as sent, it
  // isn't asked again: in the wrong place, asking again would take an earlier exchange with it.)
  const prompt = prompts.get(itemId) ?? mine.text
  const saved =
    mine.rowId == null
      ? (await readRows(id, now.profile, 0, { limit: 40, pictures: false }).catch(() => [] as Row[])).findLast((r) => isYours(r))
      : undefined
  if (!valid()) return
  const rowId = mine.rowId ?? (saved && sameWords(saved.content ?? '', prompt) ? saved.id : undefined)
  if (rowId == null) return stop()
  try {
    await askAgain(id, { ...mine, rowId, pending: undefined }, prompt, mine.text)
  } catch {
    stop()
  }
}

/**
 * The same, when this page heard only the restart's note in what Hermes saved (the connection
 * went before the turn's end could say so, or Hermes went before the agent got the message at
 * all): the turn this page sent is your message, words the agent got to at most, and that note.
 * Says whether it's asked again.
 */
function askAgainIfCut(id: string) {
  const items = getChat(id)?.items ?? []
  const start = items.findLastIndex(startsTurn)
  const cut = items[start]
  const after = items.slice(start + 1).filter((i) => !isSide(i))
  const note = after.at(-1)
  if (
    cut?.kind !== 'user' ||
    !prompts.has(cut.id) ||
    askedAfterRestart.has(cut.was ?? cut.id) ||
    items.some((i) => i.kind === 'next') ||
    note?.kind !== 'notice' ||
    note.text !== CUT_BY_RESTART ||
    !after.slice(0, -1).every((i) => i.kind === 'thinking' || i.kind === 'assistant')
  )
    return false
  // Waiting as it would have from the start; the note comes back only if it isn't asked again.
  patch(id, (c) => ({
    items: c.items.flatMap((i) => (i.id === note.id ? [] : i.id === cut.id && i.kind === 'user' ? [{ ...i, pending: true }] : [i])),
  }))
  void askWhenBack(id, cut.id)
  return true
}

// Show the old resting note while the claim is unresolved, without
// putting an error in the stream the new answer is arriving on.
export function retryItems(chat: Chat) {
  const note = chat.claim?.resting
  const items = chat.items
  if (!note || chat.status !== 'thinking') return items
  const at = items.findLastIndex((i) => i.kind !== 'next')
  if (items[at]?.kind !== 'user') return items
  return [...items.slice(0, at + 1), note, ...items.slice(at + 1)]
}

export async function retryOnServer(id: string, claim: (checked: () => void) => Promise<void>, local = false) {
  const chat = getChat(id)
  if (!chat || isBusy(chat) || chat.draft || !cardOwner(chat.profile)) return
  const count = chat.items.findLastIndex((i) => i.kind === 'user') + 1
  if (!count) return
  const mine = chat.items[count - 1]
  const end = ends.get(id)
  const operation = Symbol()
  const owner = hermesOf(chat.profile)
  const items = [...chat.items.slice(0, count), ...chat.items.slice(count).filter((i) => i.kind === 'next')]
  patch(id, () => ({ items, claim: { id: operation }, status: 'thinking' }))
  // Reactions replace items in place. A new turn or another owner
  // ends this claim's right to put the old tail back.
  const current = () => {
    const now = getChat(id)
    return now?.profile === chat.profile && now.status === 'thinking' && ends.get(id) === end &&
      now.claim?.id === operation && now.turns === chat.turns && hermesOf(now.profile) === owner &&
      now.items.findLast((i) => i.kind === 'user')?.id === mine.id
  }
  const restore = () => patch(id, (c) => ({
    items: [...c.items.filter((i) => i.kind !== 'next'), ...chat.items.slice(count).filter((i) => i.kind !== 'next'),
      ...c.items.filter((i) => i.kind === 'next')],
    status: chat.status, claim: undefined,
  }))
  try {
    await claim(() => {
      const resting = chat.items.findLast((i) => i.kind !== 'next')
      if (current() && resting?.kind === 'error' && resting.restingUntil) {
        patch(id, () => ({ claim: { id: operation, resting } }))
      }
    })
  } catch (error) {
    if (current()) {
      restore()
      if (!local && error instanceof MissingWait && await catchUp(id, false) && getChat(id)?.items.at(-1)?.kind === 'assistant') return
    }
    throw error
  }
  if (!current()) return
  if (local) {
    restore()
    if (cardOwner(chat.profile) && savedMessage(getChat(id))?.id === mine.id) await regenerate(id)
    return
  }
  if (getChat(id)?.claim?.resting) patch(id, () => ({ claim: { id: operation } }))
  // A very fast answer can finish before the claim returns. Once
  // accepted, retry only the read, never the submission.
  for (let attempt = 0; attempt < 2 && current(); attempt++) {
    try {
      await resume(id, false)
      if (isBusy(getChat(id))) patch(id, (c) => c.claim?.id === operation ? { claim: undefined } : {})
      return
    } catch {
      // Try the read once more while the claim still belongs to this page.
    }
  }
  if (current()) {
    patch(id, () => ({ status: 'idle', claim: undefined }))
    void catchUp(id, false).catch(() => {})
  }
}

// Take a draft out of the margin only for its own plain send. A failed
// attempt leaves the same receipt on disk and the same words on screen.
async function sendDraft(id: string, draft: Draft, profile: string) {
  const valid = stillHere(id)
  const { mine, slot, saved } = draft
  const entry = JSON.parse(saved) as Pending
  // Let a receipt already returned to the page settle. Never wait for I/O.
  await Promise.resolve()
  const chat = getChat(id)
  if (!chat || chat.draft !== draft || isBusy(chat) || !cardOwner(profile) || slot !== recoverySlot(id, profile)) return
  const sent = receipts.get(draft)
  if (sent === 'conflict') return
  if (sent) {
    showSaved(id, sent)
    forgetDraft(id, profile, entry, slot, draft.stored)
    return
  }
  // Another tab can finish the same server receipt. Unavailable local
  // storage alone says nothing about whether these words were sent.
  if (!entry.local && draft.stored) {
    try {
      if (localStorage.getItem(slot) !== draft.stored) return
    } catch {
      // We still have this receipt in memory.
    }
  }
  const attempt = entry.attempt ?? requestId()
  const kept = entry.attempt ? saved : JSON.stringify({ ...entry, attempt, after: newestHere(id) })
  const stored = draft.stored === kept ? kept : keepDraft(slot, kept, draft.stored)
  const went = turnsAt(id)
  asked.set(id, Date.now())
  patch(id, () => ({ status: 'thinking' }))
  const preceding = new Set(chat.items.map((i) => i.id))
  const pictures = (mine.attachments ?? []).flatMap((a) => a.kind === 'image' && a.path ? [a.path] : [])
  let result: SubmitResult
  try {
    for (const path of pictures) {
      await onChat(id, 'image.attach', { path })
      if (!valid()) return
    }
    result = await onChat(id, 'prompt.submit', { ...toSend(entry.text), profile, submission_id: attempt })
  } catch (error) {
    if (!valid()) return
    for (const path of pictures) void onChat(id, 'image.detach', { path }).catch(() => {})
    patch(id, (c) => c.draft === draft ? { status: 'error', draft: { ...draft, saved: kept, stored, error: { ...draft.error, message: errorText(error) } } } : {})
    return
  }
  if (!valid()) return
  patch(id, (c) => {
    if (c.draft !== draft) return
    if (turnsAt(id).ended !== went.ended) return { draft: undefined }
    const items = [...c.items]
    items.splice(items.findLastIndex((i) => preceding.has(i.id)) + 1, 0, mine)
    return { draft: undefined, items }
  })
  taking(id, mine.id, result, went)
  forgetDraft(id, profile, entry, slot, stored)
}

export async function regenerate(id: string) {
  const chat = getChat(id)
  if (!chat || isBusy(chat)) return
  if (chat.draft) return sendDraft(id, chat.draft, chat.profile)
  if (!savedMessage(chat)) return retry(id)
  await upToDate(id)
  const last = savedMessage(getChat(id))
  if (!last) return
  const refs = (last.attachments ?? []).flatMap((a) => (a.kind === 'file' && a.path ? [fileRef(a.path)] : []))
  const went = prompts.get(last.id) ?? last.started?.whole
  return askAgain(id, last, went ?? promptOf(refs, last.text), last.text, went === undefined)
}

/**
 * Undo where the gateway keeps the chat: the chat goes back to before your
 * last message, as an undo in the dashboard takes it. Undefined where the
 * dashboard keeps it.
 */
async function undoOnGateway(id: string): Promise<{ removed?: number } | undefined> {
  const wire = await wireOf(hermesOfChat(id))
  if (!wire) return undefined
  const sid = await live(id)
  const chat = getChat(id)!
  const mine = chat.items.findLast((i) => i.kind === 'user')
  // Saved before this page saw it (another device, or before a reload): Hermes's own rows say which it is.
  // (Joined onto a wake, it's that one: Hermes takes it back with the wake.)
  const row =
    (mine?.kind === 'user' ? mine.rowId : undefined) ??
    (await readRows(id, chat.profile, 0, { limit: 40, pictures: false }).catch(() => [] as Row[])).findLast((r) => yoursOf(r) != null)?.id
  if (row == null) return { removed: 0 }
  try {
    await wire.rewind(sid, row)
  } catch (e) {
    const now = hasMoved(e) && mine?.kind === 'user' ? await placeNow(id, chat.profile, mine) : undefined
    if (now == null) throw e
    await wire.rewind(sid, now)
  }
  return { removed: 1 }
}

/**
 * Take back your last message and its reply. Returns what you'd written, so
 * it can go back in the composer, or undefined if there was nothing to undo.
 */
export async function undo(id: string) {
  const chat = getChat(id)
  if (!chat) return undefined
  if (!isBusy(chat)) await upToDate(id)
  if (isBusy(getChat(id))) throw new Error('Wait for the reply to finish, then try again.')
  const res = (await undoOnGateway(id)) ?? (await onChat<{ removed?: number }>(id, 'session.undo'))
  if (!res.removed) return undefined
  let text: string | undefined
  patch(id, (c) => {
    const at = c.items.findLastIndex((i) => i.kind === 'user')
    if (at < 0) return
    const last = c.items[at]
    text = last.kind === 'user' ? last.text : undefined
    return { items: c.items.slice(0, at), status: 'idle' }
  })
  return text ?? ''
}

// ── Side questions and commands ─────────────────────────────────────────────

/** Put away a side answer or command card. */
export function dismissItem(id: string, itemId: string) {
  patch(id, (c) => ({ items: c.items.filter((i) => i.id !== itemId) }))
}

/** Ask something on the side (/btw): answered from what the chat knows so far, without interrupting it. */
export async function askAside(id: string, question: string) {
  const itemId = uid('b')
  patch(id, (c) => ({ items: [...c.items, { kind: 'aside', id: itemId, question, status: 'pending' }] }))
  try {
    const res = await onChat<{ task_id: string }>(id, 'prompt.btw', { text: question })
    // (The answer can land before this does; then it's already filled in.)
    patch(id, (c) => ({
      items: c.items.map((i) => (i.id === itemId && i.kind === 'aside' && !i.taskId ? { ...i, taskId: res.task_id } : i)),
    }))
  } catch (e) {
    patch(id, (c) => ({
      items: c.items.map((i) =>
        i.id === itemId && i.kind === 'aside' ? { ...i, status: 'error', answer: errorText(e) } : i,
      ),
    }))
  }
}

type SlashResult = {
  output?: string | null
  warning?: string | null
  type?: 'exec' | 'alias' | 'plugin' | 'send' | 'skill' | 'prefill' | null
  target?: string | null
  message?: string | null
  notice?: string | null
  display?: string | null
}

/**
 * Run any other slash command in this chat. Its printout lands in the thread
 * as a card; commands that turn into a message (a goal, a skill) send it.
 * Returns text to put back in the composer, if the command asks for that.
 */
export async function runSlash(
  id: string,
  command: string,
  { quiet = false }: { quiet?: boolean } = {},
): Promise<{ prefill?: string; output?: string }> {
  const itemId = uid('c')
  let printed: string | undefined
  const card = (next: Partial<Extract<ChatItem, { kind: 'command' }>> | null) => {
    printed = next?.output
    if (quiet) return
    patch(id, (c) => ({
      items: next
        ? c.items.map((i) => (i.id === itemId && i.kind === 'command' ? { ...i, ...next } : i))
        : c.items.filter((i) => i.id !== itemId),
    }))
  }
  if (!quiet) patch(id, (c) => ({ items: [...c.items, { kind: 'command', id: itemId, command, status: 'running' }] }))

  const [, name = '', arg = ''] = /^\/(\S+)\s*([\s\S]*)$/.exec(command.trim()) ?? []
  try {
    let res: SlashResult
    try {
      res = await onChat<SlashResult>(id, 'slash.exec', { command, profile: getChat(id)?.profile })
    } catch (e) {
      // Skills (and a few others) only run through command.dispatch.
      if ((e as { code?: number }).code !== 4018) throw e
      res = await onChat<SlashResult>(id, 'command.dispatch', { name, arg, profile: getChat(id)?.profile })
    }
    if (res.type === 'alias' && res.target) {
      card(null)
      return runSlash(id, `/${res.target.replace(/^\//, '')}${arg ? ` ${arg}` : ''}`, { quiet })
    }
    if (res.type === 'send' || res.type === 'skill') {
      const notice = res.notice?.trim()
      card(notice ? { status: 'done', output: notice } : null)
      if (res.message) void send(id, res.message, [], { shown: res.display?.trim() || command })
      return { output: printed }
    }
    if (res.type === 'prefill') {
      const notice = res.notice?.trim()
      card(notice ? { status: 'done', output: notice } : null)
      return { prefill: res.message ?? undefined, output: printed }
    }
    const output = [res.output?.trim(), res.warning?.trim()].filter(Boolean).join('\n\n')
    card({ status: 'done', output: output || 'Done.' })
    return { output: printed }
  } catch (e) {
    card({ status: 'error', output: errorText(e) })
    if (quiet) throw e
    return {}
  }
}

function attachError(e: unknown) {
  const raw = e instanceof Error ? e.message : String(e)
  if (/too large/i.test(raw)) return 'That file is too large to send. Try a smaller one.'
  if (/unsupported image|not an image|image type/i.test(raw))
    return 'That image type isn’t supported. Try a PNG or JPEG.'
  return errorText(e)
}

/**
 * Carry a chat on here when another Hermes app holds it (Hermes lets one
 * program drive a chat at a time, by design). The conversation is copied into
 * a new chat, the message that couldn't be sent goes there, and its id comes
 * back so the screen can move to it. Where the dashboard keeps the chats, only
 * the words are copied: `session.branch_stored` takes your messages and the
 * agent's replies and leaves its steps behind. (continueFrom copies those too.)
 */
export async function continueHere(id: string) {
  const chat = getChat(id)
  if (!chat) return undefined
  const { profile, speaker } = chat
  const last = chat.items.findLast((i) => i.kind === 'user')
  const pending = last?.kind === 'user' ? last.text : ''

  let copy: string
  const wire = await wireOf(hermesOfChat(id))
  if (wire) {
    // Where the gateway keeps it, Hermes copies the whole chat, steps and all.
    const made = await wire.branch(await live(id), chat.title)
    if (!made.branched_session_id) throw new Error('Hermes didn’t copy the chat')
    copy = made.branched_session_id
    await openChat(copy, profile, speaker)
    if (pending) await send(copy, pending)
    return copy
  }
  copy = (await rpc<{ stored_session_id: string }>('session.branch_stored', { profile, parent_session_id: id, source: 'desktop' })).stored_session_id
  await openChat(copy, profile, speaker)
  if (pending) await send(copy, pending)
  return copy
}

// ── Carrying a chat on in a new one ─────────────────────────────────────────
// "Continue in a new chat" under a reply: the chat up to and including that
// reply becomes a chat of its own, steps and all, and the one it came from
// stays as it is.
//
// Where the gateway keeps the chats, Hermes does it itself: `session.mutate`'s
// branch cuts at a row and keeps everything, and the chat's own model and
// thinking with it (branchChat). Where the dashboard keeps them it has no such
// branch, and its own (`session.branch`, `session.branch_stored`) copy only
// what was said, so the agent's steps are gone and it no longer knows what
// they found. What does keep everything is its export and import of a chat:
// the rows are read out whole, cut after the reply, and put back under a new
// id (copyChat).

/** Why a chat couldn't be carried on: for the screen to say. */
export class ContinueError extends Error {
  why: 'summarized' | 'large' | 'failed'
  constructor(why: ContinueError['why']) {
    super(why)
    this.why = why
  }
}

export type ExportedRow = { id: number; role?: string; active?: unknown; compacted?: unknown; [key: string]: unknown }
type Exported = { title?: string | null; model_config?: unknown; messages?: ExportedRow[]; [key: string]: unknown }

/** What of a chat's own row its copy keeps: how it talks to its model, and where it works. The rest starts afresh. */
const CARRIED = ['model', 'system_prompt', 'user_id', 'cwd', 'git_branch', 'git_repo_root', 'billing_provider', 'billing_base_url', 'billing_mode']
/** What a routine's run keeps of its own: carried on, it's a chat of yours. */
const RUNS_OWN = new Set(['system_prompt', 'user_id'])

/** Still part of the conversation (rows from before these flags existed all are). */
const inPlay = (row: ExportedRow) => row.active == null || isSet(row.active)
/** Hermes's word in a run about something typed into it: a gateway Hermes keeps a run as it ran, so that wasn't run or, since 1.1.3, went on in a new chat. */
const turnedAway = (row: ExportedRow) => {
  const notes = row.display_metadata as { error_surface?: { code?: unknown }; continued_session_id?: unknown } | null | undefined
  return notes?.error_surface?.code === 'cron_session_read_only' || notes?.continued_session_id != null
}

/** An id shaped like the ones Hermes gives its chats: the date, the time, six hex digits. */
function newChatId() {
  const now = new Date().toISOString()
  const hex = Math.floor(Math.random() * 0x1000000).toString(16).padStart(6, '0')
  return `${now.slice(0, 10).replace(/-/g, '')}_${now.slice(11, 19).replace(/:/g, '')}_${hex}`
}

/**
 * The rows a copy keeps when it's cut after the row `rowId`: every row up to
 * it that's still part of the conversation, and the earlier ones Hermes has
 * summarized (they stay, as history). Rows taken back by an edit or an undo
 * don't come. Null when that row isn't in the conversation any more: a reply
 * Hermes has since summarized away, which a chat can't pick up from (it would
 * open with the agent knowing none of it).
 */
export function carried(rows: ExportedRow[], rowId: number): ExportedRow[] | null {
  // (Ids run in the order the agent reads the conversation.)
  const at = rows.findIndex((r) => r.id === rowId)
  if (at < 0 || !inPlay(rows[at])) return null
  // The results of any calls that row made answer it, so they go with it: Hermes's own cut does the same.
  let through = rowId
  for (const row of rows.slice(at + 1)) {
    if (!inPlay(row)) continue
    if (row.role !== 'tool') break
    through = row.id
  }
  return rows.filter((r) => r.id <= through && (inPlay(r) || isSet(r.compacted)))
}

/**
 * Copies a chat in Hermes, up to and including the row `rowId`: your
 * messages, the agent's replies, every step and what it found. Gives back the
 * copy's id, when it was made, and what the chat it came from is called. The
 * chat it came from isn't touched. Throws a ContinueError, with nothing made,
 * if it couldn't.
 */
export async function copyChat(id: string, profile: string, rowId?: number, { run = false } = {}) {
  const q = `profile=${encodeURIComponent(profile)}`
  const exported = await api.get<Exported>(`/api/sessions/${encodeURIComponent(id)}/export?${q}`)
  // Carried on, a run is a chat where your messages are run: what said one wasn't stays behind.
  const rows = (exported.messages ?? []).filter((r) => typeof r?.id === 'number' && !(run && turnedAway(r)))
  const messages = carried(rows, rowId ?? rows.at(-1)?.id ?? -1)
  if (!messages) throw new ContinueError('summarized')

  const copy = newChatId()
  const startedAt = Date.now() / 1000
  // A routine's run carried on becomes a chat, not a run: its instructions (that nobody is there to
  // answer) stay behind, and Hermes gives the copy a chat's own, as it does a run it continues itself.
  // So does whose it was: a gateway Hermes won't open a chat kept under its scheduler's name for you.
  const config: Record<string, unknown> = { ...(run ? {} : configOf(exported)), _branched_from: id }
  // (How full the original was is its own count; the copy's is taken on its first turn.)
  delete config._usage_anchor
  const session = {
    ...Object.fromEntries(CARRIED.filter((key) => !run || !RUNS_OWN.has(key)).map((key) => [key, exported[key] ?? null])),
    id: copy,
    source: 'desktop',
    // Unnamed, the first thing said in it names it (Hermes names a chat that has none).
    title: null,
    parent_session_id: id,
    started_at: startedAt,
    model_config: JSON.stringify(config),
    messages,
  }
  let res: { imported?: number } | null
  try {
    res = await api.post<{ imported?: number } | null>('/api/sessions/import', {
      profile,
      // As every change to its chats (patchSession): a chat Hermes doesn't have yet is at revision 0.
      request_id: `continue-${copy}`,
      expected_revision: 0,
      sessions: [session],
    })
  } catch (e) {
    // Hermes takes a chat of up to 5 MB this way.
    if (e instanceof HermesError && (e.status === 413 || /size limit|too large|import limit/i.test(JSON.stringify(e.detail ?? e.message))))
      throw new ContinueError('large')
    throw e
  }
  if (res?.imported !== 1) throw new ContinueError('failed')
  return { id: copy, at: startedAt * 1000, from: exported.title ?? '' }
}

/**
 * Reply in one of a routine's runs. Where the gateway keeps the chats, a run
 * stays as it ran: only its scheduler speaks there, and a message sent into it
 * isn't run. So the run is carried on in a chat of its own, everything it
 * found with it, your message goes there, and the chat's id comes back for the
 * screen to move to. Where the dashboard keeps them, the run itself takes it.
 */
export async function replyInRun(id: string, text: string, files: File[] = []) {
  const chat = getChat(id)
  if (!chat) return undefined
  // (Known without waiting once the connection has said it: offline, the message shows at once, held.)
  const kind = chatModel(hermesOfChat(id))
  if (!(kind ? kind === 'gateway' : await wireOf(hermesOfChat(id)))) return void (await send(id, text, files))
  const { profile, speaker } = chat
  const made = await copyChat(id, profile, undefined, { run: true })
  ensure(made.id, profile)
  patch(made.id, () => ({ from: { id, title: made.from, at: made.at } }))
  const opened = openChat(made.id, profile, speaker)
  opened.catch(() => {})
  await Promise.race([opened, until(made.id, (c) => c.ready, 10_000)]).catch(() => {})
  // Your message is in the chat as soon as it's sent; the screen moves to it meanwhile.
  send(made.id, text, files).catch(() => {})
  return made.id
}

/**
 * Carries a chat on in a new one where the gateway keeps it: Hermes cuts it itself, after
 * the row `rowId` as copyChat would, into a chat of its own kind that keeps this one's model, thinking
 * and workspace (a copy taken in through import starts on the agent's: a chat's own are kept apart from
 * its rows). `runtime`: the chat as this connection has it open. Undefined while a turn runs in it, which
 * Hermes won't cut; throws a ContinueError at a row it doesn't have, or no longer has.
 */
export async function branchChat(wire: GatewayWire, runtime: string, rowId: number, from: string) {
  try {
    const made = await wire.branch(runtime, undefined, rowId)
    if (!made.branched_session_id) throw new ContinueError('failed')
    return { id: made.branched_session_id, at: Date.now(), from }
  } catch (e) {
    if (e instanceof ContinueError) throw e
    if ((e as { code?: unknown } | null)?.code === 4009) return undefined
    if ((e as { reason?: unknown } | null)?.reason === 'invalid_params') throw new ContinueError('summarized')
    throw e
  }
}

/**
 * Carry a chat on in a new one, from one of the agent's replies: everything
 * up to and including it is copied, the new chat is opened, and its id comes
 * back so the screen can move to it. Throws a ContinueError if it couldn't.
 */
export async function continueFrom(id: string, itemId: string) {
  const chat = getChat(id)
  const reply = chat?.items.find((i) => i.id === itemId)
  if (!chat || reply?.kind !== 'assistant' || reply.rowId == null) throw new ContinueError('failed')
  const { profile, speaker } = chat
  const wire = await wireOf(hermesOfChat(id))
  const made = (wire && (await branchChat(wire, await live(id), reply.rowId, chat.title ?? ''))) || (await copyChat(id, profile, reply.rowId))
  const copy = made.id
  ensure(copy, profile)
  patch(copy, () => ({ from: { id, title: made.from, at: made.at } }))
  // The screen can move to it once it has a name and its messages are read; attaching to it carries on meanwhile.
  const opened = openChat(copy, profile, speaker)
  opened.catch(() => {})
  const [standIn] = await Promise.all([
    nameCopy(copy, profile, made.from).catch(() => undefined),
    Promise.race([opened, until(copy, (c) => c.ready, 10_000)]).catch(() => {}),
  ])
  if (standIn) patch(copy, () => ({ title: standIn }))
  return copy
}

// Until something is said in it, a copy goes by the name of the chat it came
// from, numbered the way Hermes numbers its own copies ("Lisbon in May #2"),
// so it has a name in every list at once. Hermes only renames a chat it named
// itself, and a name given this way reads as yours, so the copy's first
// message lets go of it first: Hermes then names the chat for what's said.

const standInKey = (id: string) => scoped('murmur:stand-in:', hermesOfChat(id)) + id
const NUMBERED = /^(.*?) #(\d+)$/

function standInOf(id: string) {
  try {
    return localStorage.getItem(standInKey(id)) ?? undefined
  } catch {
    return undefined
  }
}

function keepStandIn(id: string, title?: string) {
  try {
    if (title) localStorage.setItem(standInKey(id), title)
    else localStorage.removeItem(standInKey(id))
  } catch {
    /* storage unavailable: the name just stays */
  }
}

/** Names a copy after the chat it came from, with the next number nobody has. An unnamed chat's copy stays unnamed. */
export async function nameCopy(copy: string, profile: string, title: string | null | undefined) {
  // (An agent's main chat is "Bot Chat" to Hermes, hidden under that exact name: there's only ever one.)
  const from = title?.trim()
  if (!from || from === 'Bot Chat') return undefined
  const numbered = NUMBERED.exec(from)
  const stem = numbered ? numbered[1] : from
  const first = numbered ? Number(numbered[2]) + 1 : 2
  for (let n = first; n < first + 12; n++) {
    const name = `${stem} #${n}`
    try {
      await patchSession(copy, profile, { title: name }, 'continue')
      keepStandIn(copy, name)
      return name
    } catch (e) {
      // Taken (`titleHolder`): the next number, then.
      if (!saysTitleTaken(e) && !(e instanceof HermesError && e.status === 409)) throw e
    }
  }
  return undefined
}

/** Before the first message in a copy: lets go of the name it was lent, if it still has it, so Hermes names it. */
async function releaseStandIn(id: string) {
  const lent = standInOf(id)
  if (!lent) return
  keepStandIn(id)
  const chat = getChat(id)
  if (!chat) return
  try {
    if ((await readSession(id, chat.profile))?.title !== lent) return
    await patchSession(id, chat.profile, { title: '' }, 'continue')
    patch(id, (c) => (c.title === lent ? { title: undefined } : undefined))
  } catch {
    /* it keeps the name */
  }
}

/** Each chat's hidden messages (a widget's) Hermes saved: never on screen, they're not missing from it. */
const hiddenRows = new Map<string, Set<number>>()
/**
 * Chats with a hidden message sent from here whose turn hasn't ended: its end names the row (where the
 * gateway keeps the chats, only there). With the name it was sent under, or its row, where Hermes gave one: a turn's
 * end is its only if it says so (a wake can end first).
 */
const hiding = new Map<string, { submission?: string; row?: number }>()

/**
 * A prompt from a widget (window.hermes.send). It goes to the agent as a
 * hidden turn: nothing appears in the thread, and the agent answers by
 * updating the widget. Returns false when the chat is busy.
 */
export async function sendHidden(id: string, text: string) {
  const chat = getChat(id)
  if (!chat || (chat.status !== 'idle' && chat.status !== 'error')) return false
  asked.set(id, Date.now())
  patch(id, () => ({ status: 'thinking' }))
  hiding.set(id, {})
  try {
    const res = await onChat<SubmitResult>(id, 'prompt.submit', { text, profile: chat.profile, display_kind: 'hidden' })
    if (res?.user_row_id != null) hiddenRows.set(id, (hiddenRows.get(id) ?? new Set()).add(res.user_row_id))
    // (Its turn may be over already.)
    if (hiding.has(id)) {
      hiding.set(id, { submission: res?.submission_id || undefined, row: res?.user_row_id ?? undefined })
      if (res?.user_row_id != null) startedHere.add(id)
    }
    return true
  } catch {
    hiding.delete(id)
    patch(id, () => ({ status: 'idle' }))
    return false
  }
}

/**
 * The same to a chat that may not be open here: it's opened for it, as it is to be looked at. (Where the
 * dashboard keeps the chats, a page on one answers for what its agent asks there, so it has to know the chat.)
 */
export async function sendHiddenTo(id: string, profile: string, text: string, speaker?: Speaker) {
  if (getChat(id)?.ready) return sendHidden(id, text)
  await openChat(id, profile, speaker)
  try {
    return await sendHidden(id, text)
  } finally {
    // (Unless someone's looking at it by now.)
    if (!location.pathname.endsWith(`/${id}`)) leaveChat(id)
  }
}

/** Words sent after Stop wait only on the reply being stopped, even across a reconnect. */
const stoppingReply = new Map<string, Set<() => void>>()
/** Chats whose Stop was cut off with the connection, their reply still going for all anyone knows. */
const unheard = new Set<string>()

function finishStop(id: string) {
  stoppingReply.get(id)?.forEach((resume) => resume())
  stoppingReply.delete(id)
  unheard.delete(id)
}

/** How many times each chat has been stopped here: a message still on its way out goes by it. */
const stops = new Map<string, number>()

export async function stop(id: string) {
  stops.set(id, (stops.get(id) ?? 0) + 1)
  // A yes that hasn't got there isn't meant any more.
  told.delete(id)
  if (isBusy(getChat(id)) && !stoppingReply.has(id)) stoppingReply.set(id, new Set())
  const stopping = stoppingReply.get(id)
  const res = await onChat<{ status?: string }>(id, 'session.interrupt').catch(() => null)
  if (!stopping || stoppingReply.get(id) !== stopping) return
  if (!res) unheard.add(id)
  // If the end was missed, an idle snapshot can confirm it too.
  if (!res || res.status === 'not_interrupted') reattach(id)
}

/** Call back a helper the agent sent off; the rest of the reply carries on. */
export async function stopHelper(id: string, subagentId: string) {
  const line = (text?: string) =>
    patch(id, (c) => ({
      items: c.items.map((i) => (i.kind === 'helper' && i.subagentId === subagentId && i.status === 'running' ? { ...i, line: text } : i)),
    }))
  line('Stopping')
  let res: { found?: boolean } | undefined
  try {
    res = await onChat<{ found?: boolean }>(id, 'subagent.interrupt', { subagent_id: subagentId })
  } catch (e) {
    line(undefined)
    throw e
  }
  // Hermes doesn't have it at work: done, maybe, its report still on its way. It's as Hermes says now.
  if (res?.found === false) {
    line(undefined)
    void askAfterHelpers(id)
  }
}

// ── Still running ───────────────────────────────────────────────────────────

/**
 * Ask Hermes what this chat's agent has left running. Only a chat Hermes has
 * live is asked (the one on screen is): a chat isn't brought back for this.
 */
async function readRunning(id: string) {
  const runtimeId = getChat(id)?.runtimeId
  if (!runtimeId) return
  const valid = stillHere(id)
  let running: Running | undefined
  try {
    const res = await rpc<{ processes?: Kept[] }>('process.list', { session_id: runtimeId }, undefined, hermesOfChat(id))
    running = stillRunning(res.processes, Date.now())
  } catch (e) {
    // A blip leaves what was last known. A Hermes that let the chat go has nothing to say.
    if ((e as { code?: number } | null)?.code !== 4001) return
  }
  if (!valid()) return
  patch(id, (c) => {
    if (c.runtimeId !== runtimeId) return
    if (!running) return c.running || c.stopping ? { running: undefined, stopping: false } : undefined
    return sameRunning(c.running, running) ? undefined : { running }
  })
}

/**
 * Keep what's still running in a chat current while it's on screen: read when
 * the chat opens and each time a reply ends, and looked at again every few
 * seconds while something is going, so it's gone soon after it finishes.
 */
export function watchRunning(id: string) {
  const read = () => void readRunning(id)
  const seen = (c?: Chat) => `${c?.runtimeId ?? ''}|${c?.turns ?? 0}|${c && isBusy(c) ? 1 : 0}`
  let last = seen(getChat(id))
  const offChats = useChats.subscribe(({ chats }) => {
    const now = seen(chats[id])
    if (now === last) return
    last = now
    read()
  })
  const visible = () => document.visibilityState === 'visible' && read()
  document.addEventListener('visibilitychange', visible)
  const timer = setInterval(() => document.visibilityState === 'visible' && getChat(id)?.running && read(), 4000)
  read()
  return () => {
    offChats()
    document.removeEventListener('visibilitychange', visible)
    clearInterval(timer)
  }
}

/** Stop what the agent left running in this chat: each command, one by one, and no other chat's. */
export async function stopRunning(id: string) {
  const ids = getChat(id)?.running?.ids ?? []
  if (!ids.length) return
  patch(id, () => ({ stopping: true }))
  try {
    await Promise.all(
      ids.map(async (process_id) => {
        const res = await onChat<{ status?: string }>(id, 'process.kill', { process_id }).catch((e) => {
          // Finished on its own in the meantime: that's stopped too.
          if ((e as { code?: number } | null)?.code === 4044) return { status: 'not_found' }
          throw e
        })
        if (res.status === 'error') throw new Error('Could not stop it')
      }),
    )
  } catch (e) {
    patch(id, () => ({ stopping: false }))
    throw e
  } finally {
    await readRunning(id)
  }
}

/**
 * Tapback on a message, or take yours back (the same emoji again). It shows at
 * once; Hermes keeps it with the message, so it's there after a reload.
 */
export async function react(id: string, itemId: string, emoji: string) {
  const chat = getChat(id)
  const item = chat?.items.find((i) => i.id === itemId)
  if (!chat || (item?.kind !== 'user' && item?.kind !== 'assistant')) return
  // Not saved yet: Hermes can still find it as the newest of its kind.
  const newest = chat.items.findLast((i) => i.kind === item.kind) === item
  if (item.rowId == null && !newest) throw new Error('That message can’t take a reaction yet.')
  const set = (next: { rowId?: number; reactions?: Reaction[] }) =>
    patch(id, (c) => ({
      items: c.items.map((i): ChatItem => (i.id === itemId && (i.kind === 'user' || i.kind === 'assistant') ? { ...i, ...next } : i)),
    }))
  const before = item.reactions
  set({ reactions: toggled(before, emoji) })
  try {
    const res = await onChat<{ row_id: number; reactions?: unknown }>(id, 'message.react', {
      ...(item.rowId != null ? { row_id: item.rowId } : { newest_role: item.kind }),
      emoji,
    })
    set({ rowId: res.row_id, reactions: reactionsOf(res.reactions) })
  } catch (e) {
    set({ reactions: before })
    throw e
  }
}

/** Send your last message again when Hermes never got it whole: what's missing goes, and nothing twice. */
async function retry(id: string) {
  const chat = getChat(id)
  const lastUser = chat?.items.findLast((i) => i.kind === 'user')
  if (!chat || !lastUser || lastUser.kind !== 'user') return
  // If the reply failed before we heard back about a correction, retry the
  // check for its row. A fresh submission could ask the same thing twice.
  if (lastUser.checkingAfter != null) return fillGap(id, gaps.get(id) ?? newestHere(id))
  asked.set(id, Date.now())
  const status = useConnection.getState(hermesOf(chat.profile)).state === 'open' ? 'thinking' : 'idle'
  patch(id, (c) => ({ items: c.items.filter((i) => i.kind !== 'error'), status }))
  if (unsent.has(lastUser.id)) {
    patch(id, (c) => ({ items: c.items.map((i) => (i.id === lastUser.id ? { ...i, pending: true } : i)) }))
    return deliver(id, lastUser.id)
  }
  const text = prompts.get(lastUser.id) ?? lastUser.text
  const went = turnsAt(id)
  try {
    taking(id, lastUser.id, await onChat<SubmitResult>(id, 'prompt.submit', { ...toSend(text), profile: chat.profile, queued: true }), went)
    company.taken(chat)
  } catch (e) {
    patch(id, (c) => ({
      status: 'error',
      items: [...c.items, { kind: 'error', id: uid('e'), message: errorText(e), retryable: true }],
    }))
  }
}

export async function setChatModel(id: string, model: string, provider: string) {
  const was = getChat(id)
  // The check moves the moment you pick; it moves back if Hermes says no.
  patch(id, () => ({ model, provider }))
  try {
    const params = { key: 'model', value: `${model} --provider ${provider} --session` }
    const res = await onChat<{ confirm_required?: boolean }>(id, 'config.set', params)
    // Picking it in the sheet was the confirmation.
    if (res.confirm_required) await onChat(id, 'config.set', { ...params, confirm_expensive_model: true })
  } catch (e) {
    patch(id, (c) => (c.model === model ? { model: was?.model, provider: was?.provider } : undefined))
    throw e
  }
  savePick(id, { model, provider })
  // Switching models resets thinking to the agent's default; keep the choice
  // (read now, in case it changed while the switch was in flight).
  const reasoning = getChat(id)?.reasoning
  if (reasoning) await onChat(id, 'config.set', { key: 'reasoning', value: reasoning }).catch(() => {})
}

/**
 * Let the agent go ahead in this chat without asking for your OK, or have it
 * ask again. Hermes keeps it with the chat, so it holds on every device and
 * after a restart. Throws (with the chat as it was) if Hermes didn't take it,
 * or asking stayed off anyway: off for all of Hermes, the chat's switch isn't what decides.
 */
export async function setChatUnasked(id: string, on: boolean) {
  const was = getChat(id)?.unasked
  patch(id, () => ({ unasked: on ? 'chat' : false }))
  try {
    const res = await onChat<{ value?: string }>(id, 'config.set', { key: 'yolo', value: on ? 'on' : 'off', scope: 'session' })
    if ((res.value === '1') !== on) throw new Error('Hermes kept it as it was')
    // What Hermes said since is what holds (its `session.info` follows the switch).
    if (!on && getChat(id)?.unasked) throw new Error('Asking is off for every chat')
  } catch (e) {
    patch(id, (c) => (c.unasked === (on ? 'chat' : false) ? { unasked: was } : undefined))
    throw e
  }
}

export async function setChatReasoning(id: string, value: string, remember = true) {
  await onChat(id, 'config.set', { key: 'reasoning', value })
  patch(id, () => ({ reasoning: value }))
  savePick(id, { reasoning: remember ? value : undefined })
}

/** Back to the agent's own default thinking level (a live chat has no "unset"). */
export async function resetChatReasoning(id: string) {
  const chat = getChat(id)
  if (!chat) return
  const { value } = await rpc<{ value: string }>('config.get', { profile: chat.profile, key: 'reasoning' })
  await setChatReasoning(id, value, false)
}

export async function renameChat(id: string, title: string) {
  await updateChat(id, getChat(id)?.profile ?? mainOn(homeOf(id)), { title })
}

/** What Murmur and Hermes Desktop both keep on a stored chat. */
export type ChatChange = { title?: string; archived?: boolean; pinned?: boolean }

/**
 * Renames, archives or pins a stored chat, open here or not, the way Hermes
 * Desktop does, so the two always agree. An agent's chats each have their own
 * name: a title another one has is refused (see `titleTaken`).
 */
export async function updateChat(id: string, profile: string, change: ChatChange) {
  const { title } = change
  const valid = stillOn(hermesOf(profile))
  try {
    await patchSession(id, profile, change, 'edit')
  } catch (e) {
    if (title !== undefined && (saysTitleTaken(e) || (await titleHolder(id, profile, title)))) throw new TitleTaken()
    throw e
  }
  if (valid() && title !== undefined) {
    showChatTitle(id, profile, title)
    tellTabs(profile, { kind: 'renamed', id, title })
  }
}

/** A name confirmed here, in another tab or by a fresh list. */
export function showChatTitle(id: string, profile: string, title: string) {
  patch(id, (c) => (c.profile === profile && c.title !== title ? { title } : undefined))
}

class TitleTaken extends Error {}

/** Hermes refused a title because another of the agent's chats has it. */
export const titleTaken = (e: unknown) => e instanceof TitleTaken

/** A Hermes whose gateway isn't running refuses a taken title in so many words. */
const saysTitleTaken = (e: unknown) => e instanceof HermesError && e.status === 400 && /already in use/i.test(e.message)

/**
 * One whose gateway is running refuses it with a bare 409 `request_failed`,
 * so, like Hermes's own CLI, this asks whether another of the agent's chats,
 * archived ones too, already has it.
 */
async function titleHolder(id: string, profile: string, title: string) {
  type Page = { sessions?: { id: string; title?: string | null }[]; total?: number }
  for (let offset = 0; offset < 1000; offset += 100) {
    const page = await api
      .get<Page>(`/api/sessions?profile=${encodeURIComponent(profile)}&archived=include&limit=100&offset=${offset}`)
      .catch(() => null)
    const rows = page?.sessions ?? []
    const holder = rows.find((r) => r.title === title && r.id !== id)
    if (holder) return holder.id
    if (rows.length < 100 || offset + 100 >= (page?.total ?? 0)) return null
  }
  return null
}

/** Tells Hermes you've read a stored chat: the mark every device, and Hermes Desktop, goes by (state/seen.ts). */
export function clearUnread(id: string, profile: string) {
  return patchSession(id, profile, { unread: false }, 'read')
}

/**
 * A change to a stored chat's row. It carries the chat's revision, and an id
 * of its own so a retry can't apply it twice: Hermes takes none without them.
 */
async function patchSession(id: string, profile: string, change: ChatChange & { unread?: boolean } | ReturnType<typeof membership>, tag: string) {
  const path = `/api/sessions/${encodeURIComponent(id)}`
  const hermes = hermesOf(profile)
  const target = atAddress(hermes)
  const valid = stillOn(hermes)
  const { runtime_revision } = await api.get<{ runtime_revision: number }>(
    `${path}/mutation-snapshot?profile=${encodeURIComponent(profile)}`,
    target,
  )
  if (!valid()) throw new Error('The server changed.')
  await api.patch(path, {
    ...change,
    profile,
    request_id: `${tag}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    expected_revision: runtime_revision,
  }, target)
}

/**
 * Puts a stored chat in a project, or in none, with the folder it works in from now on. Hermes
 * won't in the middle of a reply (4009): the chat then stays where it was.
 */
export async function placeChat(id: string, profile: string, project: string | null, cwd: string) {
  const hermes = hermesOf(profile)
  const wire = await wireOf(hermes)
  if (wire) {
    // (Hermes changes a chat it has open. One that isn't on screen here is opened for it.)
    await rpc('session.resume', { session_id: id, profile, omit_messages: true }, undefined, hermes)
    await wire.place(id, project, cwd)
  } else await placeHere(id, profile, project, cwd, hermes)
  chatPlaced(id, { project: project ?? '', cwd })
}

/** Where the dashboard keeps it: as it stands if someone has it open, and as it's stored if nobody does. */
async function placeHere(id: string, profile: string, project: string | null, cwd: string, hermes: string | null) {
  const { sessions } = await rpc<{ sessions: { id: string; session_key?: string }[] }>('session.active_list', { profile }, undefined, hermes)
  const open = sessions.find((s) => s.session_key === id)
  if (open) await rpc('session.cwd.set', { session_id: open.id, cwd }, undefined, hermes)
  else await rpc('session.workspace.move', { session_key: id, profile, cwd }, undefined, hermes)
  await patchSession(id, profile, membership(project), 'place')
}

/** Delete a stored chat, whether or not it is open here. */
export async function deleteChat(id: string, profile = getChat(id)?.profile ?? mainOn(homeOf(id))) {
  const hermes = hermesOf(profile)
  const valid = stillOn(hermes)
  const call: typeof rpc = (method, params) => {
    if (!valid()) throw new Error('The server changed.')
    return rpc(method, params, undefined, hermes, valid)
  }
  const close = (runtimeId: string) => call('session.close', { session_id: runtimeId }).catch(() => {})
  const chat = getChat(id)
  if (await wireOf(hermes)) {
    await deleteOnGateway(id, profile, call)
  } else {
    if (chat?.profile === profile && chat.runtimeId) {
      await close(chat.runtimeId)
      if (valid()) runtimeToStored.delete(runtimeKey(chat.runtimeId, hermes))
    }
    await deleteHere(id, profile, call, close)
  }
  if (!valid()) throw new Error('The server changed.')
  // The pictures of its agent's browser go with it, and what Murmur's server kept as the last thing said in it.
  void forgetFrames(id, hermes)
  chatGone(id, profile, true)
  tellTabs(profile, { kind: 'deleted', id })
}

/** A deletion confirmed here, by a change elsewhere, or by opening a chat that's gone. */
export function chatGone(id: string, profile: string, here = false) {
  if (!stillOn(hermesOf(profile))()) return
  forgetSaid(profile, id, here)
  if (getChat(id)?.profile !== profile) return
  forget(id)
  useChats.setState((s) => {
    const chats = { ...s.chats }
    delete chats[id]
    return { chats }
  })
}

/** Where the gateway keeps it: deleted as it stands, every device's view of it with it. A reply under way is stopped first. */
async function deleteOnGateway(id: string, profile: string, call: typeof rpc) {
  for (let tries = 0; ; tries++) {
    try {
      await call('session.delete', { session_id: id, profile })
      break
    } catch (e) {
      if ((e as { code?: number }).code !== 4009 || tries >= 6) throw e
      await call('session.interrupt', { session_id: id, profile }).catch(() => {})
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
}

async function deleteHere(id: string, profile: string, call: typeof rpc, close: (runtimeId: string) => Promise<unknown>) {
  try {
    await call('session.delete', { session_id: id, profile })
  } catch (e) {
    // Live somewhere else (another tab, a reply still running): close it there first.
    if ((e as { code?: number }).code !== 4023) throw e
    const live = await call<{ sessions: { id: string; session_key?: string }[] }>('session.active_list', { profile })
    const match = live.sessions.find((s) => s.session_key === id)
    if (match) await close(match.id)
    await call('session.delete', { session_id: id, profile })
  }
}

/** Retire the open copy. Its owner clears storage on the server the chat came from. */
function forget(id: string) {
  copies.delete(id)
  clearTimeout(retries.get(id))
  retries.delete(id)
  reading.delete(id)
  asking.delete(id)
  finishStop(id)
  told.delete(id)
  const live = getChat(id)?.runtimeId
  if (live) runtimeToStored.delete(runtimeKey(live, hermesOfChat(id)))
  untold.delete(id)
  begunElsewhere.delete(id)
  splitTurns.delete(id)
  runningCalls.delete(id)
  turnBegan.delete(id)
  startedHere.delete(id)
  lastSeen.delete(id)
  absent.delete(id)
  opening.delete(id)
  resuming.delete(id)
  unread.get(id)?.()
  for (const item of getChat(id)?.items ?? []) {
    if (isAsking(item)) requests.delete(requestKey(id, item.requestId))
    if (item.kind !== 'user' && item.kind !== 'next') continue
    spokenNext.delete(item.id)
    prompts.delete(item.id)
    unsent.delete(item.id)
    onceSaved(item.id)
  }
  for (const kept of [newest, gaps, coming, joined, ends, hiddenRows, queuedRows, hiding]) kept.delete(id)
  joining.delete(id)
  pictures.get(id)?.forEach((url) => URL.revokeObjectURL(url))
  pictures.delete(id)
  pendingReasoning.delete(id)
  asked.delete(id)
  viewing.delete(id)
  replying.delete(id)
  reach.delete(id)
}

// A restored page can still be waiting on history when the address changes.
onForgetKeptFor((hermes) => forgetChats((agent) => hermesOf(agent) === hermes))

export function forgetChats(matches: (agent: string) => boolean) {
  const ids = new Set<string>()
  const chats = { ...useChats.getState().chats }
  for (const chat of Object.values(chats)) {
    if (!matches(chat.profile)) continue
    ids.add(chat.id)
    forget(chat.id)
    delete chats[chat.id]
  }
  useChats.setState({ chats })
  return ids
}

// ── Approvals and questions ─────────────────────────────────────────────────

// A local press can show the choice straight away. A phone needs to know
// what Hermes accepted, even if the page's connection went away meanwhile.
async function answerFromCall(tag: string, hermes: string, key: string, choice: 'once' | 'deny') {
  try {
    const response = await fetch('/murmur/notifications/answers', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tag, hermes, key, choice }),
    })
    const { result, live } = await response.json()
    const update = live ? { live } : {}
    if (response.ok && result === 'accepted') return { result: 'accepted', ...update } as const
    if ((response.ok || response.status === 422) && result === 'stale') return { result: 'stale', ...update } as const
    return { result: 'unreachable', ...update } as const
  } catch {
    // Losing the response doesn't tell us whether Hermes heard. Never retry here.
  }
  return { result: 'unreachable' } as const
}

/** What a request asks: the same each time it's handed over, unless something about it changed. */
const askOf = (id: string, req: ServerRequest) => askKey({ hermes: hermesOfChat(id) ?? '', chat: id }, req.id, req.params, req.method)

/** Answer a request, and hold on to the answer for if it doesn't get there (onServerRequest). */
function tell(id: string, req: ServerRequest | undefined, result: Record<string, unknown>) {
  if (!req) return
  req.respond(result)
  told.set(id, (told.get(id) ?? new Map()).set(req.id, { ask: askOf(id, req), result }))
}

// A settlement can arrive before or after the answer's own response.
// Other cards in the same turn still need the person, in either order.
const stillWaiting = (chat: Chat, requestId: string) =>
  chat.items.some((i) => isAsking(i) && i.requestId !== requestId)

function approvalFor(id: string, requestId: string, choice: ApprovalChoice, key?: string) {
  const chat = getChat(id)
  const req = requests.get(requestKey(id, requestId))
  const card = chat?.items.find((i) => i.kind === 'approval' && i.requestId === requestId && i.status === 'pending')
  if (!chat || !cardOwner(chat.profile) || !req || req.method !== 'approval' || card?.kind !== 'approval' || !card.choices.includes(choice)) return
  const params = req.params as Record<string, unknown>
  const hermes = hermesOfChat(id)
  if (params.session_id !== chat.runtimeId || (req.hermes && req.hermes !== hermes)) return
  if (params.gateway && !Number.isSafeInteger(params.execution_generation)) return
  if (Array.isArray(params.choices) && !params.choices.includes(choice)) return
  const current = liveAsk(req.id, req.method, params, { hermes: hermes ?? '', chat: id })
  if (current?.key !== card.ask?.key || (key !== undefined && key !== current?.key)) return
  return { chat, req, hermes, current, card }
}

export function canStopAsking(id: string, requestId: string, key?: string) {
  return !!key && !!approvalFor(id, requestId, 'once', key)
}

/** `kept`: with a yes to a card for several routines, which of them, by their place on it (all of them, unless said). */
export function answerApproval(id: string, requestId: string, choice: ApprovalChoice, key?: string, phone?: Selection, kept?: number[]) {
  const approval = approvalFor(id, requestId, choice, phone?.card ?? key)
  if (!approval) return
  const { chat, req, hermes, current, card } = approval
  // Hermes takes a yes to several routines only with which ones.
  const several = card.routine?.kind === 'new' && card.routine.pick && choice !== 'deny' ? (kept ?? card.routine.routines.map((_, i) => i)) : undefined
  const record = () => {
    if (requests.get(requestKey(id, requestId)) !== req) return
    rememberApproval(id, requestId, req.params.execution_generation)
    requests.delete(requestKey(id, requestId))
    answerSuggested(id, getChat(id)?.items ?? [], card.routine)
    patch(id, (c) => ({
      items: c.items.map((i) =>
        i.kind === 'approval' && i.requestId === requestId && i.status === 'pending'
          ? { ...i, status: choice === 'deny' ? 'denied' : 'approved', choice, ...(several && { kept: several }) }
          : i,
      ),
      status: stillWaiting(c, requestId) ? 'waiting' : 'working',
    }))
  }
  if (phone) {
    const ask = phone.live.detail?.ask
    if (!hermes || !key || chat.status !== 'waiting' || (choice !== 'once' && choice !== 'deny') ||
      phone.hermes !== hermes || phone.tag !== chatTag(id) || phone.live.state !== 'asking' || !(phone.live.rev > 0) ||
      ask?.key !== key || (phone.card ?? key) !== current?.key || !ask.answers?.includes(choice)) return
    return answerFromCall(chatTag(id), hermes, key, choice).then((result) => {
      if (result.result === 'accepted') record()
      return result
    })
  }
  tell(id, req, { choice, ...(several && { include: keeping(several) }) })
  record()
}

export function answerQuestion(id: string, requestId: string, answers: Record<string, string>) {
  tell(id, requests.get(requestKey(id, requestId)), { answers })
  requests.delete(requestKey(id, requestId))
  patch(id, (c) => ({
    items: c.items.map((i) =>
      i.kind === 'clarify' && i.requestId === requestId ? { ...i, status: 'answered', answers } : i,
    ),
    status: stillWaiting(c, requestId) ? 'waiting' : 'working',
  }))
}

type Question = Extract<ChatItem, { kind: 'clarify' }>

/** The question the agent is waiting on in a chat, if any. */
const waitingOn = (c?: Chat) => c?.items.findLast((i): i is Question => i.kind === 'clarify' && i.status === 'pending')

/** Chats whose reply is being stopped for a message written instead of an answer: no "Stopped" for it. */
const replying = new Set<string>()

/**
 * A message written instead of answering the agent's question answers it: the card says so (the
 * message itself is right under it), the agent stops waiting, and the message goes in once the
 * reply has stopped.
 */
async function replyInstead(id: string, question: Question) {
  const valid = stillHere(id)
  told.delete(id)
  requests.delete(requestKey(id, question.requestId))
  patch(id, (c) => ({ items: c.items.map((i) => (i === question ? { ...i, status: 'answered', answers: {} } : i)) }))
  replying.add(id)
  try {
    await untilThere(hermesOfChat(id), () => onChat(id, 'session.interrupt')).catch(() => {})
    if (valid()) await until(id, (c) => !valid() || !isBusy(c), 8000)
  } finally {
    if (valid()) replying.delete(id)
  }
  if (!valid()) return
  // Thinking about the message from here, as any message sent to an idle chat is.
  patch(id, () => ({ status: 'thinking' }))
}

/** Resolves once `ready` holds for the chat, or after `ms` either way. */
function until(id: string, ready: (c: Chat) => boolean, ms: number) {
  return new Promise<void>((resolve) => {
    const check = () => {
      const c = getChat(id)
      if (c && !ready(c)) return
      stopWatching()
      clearTimeout(timer)
      resolve()
    }
    const stopWatching = useChats.subscribe(check)
    const timer = setTimeout(() => (stopWatching(), resolve()), ms)
    check()
  })
}

/** `send` again while Hermes is still wrapping up a stopped reply (it's busy for a moment), for up to 5s. */
async function whileSettling<T>(send: () => Promise<T>): Promise<T> {
  for (let tries = 0; ; tries++) {
    try {
      return await send()
    } catch (e) {
      if ((e as { code?: number }).code !== 4009 || tries >= 10) throw e
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
}

/**
 * A login, a code or a key, answered in a masked field. The value goes
 * straight back on the socket, and is held only until its reply is over
 * (`told`): it's never put in the store, so it can't reach the transcript, a
 * notification or a reload. An empty value is "not now".
 */
export function answerSecret(id: string, requestId: string, value: string) {
  tell(id, requests.get(requestKey(id, requestId)), { value })
  requests.delete(requestKey(id, requestId))
  patch(id, (c) => ({
    items: c.items.map((i) =>
      i.kind === 'secret' && i.requestId === requestId ? { ...i, status: value ? 'sent' : 'skipped' } : i,
    ),
    status: stillWaiting(c, requestId) ? 'waiting' : 'working',
  }))
}

// ── Cards answered on another device ────────────────────────────────────────

/** One of Hermes's own lists of what a chat waits on: a card, by its request. */
type OpenRequest = { id?: unknown }

/** The cards waiting for you in a chat, by request. */
const cardsUp = (chat: Chat) => new Set(chat.items.filter(isAsking).map((i) => i.requestId))

/**
 * What's here without the cards answered on another device: the ones that were `up` as Hermes was asked what the
 * chat waits on, and aren't in its answer. (One that came since may only be too new for it.) What the agent does
 * next shows what was said.
 */
function stillAsked(id: string, items: ChatItem[], up: Set<string>, open: OpenRequest[] = []) {
  const waiting = new Set(open.map((r) => r.id))
  return items.filter((i) => {
    if (!isAsking(i) || !up.has(i.requestId) || waiting.has(i.requestId)) return true
    const key = requestKey(id, i.requestId)
    if (i.kind === 'approval') rememberApproval(id, i.requestId, requests.get(key)?.params.execution_generation)
    requests.delete(key)
    return false
  })
}

/**
 * Where the dashboard keeps the chats, nothing tells a page that another one answered a card it shows too, so what
 * the chat still waits on is asked: as a step or the reply ends, and as the chats under way are listed
 * (state/status.ts), if more cards are up than the list `accounts` for. (A gateway tells every page itself.)
 */
export async function checkCards(id: string, accounts = 0) {
  const chat = getChat(id)
  const up = chat && cardsUp(chat)
  const hermes = hermesOfChat(id)
  if (!up || up.size <= accounts || !chat.runtimeId || joining.has(id) || chatModel(hermes) !== 'legacy') return
  const valid = stillHere(id, hermes)
  const { open_requests: open } = await rpc<{ open_requests?: OpenRequest[] }>(
    'session.events.since',
    { session_id: chat.runtimeId, last_seen: Number.MAX_SAFE_INTEGER },
    undefined,
    hermes,
    valid,
  ).catch(() => ({ open_requests: undefined }))
  if (!open || !valid() || getChat(id)?.runtimeId !== chat.runtimeId) return
  patch(id, (c) => {
    const items = stillAsked(id, c.items, up, open)
    if (items.length === c.items.length) return
    return { items, status: c.status === 'waiting' && !hasPending(items) ? 'working' : c.status }
  })
}

const trimmed = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

// A settlement can arrive before the replay it closes. Bind an
// unnumbered settlement to the first generation we can identify.
const settledApprovals = new Map<string, Set<unknown>>()
const approvalScope = (id: string, request: string) => JSON.stringify([hermesOfChat(id), id, request])

function rememberApproval(id: string, request: string, generation: unknown) {
  const scope = approvalScope(id, request)
  const closed = settledApprovals.get(scope) ?? new Set()
  closed.add(generation)
  settledApprovals.set(scope, closed)
}

function onServerRequest(req: ServerRequest) {
  const params = req.params as Record<string, unknown>
  const secret = SECRET_ASKS[req.method]
  if (req.method !== 'approval' && req.method !== 'clarify' && !secret) return false
  const runtimeId = String(params.session_id ?? '')
  const key = runtimeKey(runtimeId, req.hermes)
  const id = runtimeToStored.get(key)
  // Only re-deliveries wait, and what's asked in a turn heard from its start:
  // any other live request for an id we don't know is someone else's (a group
  // member's), so let the next handler have it.
  if (!id && attaching && req.replayed) {
    parked.set(key, [...(parked.get(key) ?? []), req])
    return true
  }
  if (!id) return heardEarly(key, req)
  const hermes = hermesOfChat(id)
  if (req.hermes && req.hermes !== hermes) return false
  // Answered here, and asked again: the answer didn't get there. It goes again.
  const answer = told.get(id)?.get(req.id)
  if (answer?.ask === askOf(id, req)) {
    req.respond(answer.result)
    return true
  }
  if (req.method === 'approval') {
    const closed = settledApprovals.get(approvalScope(id, req.id))
    if (closed?.delete(undefined)) closed.add(params.execution_generation)
    if (closed?.has(params.execution_generation)) return true
  }
  // A replay may change the turn, the action or the choices. Replace an
  // open approval together with its responder, in its original place.
  const shown = getChat(id)?.items.find(
    (i) => (i.kind === 'approval' || i.kind === 'clarify' || i.kind === 'secret') && i.requestId === req.id,
  )
  if (shown && !isAsking(shown)) return true
  if (shown && shown.kind !== (secret ? 'secret' : req.method)) return false
  // One this page saw asked stays so when it's handed over again (a reconnect).
  const before = requests.get(requestKey(id, req.id))
  const replayed = req.replayed && !(before && !before.replayed && before.params.command === params.command)
  requests.set(requestKey(id, req.id), { ...req, replayed })
  if (shown && secret) return true
  const speaker = getChat(id)?.speaker
  const question = req.method !== 'approval' ? liveAsk(req.id, req.method, params, { hermes: hermes ?? '', chat: id }) : undefined
  let card: ChatItem
  if (secret) {
    const meta = (params.metadata ?? {}) as Record<string, unknown>
    card = {
      kind: 'secret',
      id: uid('s'),
      requestId: req.id,
      ask: secret, question,
      site: trimmed(params.site),
      prompt: trimmed(secret === 'code' ? params.hint : params.prompt),
      skill: trimmed(meta.skill_name),
      help: trimmed(meta.help),
      status: 'pending',
      speaker,
    }
  } else if (req.method === 'approval') {
    const command = typeof params.command === 'string' ? params.command : undefined
    const text = approvalText({
      who: speaker?.name,
      command,
      description: typeof params.description === 'string' ? params.description : '',
      choices: Array.isArray(params.choices) ? (params.choices as ApprovalChoice[]) : undefined,
      // The gateway's extra fields identify a decision privately. Keep
      // the same page and spoken words as its original projection.
      patternKeys: params.gateway ? [] : Array.isArray(params.pattern_keys)
        ? params.pattern_keys.map(String)
        : typeof params.pattern_key === 'string'
          ? [params.pattern_key]
          : [],
      calls: replayed ? [] : underWay(id, getChat(id)?.items),
      payment: params.payment,
      jobs: params.jobs,
      fileDiff: params.file_diff,
    })
    card = {
      kind: 'approval',
      id: shown?.id ?? uid('ap'),
      requestId: req.id,
      ...(typeof params.request_id === 'string' && params.request_id && { approvalId: params.request_id }),
      ...text,
      choices: params.gateway && !Number.isSafeInteger(params.execution_generation) ? [] :
        text.choices.filter((choice) => !Array.isArray(params.choices) || params.choices.includes(choice)),
      ask: pageAsk(req.id, params, { hermes: hermes ?? '', chat: id, version: hermes ? hermesVersion(hermes) : undefined }),
      status: 'pending',
      speaker,
    }
  } else {
    const raw = Array.isArray(params.questions)
      ? (params.questions as Record<string, unknown>[])
      : [{ qid: 'q0', question: params.question, choices: params.choices, multi_select: params.multi_select }]
    const questions: ClarifyQuestion[] = raw.map((q, i) => ({
      qid: String(q.qid ?? `q${i}`),
      question: String(q.question ?? ''),
      choices: Array.isArray(q.choices) ? q.choices.map(String) : undefined,
      multi: Boolean(q.multi_select),
    }))
    if (shown?.kind === 'clarify' && question && question.key === shown.question?.key) return true
    card = { kind: 'clarify', id: uid('q'), requestId: req.id, question, questions, status: 'pending', speaker }
  }
  // Handed over again with nothing about it changed (Hermes does whenever it's asked what's still open): it stays as it is.
  if (shown && JSON.stringify(shown) === JSON.stringify(card)) return true
  // Routines are suggested under the whole reply, which holds only for your answer.
  const said = (c: Chat) => (card.kind === 'approval' && underReply(card) ? sealAssistant(c.items) : c.items)
  patch(id, (c) => ({
    status: 'waiting',
    items: shown ? c.items.map((i) => i === shown ? card : i) : [...said(c), card],
  }))
  return true
}

/** The chat's tool calls under way: those heard to start, and those from before a reload. */
function underWay(id: string, items: ChatItem[] = []): ToolCall[] {
  const calls = runningCalls.get(id)
  const before = items.flatMap((i) =>
    i.kind === 'tool' && i.status === 'running' && i.callId && !calls?.has(i.callId) ? [{ name: i.name, args: given.get(i.id) }] : [],
  )
  return [...(calls?.values() ?? []), ...before]
}

/** What one of a chat's tool calls was given: heard as it started, or read from the chat's history while it's still under way. */
export function callGiven(id: string, callId: string) {
  const heard = runningCalls.get(id)?.get(callId)
  if (heard) return givenIn(viaToolCall(heard.name, heard.args)[0].args)
  const step = getChat(id)?.items.find((i) => i.kind === 'tool' && i.callId === callId)
  return step && given.get(step.id)
}

/**
 * The cards about tool calls, now that one has started, or some are `over`. A card says what its call was
 * given, as far as it's certain which that is. (Handed over as this page got back on, its call may be one
 * whose start was missed: then it's only what Hermes says.) It goes once its call is over: answered
 * somewhere else (another window, Telegram), the step says how it went. But one that can be about a call
 * still under way stays, as it may be waiting for you.
 */
function asksAfter(id: string, items: ChatItem[], over: ToolCall[] = []) {
  const calls = underWay(id, items)
  return items.flatMap((i): ChatItem[] => {
    if (i.kind !== 'approval' || i.status !== 'pending' || !i.tool) return [i]
    const { tool, requestId } = i
    const ask = requests.get(requestKey(id, requestId))
    const command = typeof ask?.params.command === 'string' ? ask.params.command : undefined
    const about = (call: ToolCall) => canBeAbout(call, tool, command)
    if (over.some(about) && !calls.some(about)) {
      requests.delete(requestKey(id, requestId))
      return []
    }
    return [toolAsked(command) ? { ...i, ...askedWith(command, ask?.replayed ? [] : calls) } : i]
  })
}

/** The turn is over, and its calls with it: their steps are done, and their cards go. (A helper's in the background stay.) */
function callsOver(id: string, items: ChatItem[], endedAt?: number) {
  const over = underWay(id, items)
  runningCalls.delete(id)
  for (const i of items) given.delete(i.id)
  return asksAfter(id, stepsDone(items, endedAt), over)
}

const stepsDone = (items: ChatItem[], endedAt?: number) =>
  items.map((i): ChatItem => (i.kind === 'tool' && i.status === 'running' ? { ...i, status: 'done', endedAt } : i))

// ── The event stream ────────────────────────────────────────────────────────

type P = Record<string, unknown>

const waitingOnLimit = (i: ChatItem): i is Extract<ChatItem, { kind: 'tool' }> =>
  i.kind === 'tool' && i.name === LIMIT_WAIT && i.status === 'running'
const gettingReady = (i: ChatItem): i is Extract<ChatItem, { kind: 'tool' }> =>
  i.kind === 'tool' && i.name === LOCAL_WAIT && i.status === 'running'
/** What says the reply is moving again, or has stopped. */
const ENDS_LIMIT_WAIT = new Set<string>(['message.delta', 'message.complete', 'reasoning.delta', 'reasoning.available', 'tool.generating', 'tool.start', 'error'])

/** The reply with a step for what Hermes waits on before it can answer. */
const waitStep = (c: Chat, name: string, label: string, detail: string | undefined): ChatItem[] => [
  ...closeThinking(sealAssistant(c.items)),
  { kind: 'tool', id: uid('w'), name, label, detail, status: 'running', startedAt: Date.now(), speaker: c.speaker },
]
/** The agent's first words, by which Hermes has saved the message it's answering. */
const ANSWERING = new Set<string>(['message.delta', 'reasoning.delta', 'tool.generating', 'tool.start'])

// Only the words of an existing block are changing. The screen can keep its
// rows, folds and controls while the turn itself follows the growing item.
type Words = Extract<ChatItem, { kind: 'assistant' | 'thinking' }>
const growing = new WeakMap<Chat, { layout: Chat; item: Words }>()
export const chatLayout = (chat: Chat) => growing.get(chat)?.layout ?? chat
export const liveWords = (chat: Chat) => {
  const current = useChats.getState().chats[chat.id]
  const change = growing.get(current)
  return change?.layout === chat ? change.item : undefined
}

// Let the first words through at once. Gather the rest for a couple of
// frames, even in a background tab where animation frames can stop entirely.
const WORDS_MS = 32
const writing = new Map<string, { item: Words; at: number; text: string; timer: ReturnType<typeof setTimeout> }>()

function appendWords(id: string, kind: Words['kind'], text: string) {
  const pending = writing.get(id)
  if (pending) {
    if (pending.item.kind !== kind) return false
    pending.text += text
    return true
  }
  const chat = useChats.getState().chats[id]
  if (chat?.status !== (kind === 'assistant' ? 'working' : 'thinking')) return false
  const { item, at } = flowTail(chat.items)
  if (item?.kind !== kind || !item.streaming || !item.text) return false
  writing.set(id, { item, at, text, timer: setTimeout(() => flushWords(id), WORDS_MS) })
  return true
}

function flushWords(id: string) {
  const pending = writing.get(id)
  if (!pending) return
  writing.delete(id)
  clearTimeout(pending.timer)
  useChats.setState((s) => {
    const chat = s.chats[id]
    if (chat?.items[pending.at] !== pending.item) return s
    const item = { ...pending.item, text: pending.item.text + pending.text }
    const updated = { ...chat, items: replaceAt(chat.items, pending.at, item) }
    growing.set(updated, { layout: chatLayout(chat), item })
    return { chats: { ...s.chats, [id]: updated } }
  })
}

function onEvent(ev: GatewayEvent) {
  const runtimeId = (ev as { session_id?: string }).session_id ?? ''
  // Most events name the live session; the agent's own tapback names the stored chat.
  const key = runtimeKey(runtimeId, ev.hermes)
  const id =
    runtimeToStored.get(key) ??
    (ev.type === 'message.reaction' && getChat(runtimeId) && (!ev.hermes || ev.hermes === hermesOfChat(runtimeId)) ? runtimeId : undefined)
  if (!id) return void heardEarly(key, ev)
  const payload = ((ev as { payload?: P }).payload ?? {}) as P
  const text = typeof payload.text === 'string' ? payload.text : ''
  if (!ev.replayed && ev.type === 'message.delta' && appendWords(id, 'assistant', text)) return
  if (!ev.replayed && ev.type === 'reasoning.delta' && appendWords(id, 'thinking', text)) return
  flushWords(id)

  // Hermes holding the reply while a limit lifts, before it tries again by itself: said as a
  // step, so the wait isn't minutes of "Thinking". Over when the reply moves on, or gives up.
  const retryAt = ev.type === 'thinking.delta' ? limitWait(text) : undefined
  if (retryAt) {
    return patch(id, (c) => {
      if (!isBusy(c)) return
      const detail = `until ${untilText(new Date(retryAt))}`
      const at = c.items.findLastIndex(waitingOnLimit)
      if (at >= 0) return { items: replaceAt(c.items, at, { ...(c.items[at] as Extract<ChatItem, { kind: 'tool' }>), detail }) }
      return { items: waitStep(c, LIMIT_WAIT, WAITING_ON_LIMIT, detail) }
    })
  }
  if (ENDS_LIMIT_WAIT.has(ev.type) && getChat(id)?.items.some(waitingOnLimit)) {
    patch(id, (c) => ({
      items: c.items.map((i): ChatItem => (waitingOnLimit(i) ? { ...i, status: 'done', detail: undefined, endedAt: Date.now() } : i)),
    }))
  }

  // A model on Hermes's own machine loading, then reading what it's given, before its first
  // word: said as a step with how far along it is, since on an Umbrel it can take minutes.
  const local = ev.type === 'thinking.delta' ? localWait(text) : undefined
  if (local) {
    return patch(id, (c) => {
      if (!isBusy(c)) return
      const at = c.items.findLastIndex(gettingReady)
      const was = at >= 0 ? (c.items[at] as Extract<ChatItem, { kind: 'tool' }>) : undefined
      // Hermes falls back to its own estimate when llama.cpp goes quiet for a minute, and that
      // runs a little ahead: never step back within one step.
      const before = was?.label === local.label ? parseInt(was.detail ?? '', 10) : NaN
      const percent = local.percent === undefined ? undefined : Math.max(local.percent, before || 0)
      const detail = percent === undefined ? undefined : `${percent}%`
      if (was) return { items: replaceAt(c.items, at, { ...was, label: local.label, detail }) }
      return { items: waitStep(c, LOCAL_WAIT, local.label, detail) }
    })
  }
  // Over at the first word, thought or tool. Not when Hermes clears its line: it does that between
  // loading and reading, and when llama.cpp goes quiet mid-read.
  if (ENDS_LIMIT_WAIT.has(ev.type) && getChat(id)?.items.some(gettingReady)) {
    // A failed load never got ready. Leave its explanation in the thread on its own.
    const failed = ev.type === 'error' || payload.status === 'error'
    patch(id, (c) => ({
      items: failed
        ? c.items.filter((i) => !gettingReady(i))
        : c.items.map((i): ChatItem =>
            gettingReady(i) ? { ...i, status: 'done', detail: undefined, endedAt: Date.now() } : i,
          ),
    }))
  }

  // A turn begun elsewhere whose message isn't in yet: it's saved now. (Looked for once: the turn's end looks again.)
  const turn = ANSWERING.has(ev.type) ? untold.get(id) : undefined
  if (turn && !turn.tried && begunElsewhere.has(id)) {
    turn.tried = true
    void catchUp(id, turn.live, turn.before).then((caught) => caught && untold.get(id) === turn && untold.delete(id), () => {})
  }

  switch (ev.type) {
    case 'thinking.delta': {
      // Older dashboards don't announce the new answer to a second screen.
      // Thinking again in the middle of prose is a hint. Only the saved
      // checkpoint can confirm that the question changed.
      if (!text) return
      const { item } = flowTail(getChat(id)?.items ?? [])
      if (item?.kind === 'assistant' && item.streaming) void readChange(id)
      return
    }

    case 'message.start': {
      // (Another answer in the same turn: it's still that one.)
      const same = splitTurns.has(id) ? turnBegan.get(id) : undefined
      const asks = typeof payload.user_text === 'string' ? payload.user_text : ''
      turnBegan.set(id, { ...(same ?? { at: Date.now(), before: new Set(getChat(id)?.items.map((i) => i.id)), after: newestHere(id) }), asks })
      // Stopped before it began, when Hermes had nothing to stop yet: it's asked again now.
      if (stoppingReply.has(id)) void onChat(id, 'session.interrupt').catch(() => {})
      // A dashboard answers all that waited as one, and the newer ones say what that is: yours in it goes with it now.
      const held = !same && getChat(id)?.items.some(isHeld)
      if (held && asks) patch(id, (c) => ({ items: takeIn(c.items, (i) => isHeld(i) && isAmong(withoutNotes(prompts.get(i.id) ?? i.text), withoutNotes(asks))) }))
      // Everything sent from here shows as busy first, so an idle chat means it came from elsewhere.
      const chat = getChat(id)
      if (isBusy(chat)) {
        // (As one that began before yours does, when Hermes keeps yours for after it.)
        if (held) notOnlyYours(id)
        return patch(id, (c) => ({ status: c.status === 'waiting' ? 'waiting' : 'thinking' }))
      }
      // Hermes can announce a turn twice; the first is already bringing it in.
      if (chat?.starting) return
      begunElsewhere.add(id)
      patch(id, () => ({ starting: true }))
      // Busy once what started it is in (or after a moment), so the last turn doesn't come alive first.
      const valid = stillHere(id)
      const ended = ends.get(id)
      const caughtUp = catchUpTurn(id).catch(() => {})
      void Promise.race([caughtUp, new Promise((resolve) => setTimeout(resolve, 1000))]).then(() =>
        valid() && ends.get(id) === ended &&
        patch(id, (c) => ({ starting: false, status: begunElsewhere.has(id) && !isBusy(c) ? 'thinking' : c.status })),
      )
      return
    }

    case 'message.delta':
      return patch(id, (c) => {
        const { item: last, at } = flowTail(c.items)
        if (last?.kind === 'assistant' && last.streaming) {
          const next = last.text ? last.text + text : text.trimStart()
          return { status: 'working', items: replaceAt(c.items, at, { ...last, text: next }) }
        }
        const items = closeThinking(c.items)
        return {
          status: 'working',
          items: [
            ...items,
            {
              kind: 'assistant',
              id: uid('a'),
              text: text.trimStart(),
              streaming: true,
              at: Date.now(),
              speaker: c.speaker,
            },
          ],
        }
      })

    case 'message.interim':
      return patch(id, (c) => {
        const { item: last, at } = flowTail(c.items)
        if (last?.kind === 'assistant' && last.streaming) {
          // (No words of its own: Hermes answers another message next, and these are already here.)
          return { items: replaceAt(c.items, at, { ...last, text: text.trim() || last.text.trim(), streaming: false }) }
        }
        if (payload.already_streamed || !text.trim()) return
        return {
          items: [
            ...closeThinking(c.items),
            {
              kind: 'assistant',
              id: uid('a'),
              text: text.trim(),
              streaming: false,
              at: Date.now(),
              speaker: c.speaker,
            },
          ],
        }
      })

    case 'reasoning.delta':
      return patch(id, (c) => {
        const { item: last, at } = flowTail(c.items)
        if (last?.kind === 'thinking' && last.streaming) {
          return { status: 'thinking', items: replaceAt(c.items, at, { ...last, text: last.text + text }) }
        }
        return {
          status: 'thinking',
          items: [
            ...endSummarizing(c.items),
            { kind: 'thinking', id: uid('t'), text, streaming: true, startedAt: Date.now(), speaker: c.speaker },
          ],
        }
      })

    case 'reasoning.available':
      pendingReasoning.set(id, text)
      return

    case 'tool.start': {
      const name = String(payload.name ?? 'tool')
      // The checklist and tapbacks show themselves (todo.updated, message.reaction).
      const calls = viaToolCall(name, payload.args)
      if (calls.every((c) => isTodoTool(c.name) || QUIET_TOOLS.has(c.name)))
        return patch(id, (c) => ({ status: c.status === 'waiting' ? 'waiting' : 'working' }))
      const label = toolLabel(name, payload.args, typeof payload.context === 'string' ? payload.context : undefined)
      const toolId = payload.tool_id == null ? '' : String(payload.tool_id)
      const context = typeof payload.context === 'string' ? payload.context : undefined
      if (toolId) {
        const calls = runningCalls.get(id) ?? new Map<string, ToolCall>()
        runningCalls.set(id, calls.set(toolId, { name, args: payload.args, context }))
        patch(id, (c) => ({ items: asksAfter(id, c.items) }))
      }
      // Already here from history (a reload mid-reply, then a replay): it carries on in place.
      const loaded = toolId ? getChat(id)?.items.findIndex((i) => i.kind === 'tool' && i.callId === toolId) : -1
      if (loaded !== undefined && loaded >= 0)
        return patch(id, (c) => ({
          status: c.status === 'waiting' ? 'waiting' : 'working',
          items: c.items.map((i, at) => (at === loaded && i.kind === 'tool' ? { ...i, status: 'running', endedAt: undefined } : i)),
        }))
      return patch(id, (c) => {
        const step: ChatItem = {
          kind: 'tool',
          id: `tool-${String(payload.tool_id ?? uid('x'))}`,
          // One call through the bridge (an app through Nous) is that call, as history has it.
          name: calls.length === 1 ? calls[0].name : name,
          label: mailRead(name, payload.args, mailSubjects.get(id)) ?? label.label,
          detail: label.detail,
          app: label.app,
          page: label.page,
          status: 'running',
          startedAt: Date.now(),
          speaker: c.speaker,
          looking: pendingIn(name, payload.args),
        }
        // Its approval got here first: the step goes above the card.
        const asked = c.items.findIndex(
          (i) => i.kind === 'approval' && i.status === 'pending' && !!i.tool && isCallTo(name, i.tool),
        )
        if (asked >= 0) {
          const items = [...c.items]
          items.splice(asked, 0, step)
          return { status: c.status, items }
        }
        return {
          status: c.status === 'waiting' ? 'waiting' : 'working',
          items: [...closeThinking(sealAssistant(c.items)), step],
        }
      })
    }

    case 'tool.complete': {
      const toolId = String(payload.tool_id ?? '')
      const over = runningCalls.get(id)?.get(toolId) ?? { name: String(payload.name ?? ''), args: payload.args }
      runningCalls.get(id)?.delete(toolId)
      const key = `tool-${toolId}`
      // (A step loaded from history, after a reload mid-reply, is known by its call id.)
      const isIt = (i: ChatItem) => i.kind === 'tool' && (i.id === key || (!!toolId && i.callId === toolId))
      const result = payload.result as P | undefined
      const failed = Boolean(
        result && (result.status === 'blocked' || result.exit_code === -1 || (result.error && result.error !== null)),
      )
      const name = String(payload.name ?? '')
      const media = failed ? [] : toolMedia(name, payload.result)
      const shot = failed ? null : shotOf(name, payload.args, payload.result)
      const found = failed ? undefined : foundIn(name, payload.args, payload.result)
      const subjects = foundSubjects(name, payload.result)
      if (subjects.length) mailSubjects.set(id, new Map([...(mailSubjects.get(id) ?? []), ...subjects]))
      const read = failed ? undefined : resultLabel(name, payload.result)
      const took = failed ? undefined : tookFor(name, payload.result)
      const made = failed ? undefined : madeRoutine(name, payload.result)
      const proposed = failed ? undefined : proposedRoutine(name, payload.result)
      const noted = failed ? undefined : notedBy(name, payload.args)
      const card = failed ? undefined : cardOf(payload.result)
      // A routine set up here reports here, from the moment it's made.
      const profile = getChat(id)?.profile
      if (made && profile) void reportHere(profile, made, id).catch(() => {})
      return patch(id, (c) => {
        // Helpers sent off to work in the background stay live after this turn,
        // and their card takes the place of the step that sent them.
        const handedOff = name === 'delegate_task' && !!errandOf(payload.result)
        const sent = handedOff ? withErrand(c.items, payload.result, Date.now()) : c.items
        const steps = sent.flatMap((i): ChatItem[] => {
          if (i.kind === 'tool' && isIt(i))
            return handedOff ? [] : [
              {
                ...i,
                label: read ?? i.label,
                took,
                status: failed ? 'error' : 'done',
                endedAt: Date.now(),
                media: media.length ? media : i.media,
                shot: shot ?? i.shot,
                found: found ?? i.found,
                routineId: made ?? i.routineId,
                proposed: proposed ?? i.proposed,
                suggests: proposed ? readSuggestion(viaToolCall(name, payload.args ?? over.args)[0].args, proposed, i.startedAt) : i.suggests,
                noted: noted ?? i.noted,
                card: card ?? i.card,
              },
            ]
          return [i]
        })
        const step = steps.find(isIt)
        const used = step?.kind === 'tool' ? cardUsedOn(step.name, payload.result) : undefined
        const items = asksAfter(id, used ? withCardUsed(steps, toolId, used, c.speaker) : steps, [over])
        // What you said meanwhile goes to the agent with what this step found.
        return { status: hasPending(items) ? 'waiting' : 'working', items: takeIn(items) }
      })
    }

    case 'message.complete': {
      // Another answer in the same turn. Close the bubble, but the reply is
      // still running. In particular it hasn't released Ask next or Stop.
      if (payload.continuing) {
        splitTurns.add(id)
        patch(id, (c) => ({ items: settle(c.items) }))
        void readChange(id)
        return
      }
      const split = splitTurns.has(id)
      const status = String(payload.status ?? 'complete')
      // Cut off by Hermes restarting, as it says.
      const restarted = status === 'interrupted' && typeof payload.warning === 'string' && RESTARTED.test(payload.warning)
      // Your message, from this page, which the restart cut off before the agent did anything with it.
      let again: string | undefined
      const persisted = payload.persisted_turn as
        | { row_ids?: number[]; user_row_id?: number; user_row_ids?: number[]; final_assistant_row_id?: number; submission_id?: string }
        | undefined
      // On a split the submission names the first question and the row can
      // name the last. Read them back together instead of pairing the two.
      const sent = !split && persisted?.submission_id ? sentAs(id, persisted.submission_id)?.id : undefined
      // The end of the hidden message's turn sent from here: the one that names it, where Hermes gave it
      // a name (its start can look begun elsewhere, after a wake's turn); else not one begun elsewhere,
      // nor one named as a message of yours. What it answered is that message.
      const hid = hiding.get(id)
      const hidden =
        !!hid &&
        !sent &&
        (hid.submission
          ? persisted?.submission_id === hid.submission
          : !begunElsewhere.has(id) && (hid.row == null || (persisted?.user_row_id ?? hid.row) === hid.row))
      if (hidden && persisted?.user_row_id != null) hiddenRows.set(id, (hiddenRows.get(id) ?? new Set()).add(persisted.user_row_id))
      const reasoning = pendingReasoning.get(id)
      pendingReasoning.delete(id)
      const began = turnBegan.get(id)
      const stopped = stoppingReply.has(id)
      turnOver(id, hiding.has(id) && !hidden && status === 'complete')
      // Whatever's asked next is saved after all of this.
      newest.set(id, Math.max(newest.get(id) ?? 0, ...(persisted?.row_ids ?? [])))
      // Its connection goes a second or two after it says so; it's restarting till it's back.
      // (Heard only now, after a reconnect, the restart is over already.)
      if (restarted && !openedSince(hermesOfChat(id), began?.at ?? asked.get(id) ?? 0)) noteRestart(hermesOfChat(id))
      patch(id, (c) => {
        let items = callsOver(id, closeThinking(c.items), Date.now())
        const finalText = text.trim()
        const final = persisted?.final_assistant_row_id
        const savedAt = final == null ? -1 : items.findIndex((i) => i.kind === 'assistant' && i.rowId === final)
        const { item: last, at: lastAt } = flowTail(items)
        // (Its words can be over before it is: they were, once it suggested a routine under them.)
        if (last?.kind === 'assistant' && (last.streaming || last.text === finalText)) {
          const reply = { ...last, text: finalWords(last.text, finalText), streaming: false }
          // A read for the previous turn can already include this answer.
          // Keep the live bubble in the saved position, once.
          const saved = items[savedAt]
          if (saved?.kind === 'assistant' && savedAt !== lastAt) {
            items = replaceAt(items, savedAt, { ...saved, ...reply, rowId: final })
            items.splice(lastAt, 1)
          } else items = replaceAt(items, lastAt, reply)
        } else if (savedAt < 0 && finalText && status === 'complete') {
          items = [
            ...items,
            { kind: 'assistant', id: uid('a'), text: finalText, streaming: false, at: Date.now(), speaker: c.speaker },
          ]
        }
        // What this reply answers: the message Hermes saved for it, where that's known here; else the
        // last message to start a turn from before it began. (One sent here since then, or held for
        // after it, is answered next.)
        // (Or by the name it was sent under, where Hermes couldn't say its row when it took it.)
        const byRow = persisted?.user_row_id == null ? -1 : items.findIndex((i) => startsTurn(i) && rowOf(i) === persisted.user_row_id)
        const answered = byRow >= 0 || !sent ? byRow : items.findIndex((i) => startsTurn(i) && i.id === sent)
        const start =
          answered >= 0 ? answered : items.findLastIndex((i) => startsTurn(i) && !(i.kind === 'user' && i.rowId == null && began != null && i.at > began.at))
        const cut = items[start]
        // Its words go back in the box when it was stopped before the agent had begun on it, as those of one stopped
        // before it went do (deliver). So do those of what was to steer the reply and no step took in: Hermes drops
        // them as you stop it. (One that may have got there is looked for first: catchUp.)
        // (What's said on a call stays: the call follows it here, and listens again once it's stopped.)
        const unbegun = status === 'interrupted' && !persisted && NOT_BEGUN.test(text) && !begunElsewhere.has(id)
        const dropped = unbegun || (status === 'interrupted' && stopped)
        // One waiting for its own turn goes on to it, but where a dashboard keeps the chats: that drops it with a reply
        // stopped, on whichever device.
        const lost = (i: ChatItem) => status === 'interrupted' && isHeld(i)
        const back = items.filter((i): i is Sent => {
          if (i.kind !== 'user' || spokenIds.has(i.id)) return false
          if (i === cut) return unbegun && i.rowId == null && !i.attachments
          return (lost(i) && !i.attachments) || (dropped && !!i.steering && !i.pending && i.checkingAfter == null)
        })
        const gone = new Set(back.map((i) => i.id))
        for (const mine of gone) {
          prompts.delete(mine)
          onceSaved(mine)
        }
        // Hermes says to send it again once it's back, and nothing's happened that asking again could
        // repeat (no step run, no question asked: words alone). So it waits for Hermes, as a message
        // sent while it's away does, and goes again in its place (askWhenBack). Not with messages
        // queued for after it: asking again would drop them.
        if (
          restarted &&
          cut?.kind === 'user' &&
          prompts.has(cut.id) &&
          !askedAfterRestart.has(cut.was ?? cut.id) &&
          !items.some((i) => i.kind === 'next') &&
          items.slice(start + 1).every((i) => i.kind === 'thinking' || i.kind === 'assistant')
        ) {
          again = cut.id
          items = replaceAt(items, start, { ...cut, pending: true })
        }
        // Real reasoning (not the answer echoed back) goes before the reply.
        if (
          reasoning &&
          reasoning.trim() !== finalText &&
          !items.some((i) => i.kind === 'thinking' && i.text === reasoning)
        ) {
          const at = start + 1
          const now = Date.now()
          items.splice(at, 0, {
            kind: 'thinking',
            id: uid('t'),
            text: reasoning.trim(),
            streaming: false,
            startedAt: now,
            endedAt: now,
            speaker: c.speaker,
          })
        }
        if (status === 'error') {
          const retryable = payload.recoverable !== false
          const failure = replyFailure(payload.error_surface, retryable)
          const { item: tail, at: tailAt } = flowTail(items)
          if (tail?.kind !== 'error') {
            const note = failure ?? {
              message: typeof payload.error === 'string' ? friendlyError(payload.error) : 'Something went wrong with that reply.',
              retryable,
            }
            items = [...items, { kind: 'error', id: uid('e'), ...note }]
          } else if (failure) {
            // Hermes can say it failed before it says why. Update the note it left.
            items = replaceAt(items, tailAt, { ...tail, ...failure })
          }
        } else if (status === 'interrupted' && !replying.has(id) && !again && !gone.has(cut?.id)) {
          items = [...items, { kind: 'notice', id: uid('n'), text: restarted ? CUT_BY_RESTART : 'Stopped' }]
        }
        items = settleHelpers(items, status === 'interrupted', Date.now())
        // The reply is saved now too: it can take a reaction.
        const said = items.findLastIndex((i) => i.kind === 'assistant')
        const reply = items[said]
        if (savedAt < 0 && final != null && reply?.kind === 'assistant' && reply.rowId == null && said > start)
          items = replaceAt(items, said, { ...reply, rowId: final })
        // The message that started this reply is saved now: yours can be edited. (Begun elsewhere,
        // its message isn't one of the messages here.)
        const rowId = persisted?.user_row_id
        const asked = items[start]
        // (Not, where this turn's message is only guessed at, one of yours Hermes hasn't taken yet, or
        // took into the turn under way, or that waits for its own turn to name it: this turn isn't its.)
        const waits =
          answered < 0 && asked?.kind === 'user' && (unsent.has(asked.id) || joinedIn.has(asked.id) || !!asked.names)
        // (Named as one of yours, it's yours, though its start looked begun elsewhere: it waited behind a wake. But
        // where it was answered along with another's, what Hermes saved is both.)
        const alone = (began?.names?.length ?? 1) === 1
        if (
          rowId != null &&
          !split &&
          (!begunElsewhere.has(id) || (alone && !!sent && asked?.kind === 'user' && asked.id === sent)) &&
          !waits &&
          !hiddenRows.get(id)?.has(rowId) &&
          (asked?.kind === 'user' || asked?.kind === 'wake') &&
          asked.rowId == null
        ) {
          items = items.map((i, n) => (n === start ? { ...asked, rowId } : i))
          if (asked.kind === 'user') onceSaved(asked.id)
        }
        // Any other message steering it that no step took in: Hermes answers it next, after this reply.
        // (Any other word: it didn't come to its end.)
        const ended = status === 'complete' || status === 'error' ? status : 'interrupted'
        return {
          items: takeIn(items.filter((i) => !gone.has(i.id)), (i) => isSteering(i) || lost(i)),
          ...(back.length && { returned: backInBox(c, back) }),
          claim: undefined,
          status: status === 'error' ? 'error' : 'idle',
          turns: (c.turns ?? 0) + 1,
          ended,
        }
      })
      if (again) void askWhenBack(id, again)
      // (Stopped only to take your answer to its question, it goes on with that: they wait for it.)
      else if (!(status === 'interrupted' && replying.has(id))) afterReply(id, status === 'complete')
      // Begun elsewhere, before its message was saved (Hermes saves a wake as its turn starts):
      // now that it is, bring it in. So too a turn whose start never got here (Hermes back from a
      // restart, waking the agent as this page came back on). (Named or not: a reply that came
      // whole names no row on some Hermes.)
      const saved = persisted?.user_row_id
      const missing = untold.delete(id)
      const elsewhere = begunElsewhere.delete(id)
      const items = getChat(id)?.items ?? []
      // A correction taken between steps can share the original question's
      // answer. Only the list of saved questions names it on the other screen.
      const absent = (row: number) => !hiddenRows.get(id)?.has(row) && !items.some((i) => rowOf(i) === row)
      const missingQuestion = (saved != null && absent(saved)) || persisted?.user_row_ids?.some(absent)
      // When two devices send together the question can be here already, but its
      // reply missing. Read through that reply even if a later question is here.
      const final = persisted?.final_assistant_row_id
      const unanswered = final != null && !items.some((i) => i.kind === 'assistant' && i.rowId === final)
      const crossed = sent && elsewhere && saved != null && items.slice(items.findIndex((i) => rowOf(i) === saved) + 1)
        .some((i) => (rowOf(i) ?? Infinity) < saved)
      const checking = items.some((i) => i.kind === 'user' && i.checkingAfter != null)
      const queued = items.some((i) => i.kind === 'user' && i.checkingAfter != null && !i.pending)
      const through = split || checking || unanswered || crossed || missingQuestion ? final ?? persisted?.user_row_ids?.at(-1) ?? saved ?? newestHere(id) : gaps.get(id)
      if (through != null) void fillGap(id, through, checking && status === 'complete' && (queued || (saved == null && final == null)))
      else if (saved == null && elsewhere && (missing || !persisted)) void fillGap(id, newestHere(id))
      return
    }

    case 'todo.updated': {
      const todos = todosOf(payload.todos)
      if (!todos) return
      const revision = Number(payload.revision) || 0
      return patch(id, (c) => ({ items: withPlan(closeThinking(sealAssistant(c.items)), todos, revision, uid('plan')) }))
    }

    case 'subagent.spawn_requested':
    case 'subagent.start':
    case 'subagent.progress':
    case 'subagent.tool':
    case 'subagent.thinking':
    case 'subagent.complete':
      return patch(id, (c) => ({ items: withHelper(c.items, ev.type, payload, Date.now()) }))

    case 'message.reaction':
      return patch(id, (c) => ({
        items: withReactions(c.items, {
          rowId: typeof payload.row_id === 'number' ? payload.row_id : undefined,
          role: typeof payload.role === 'string' ? payload.role : undefined,
          reactions: reactionsOf(payload.reactions),
        }),
      }))

    case 'reaction':
      if (payload.kind === 'vibe') patch(id, (c) => ({ vibes: (c.vibes ?? 0) + 1 }))
      return

    case 'preview.open':
      return patch(id, (c) => ({ items: withPreview(c.items, String(payload.url ?? '')) }))

    case 'btw.complete': {
      const taskId = String(payload.task_id ?? '')
      const answer = text.trim()
      const failed = /^error:/i.test(answer)
      return patch(id, (c) => {
        // Matched by task, or (if the answer beat the RPC reply) the oldest unanswered question.
        const match =
          c.items.find((i) => i.kind === 'aside' && i.taskId === taskId) ??
          c.items.find((i) => i.kind === 'aside' && !i.taskId && i.status === 'pending')
        if (!match) return
        return {
          items: c.items.map((i) =>
            i === match && i.kind === 'aside'
              ? {
                  ...i,
                  taskId,
                  status: failed ? 'error' : 'done',
                  answer: failed ? friendlyError(answer.replace(/^error:\s*/i, '')) : answer,
                }
              : i,
          ),
        }
      })
    }

    case 'session.control.update':
      return patch(id, () => ({ goal: goalOf(payload.control as ControlSnapshot | undefined) }))

    case 'session.title':
      if (typeof payload.title === 'string') patch(id, () => ({ title: payload.title as string }))
      return

    case 'session.info':
      if (Array.isArray(payload.pending)) hearQueue(id, payload.pending as InQueue[])
      return patch(id, (c) => ({
        model: (payload.model as string) ?? c.model,
        provider: (payload.provider as string) ?? c.provider,
        reasoning: (payload.reasoning_effort as string) ?? c.reasoning,
        title: (payload.title as string) || c.title,
        unasked: unaskedOf(payload) ?? c.unasked,
      }))

    case 'request.cancel': {
      const reqId = String(payload.id ?? '')
      // A card the agent gave up waiting on stays, saying so. One that ended any other way goes: answered on another
      // device, from a locked phone or in another app, stopped, or withdrawn (you said something else instead). What
      // comes next in the chat shows which.
      const missed = payload.reason === 'timeout'
      if (ev.hermes && ev.hermes !== hermesOfChat(id)) return
      const open = requests.get(requestKey(id, reqId))
      if (payload.method === 'approval' || open?.method === 'approval') {
        const current = open?.params.execution_generation
        const generation = payload.execution_generation ?? current
        rememberApproval(id, reqId, generation)
        if (open && current !== generation) return
      }
      requests.delete(requestKey(id, reqId))
      told.get(id)?.delete(reqId)
      const items = getChat(id)?.items ?? []
      const card = items.find((i) => i.kind === 'approval' && i.requestId === reqId)
      if (card?.kind === 'approval' && !missed) answerSuggested(id, items, card.routine)
      return patch(id, (c) => ({
        status: c.status === 'waiting' && !stillWaiting(c, reqId) ? 'working' : c.status,
        items: c.items.flatMap((i) => (!isAsking(i) || i.requestId !== reqId ? [i] : missed ? late(i) : [])),
      }))
    }

    // Hermes summarizing the chat's earlier messages to keep going: a step of its own while it lasts.
    case 'status.update': {
      const kind = String(payload.kind ?? '')
      if (kind === 'compacted')
        return patch(id, (c) => ({ summarized: true, items: endSummarizing(c.items, true) }))
      // What you said yes to is set up now, or Hermes couldn't: the card shows which.
      if (kind === 'schedule_outcome') {
        const chat = getChat(id)
        const card = chat?.items.findLast((i) => i.kind === 'approval' && i.routine?.kind === 'new' && i.status === 'approved')
        if (card?.kind !== 'approval') return
        const over = () => patch(id, (c) => ({ items: c.items.map((i) => (i.id === card.id ? { ...i, settled: true } : i)) }))
        if (chat?.profile) return void reportKept(chat.profile, keptOf(card.routine, card.kept).map((r) => r.name), id).then(over, over)
        return over()
      }
      if (kind !== 'compacting') return
      return patch(id, (c) => {
        // (A summary you asked for, with Tidy up, has its own card.)
        if (!isBusy(c) || c.items.some(summarizing)) return
        const step: ChatItem = {
          kind: 'compaction',
          id: uid('k'),
          status: 'running',
          startedAt: Date.now(),
          speaker: c.speaker,
        }
        return { items: [...closeThinking(sealAssistant(c.items)), step] }
      })
    }

    case 'error': {
      // (A turn Hermes couldn't run or carry on ends with this alone.)
      turnOver(id)
      const note = replyFailure(payload.error_surface) ?? {
        message: friendlyError(text || String(payload.message ?? '')),
        retryable: true,
      }
      return patch(id, (c) => ({
        status: 'error',
        items: [...callsOver(id, endSummarizing(c.items), Date.now()), { kind: 'error', id: uid('e'), ...note }],
      }))
    }
  }
}

type Asking = Extract<ChatItem, { kind: 'approval' | 'clarify' | 'secret' }>

/** A card that's waiting for you: an approval, a question, or a masked field. */
const isAsking = (i: ChatItem): i is Asking => (i.kind === 'approval' || i.kind === 'clarify' || i.kind === 'secret') && i.status === 'pending'

const hasPending = (items: ChatItem[]) => items.some(isAsking)

/** One you didn't answer in time says so, but not Hermes's own offer of a routine: nobody asked for it, so it just goes. */
function late(i: Asking): ChatItem[] {
  if (i.kind === 'clarify') return [{ ...i, status: 'missed' }]
  return i.kind === 'approval' && isOffer(i.routine) ? [] : [{ ...i, status: 'expired' }]
}

/** Side questions, command cards and what waits for the reply to end sit beside the conversation: a reply carries on past them. */
const isSide = (i: ChatItem) => i.kind === 'aside' || i.kind === 'command' || i.kind === 'next'

/** A message steering the reply under way that the agent hasn't taken in yet. */
const isSteering = (i: ChatItem) => i.kind === 'user' && !!i.steering

/** A message for after the reply under way, which is someone else's, waiting with Hermes for its own. */
const isWaiting = (i: ChatItem): i is Sent => i.kind === 'user' && !!i.waits
/** The same on a dashboard, which has no name for it, and answers all that wait as one. */
const isHeld = (i: ChatItem): i is Sent => isWaiting(i) && !i.names

/** What the reply under way carries on past: what sits beside it, and a message it hasn't taken in yet or won't. */
export const besideReply = (i: ChatItem) => isSide(i) || isSteering(i) || isWaiting(i)

/**
 * Messages steering the reply, taken in: by the agent's next step (Hermes
 * hands them over with what that step found), or by the reply's end (Hermes
 * answers them next, as a turn of their own). Either way what follows comes
 * after them, so they move after what came before, where they already show.
 * So do the ones that waited for a turn of their own (`which`), as it begins.
 */
function takeIn(items: ChatItem[], which = isSteering) {
  if (!items.some(which)) return items
  const taken = items.flatMap((i) => {
    if (i.kind !== 'user' || !which(i)) return []
    const { steering: _, waits: __, ...message } = i
    return [message]
  })
  return [...items.filter((i) => !which(i)), ...taken]
}

/** Your message, its turn next: what has come in since you sent it was for the turn before, and goes ahead of it. */
function asNext(items: ChatItem[], itemId: string) {
  const at = items.findIndex((i) => i.id === itemId)
  const last = items.findLastIndex((i) => !besideReply(i) && !(i.kind === 'user' && i.rowId == null))
  return at < 0 || at > last ? items : [...items.slice(0, at), ...items.slice(at + 1, last + 1), items[at], ...items.slice(last + 1)]
}

/** This turn already shows the text: Hermes saved it before pausing (to ask you, say). */
function saidSinceAsked(items: ChatItem[], text: string) {
  const asked = items.findLastIndex(startsTurn)
  return items
    .slice(asked + 1)
    .some((i) => i.kind === 'assistant' && (text.startsWith(i.text) || i.text.startsWith(text)))
}

/** A card for routines the agent suggests: it comes once the reply's all there, and its words are still the last. */
const underReply = (i: ChatItem) => i.kind === 'approval' && i.routine?.kind === 'new'

function flowTail(items: ChatItem[]) {
  const at = items.findLastIndex((i) => !besideReply(i) && !underReply(i))
  return { item: at < 0 ? undefined : items[at], at }
}

const replaceAt = (items: ChatItem[], at: number, item: ChatItem) => {
  const next = items.slice()
  next[at] = item
  return next
}

/** The agent carries on: its thinking is over, and so is any summarizing Hermes didn't finish. */
function closeThinking(items: ChatItem[]) {
  const { item: last, at } = flowTail(items)
  return last?.kind === 'thinking' && last.streaming
    ? replaceAt(items, at, { ...last, streaming: false, endedAt: Date.now() })
    : endSummarizing(items)
}

const summarizing = (i: ChatItem): i is Extract<ChatItem, { kind: 'compaction' }> =>
  i.kind === 'compaction' && i.status === 'running'

/**
 * Summarizing the chat is over. Only `compacted` makes it `done`: Hermes also gives up and
 * carries on (a summary that wouldn't be any shorter, say), and then nothing was summarized.
 */
function endSummarizing(items: ChatItem[], done = false) {
  if (!items.some(summarizing)) return items
  if (!done) return items.filter((i) => !summarizing(i))
  const now = Date.now()
  return items.map((i) => (summarizing(i) ? { ...i, status: 'done' as const, endedAt: now } : i))
}

function sealAssistant(items: ChatItem[]) {
  const { item: last, at } = flowTail(items)
  return last?.kind === 'assistant' && last.streaming
    ? replaceAt(items, at, { ...last, text: last.text.trim(), streaming: false })
    : items
}

/** Nothing is live anymore: seal the reply, close its thinking and tick off its steps. */
function settle(items: ChatItem[]) {
  return stepsDone(takeIn(closeThinking(sealAssistant(items))), Date.now())
}

function errorText(e: unknown) {
  return friendlyError(e instanceof Error ? e.message : String(e))
}

/** Hermes errors are written for terminals. Say it like a person would (src/features/chat/errors.ts). */
export function friendlyError(raw: string) {
  return explainError(raw).text
}

// ── Wiring ──────────────────────────────────────────────────────────────────

/**
 * Hermes dropped a chat's waiting approvals (the turn was stopped, or the
 * chat let go) and treated them as a no. A tab still attached
 * also gets request.cancel; this catches cards brought back by a replay or a
 * reload. It names approvals by their own id, or none for all of the chat's.
 */
function cancelApprovals(payload: P, hermes = firstHermes()) {
  const id = runtimeToStored.get(runtimeKey(String(payload.session_id ?? ''), hermes)) ?? (typeof payload.stored_session_id === 'string' ? payload.stored_session_id : '')
  if (!id || !getChat(id) || hermesOfChat(id) !== hermes) return
  const named = Array.isArray(payload.request_ids) ? payload.request_ids.map(String) : []
  const hit = (i: ChatItem): i is Extract<ChatItem, { kind: 'approval' }> =>
    i.kind === 'approval' && i.status === 'pending' && (!named.length || (!!i.approvalId && named.includes(i.approvalId)))
  const items = getChat(id)!.items
  if (!items.some(hit)) return
  for (const i of items) if (hit(i)) requests.delete(requestKey(id, i.requestId))
  patch(id, (c) => {
    const next = c.items.flatMap((i): ChatItem[] => (hit(i) ? late(i) : [i]))
    const stillAsking = next.some(isAsking)
    return { status: c.status === 'waiting' && !stillAsking ? 'working' : c.status, items: next }
  })
}

/** Get a chat back on its live connection. One that can't be for now gets on when it's next used. */
const recovering = (id: string) => stoppingReply.has(id) || checkingWords(getChat(id))
const retries = new Map<string, ReturnType<typeof setTimeout>>()

function reattach(id: string, wait = 1000) {
  clearTimeout(retries.get(id))
  retries.delete(id)
  const valid = stillHere(id)
  void attach(id).catch(() => {
    if (!valid()) return
    patch(id, () => ({ runtimeId: undefined }))
    // The socket may have dropped again during Stop. Only a real end or a
    // fresh snapshot can release the words waiting for it.
    if (!recovering(id) || retries.has(id)) return
    retries.set(id, setTimeout(() => {
      retries.delete(id)
      if (recovering(id) && getChat(id) && !getChat(id)?.runtimeId) reattach(id, Math.min(30_000, wait * 2))
    }, wait))
  })
}

/**
 * A Hermes came back keeping its chats the other way: in its gateway now, or
 * in its dashboard again (it was set so, and restarted). Each chat's live
 * connection was the other kind's, and so were the questions it was asking:
 * they can't be answered now (the restart ended the reply they were for), so
 * they say they lapsed, and the chat on screen, or one mid-reply, gets back on
 * in the new kind's terms. What waits to be sent goes in those terms too.
 */
function changedKind(hermes: string | null) {
  for (const chat of Object.values(useChats.getState().chats)) {
    if (hermesIds().length > 1 && hermesOf(chat.profile) !== hermes) continue
    const lapsed = chat.items.filter(isAsking)
    for (const i of lapsed) requests.delete(requestKey(chat.id, i.requestId))
    if (chat.runtimeId) {
      runtimeToStored.delete(runtimeKey(chat.runtimeId, hermes))
      parked.delete(runtimeKey(chat.runtimeId, hermes))
    }
    patch(chat.id, (c) => ({
      runtimeId: undefined,
      ...(lapsed.length && {
        status: c.status === 'waiting' ? 'working' : c.status,
        items: c.items.map((i): ChatItem =>
          !isAsking(i) ? i : i.kind === 'clarify' ? { ...i, status: 'missed' } : { ...i, status: 'expired' },
        ),
      }),
    }))
    if (viewing.has(chat.id) || isBusy(chat)) reattach(chat.id)
  }
}

/**
 * Hermes let a chat's live connection go: no page was on it for a while (every
 * one of them dropped off at once, say), or it sat unused. Hermes tells every
 * page, whenever it gets to it. The chat on screen, or one mid-reply, gets back
 * on at once, so the next reply reaches this page from its start; the rest wait
 * until they're used.
 */
function reclaimed(runtimeId: string, hermes = firstHermes()) {
  const key = runtimeKey(runtimeId, hermes)
  const id = runtimeToStored.get(key)
  runtimeToStored.delete(key)
  const chat = id ? getChat(id) : undefined
  // Told after this page got back on: the connection it has now is another one, and stays.
  if (!chat || chat.runtimeId !== runtimeId) return
  patch(chat.id, () => ({ runtimeId: undefined }))
  if (viewing.has(chat.id) || isBusy(chat)) reattach(chat.id)
}

/** What says the agent may have had an answer a card here is still waiting for. */
const MOVED_ON = new Set<string>(['tool.complete', 'message.complete', 'error'])

let wired = false

export function wireChats() {
  if (wired) return
  wired = true
  // Don't wait for the end of a reply, or for a timer the phone may never run.
  const saveOpen = () => {
    for (const id of viewing) {
      const chat = getChat(id)
      if (chat?.ready && !chat.preview && !chat.draft && chat.items.length) void keepChat(chat, readingRow(id))
    }
  }
  document.addEventListener('visibilitychange', () => document.hidden && saveOpen())
  document.addEventListener('freeze', saveOpen)
  window.addEventListener('pagehide', saveOpen)
  // Another tab can take a waiting message. Check again on wake in case
  // storage events were suspended with the page.
  const recheck = (key?: string | null) => {
    for (const chat of Object.values(useChats.getState().chats)) {
      if (key && key !== outboxKey(chat)) continue
      if (!chat.items.some((i) => i.kind === 'next')) continue
      const waiting = waitingHere(chat)
      patch(chat.id, (c) => ({ items: c.items.filter((i) => i.kind !== 'next' || waiting(i.id)) }))
    }
  }
  window.addEventListener('storage', (event) => {
    if (!event.key || event.key.includes(':outbox:')) recheck(event.key)
  })
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && recheck())
  // Each conversation is kept as it comes to rest, to show when it can't be read (state/kept.ts).
  const resting = new Map<string, ReturnType<typeof setTimeout>>()
  useChats.subscribe((now, before) => {
    for (const chat of Object.values(now.chats)) {
      if (chat === before.chats[chat.id] || !chat.ready || chat.status !== 'idle' || !chat.items.length) continue
      clearTimeout(resting.get(chat.id))
      resting.set(
        chat.id,
        setTimeout(() => {
          resting.delete(chat.id)
          const settled = getChat(chat.id)
          if (settled?.ready && !settled.preview && !settled.draft && settled.status === 'idle') void keepChat(settled, readingRow(settled.id))
        }, 1500),
      )
    }
  })
  gateway.onEvent(onEvent)
  gateway.onRequest(onServerRequest)
  // (A Hermes's first word, on this page's first connection to it, changes nothing.)
  gateway.onModel((_model, hermes, was) => was && changedKind(hermes))
  gateway.onEvent((ev) => {
    const id = MOVED_ON.has(ev.type) && ev.session_id && chatOfLive(ev.session_id, ev.hermes)
    if (id) void checkCards(id)
    if (ev.type === 'session.reclaimed') reclaimed(String((ev as { payload?: P }).payload?.session_id ?? ''), ev.hermes)
    if (ev.type === 'approval.cancelled') cancelApprovals((ev as { payload?: P }).payload ?? {}, ev.hermes)
  })
  // After a reconnect, re-attach the chat on screen and any that are busy, so
  // their events flow again (Hermes's client replays anything we missed). The
  // rest are let go: Hermes reaps them, and they re-attach when next used.
  // Back in the foreground, online again, or Hermes back: history that couldn't be read is read now.
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && readUnread())
  window.addEventListener('online', readUnread)
  const isOn = (chat: Chat, hermes: string | null) => hermesIds().length <= 1 || hermesOf(chat.profile) === hermes
  countWorking((hermes) => Object.values(useChats.getState().chats).filter((chat) => isBusy(chat) && isOn(chat, hermes)).length)
  gateway.onState((state, hermes) => {
    for (const id of writing.keys()) {
      const chat = useChats.getState().chats[id]
      if (!chat || isOn(chat, hermes)) flushWords(id)
    }
    if (state !== 'open') return
    readUnread()
    for (const chat of Object.values(useChats.getState().chats)) {
      if (!chat.runtimeId && !recovering(chat.id)) continue
      // Only that Hermes's chats: the others' sockets never dropped.
      if (!isOn(chat, hermes)) continue
      if (viewing.has(chat.id) || isBusy(chat) || recovering(chat.id)) {
        reattach(chat.id)
      } else if (chat.runtimeId) {
        runtimeToStored.delete(runtimeKey(chat.runtimeId, hermes))
        patch(chat.id, () => ({ runtimeId: undefined }))
      }
    }
  })
}
