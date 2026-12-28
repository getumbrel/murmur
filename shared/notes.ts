// What a notification says. Murmur's server notices what agents do and tells
// the person's devices (server/watch.ts); the wording lives here, pure, so it
// reads the same everywhere and is easy to test (notes.test.ts).

import type { LiveAgent } from './live.ts'
import { browserAskLine, readBrowserApproval } from './browser-approval.ts'
import { proseOf } from './message.ts'
import { readRoutineApproval, routineAskLine } from './routine-approval.ts'
import { saysNothing, withoutSilence } from './silence.ts'
import { isYours, type Marked } from './wake.ts'
import { readWriteApproval, writeAskLine } from './write-approval.ts'

export type Note = {
  title: string
  body: string
  /** One per chat or group, so a newer note replaces the one before it. */
  tag: string
  /** Where clicking it goes. */
  href: string
  /** Whose it is. A locked Android phone says that much, with its Buddy: a routine's title can be private. */
  agent?: LiveAgent
  /** The agents of yours it's from, by profile: the one, or everyone in a group. A device that leaves them all out isn't told. */
  from: string[]
}

/** Lines a phone shows whole, and a push carries easily (a routine's title can be its whole prompt). */
const LIMIT = { title: 60, body: 140 }

export const clip = (text: string, limit = LIMIT.body) => (text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text)
const title = (text: string) => clip(text.replace(/\s+/g, ' ').trim(), LIMIT.title)

/** A reply's first line, as plain words: no files, code, markdown or rules. */
export function firstLine(markdown: string) {
  const prose = proseOf(markdown).replace(/```[\s\S]*?(?:```|$)/g, '\n')
  for (const raw of prose.split('\n')) {
    const line = raw
      .replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\*\*|__|~~|`/g, '')
      .replace(/(^|[\s(])[*_](\S(?:[^*_]*\S)?)[*_](?=[\s).,!?:;]|$)/g, '$1$2')
      .replace(/\|/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    // Table rules and horizontal rules say nothing.
    if (line && !/^[-*_=:\s]+$/.test(line)) return clip(line)
  }
  return ''
}

// ── Where a note goes ───────────────────────────────────────────────────────

/** A chat's tag, which is also how a tab says it's looking at that chat. A routine's run is a chat too. */
export const chatTag = (chatId: string) => `murmur:chat:${chatId}`
export const groupTag = (groupId: string) => `murmur:group:${groupId}`

export const chatHref = (chat: { id: string; profile: string }) =>
  `/chat/${encodeURIComponent(chat.profile)}/${encodeURIComponent(chat.id)}`
const groupHref = (groupId: string) => `/group/${encodeURIComponent(groupId)}`

// ── Replies ─────────────────────────────────────────────────────────────────

/** A message as Hermes stores it. */
export type StoredMessage = Partial<Marked>

/**
 * An agent finished replying in a chat: titled with its name, quoting the
 * reply's first line. Nothing when it never answered the last message (it was
 * stopped, or failed), which the person either did themselves or will see, nor
 * when it had nothing to say: Hermes hid its last words, or they're only a
 * marker (silence.ts). What it had told you by then is still quoted, but not
 * words to itself in a turn you didn't begin. `messages` are oldest first.
 */
export function replyNote(name: string, chat: { id: string; profile: string }, messages: StoredMessage[]): Note | null {
  const asked = messages.findLastIndex((m) => m.role === 'user')
  const answer = messages.slice(asked + 1).filter((m) => m.role === 'assistant')
  const last = answer.at(-1)
  if (!last) return null
  const said = answer.findLast((m) => m.display_kind !== 'hidden' && withoutSilence(m.content ?? '').trim())?.content ?? ''
  const silent = last.display_kind === 'hidden' || saysNothing(last.content ?? '')
  const woken = asked >= 0 && !isYours({ ...messages[asked], role: 'user' })
  if (silent && (woken || !said)) return null
  return { title: title(name), body: firstLine(said) || 'Finished', tag: chatTag(chat.id), href: chatHref(chat), from: [chat.profile] }
}

// ── Asks ────────────────────────────────────────────────────────────────────

export type SecretAsk = 'login' | 'code' | 'key'

/** One line for a masked ask, where the card itself isn't shown: a notification, the agent's status. */
export function secretAskText(item: { ask: SecretAsk; site?: string; skill?: string }) {
  switch (item.ask) {
    case 'login':
      return item.site ? `Needs your login for ${item.site}` : 'Needs a login'
    case 'code':
      return item.site ? `Needs a code for ${item.site}` : 'Needs a sign-in code'
    case 'key':
      return item.skill ? `Needs a key for ${item.skill}` : 'Needs a key'
  }
}

/** Hermes's masked asks, by the method it asks with. */
export const SECRET_ASKS: Record<string, SecretAsk> = { 'vault.save_login': 'login', 'vault.code': 'code', secret: 'key' }

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const record = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})
/** The rules an approval is asked by, as Hermes names them. */
const keysOf = (params: Record<string, unknown>) =>
  [params.pattern_key, ...(Array.isArray(params.pattern_keys) ? params.pattern_keys : [])].filter((k) => typeof k === 'string')

/**
 * The command an approval asks to run, when it's Hermes's own check before a
 * risky one. Not a connected tool, a saved card, an email or a plugin's rule
 * (their keys say so, or a stand-in takes the command's place): those need
 * their card to be understood (src/features/chat/approval-text.ts).
 */
function commandAsked(params: Record<string, unknown>): string | undefined {
  const command = text(params.command)
  const keys = keysOf(params)
  if (!command || /^<[^<>]+>(?: \([^()]*\))?$/.test(command) || /^MCP tool '/.test(command)) return undefined
  // A gateway Hermes sends no keys: a card fill is known by what Hermes says of it.
  if (!keys.length && /^The agent wants to enter your saved card details/.test(text(params.description) ?? '')) return undefined
  return keys.some((k) => k === 'mcp_elicitation' || k.startsWith('plugin_rule:')) ? undefined : command
}

/** "Wants to run “…”": a script by its first line, and clipped inside the quotes, so they still close. */
function toRun(command: string) {
  const [first, ...more] = command.split('\n')
  return `Wants to run “${clip(more.length ? `${first.trimEnd()}…` : command, LIMIT.body - 'Wants to run “”'.length)}”`
}

/**
 * What Hermes is asking, in a line: the command it wants to run, the site it
 * wants its browser on, the kind of file it wants to edit, a question, an OK,
 * a login. Undefined for requests Murmur can't answer (a terminal read, a
 * theme pick), which aren't the person's to be told about.
 */
export function askText(method: string, params: Record<string, unknown>): string | undefined {
  if (method === 'approval') {
    const asked = { command: text(params.command), description: text(params.description) }
    const routine = readRoutineApproval({ ...asked, jobs: params.jobs })
    if (routine) return clip(routineAskLine(routine))
    const patternKeys = keysOf(params)
    const browser = readBrowserApproval({ ...asked, patternKeys })
    if (browser) return clip(browserAskLine(browser))
    const write = readWriteApproval({ ...asked, patternKeys })
    if (write) return writeAskLine(write)
    const command = commandAsked(params)
    return command ? toRun(command) : 'Needs your OK'
  }
  if (method === 'clarify') {
    const first = Array.isArray(params.questions) ? record(params.questions[0]).question : params.question
    return clip(text(first) ?? '') || 'Has a question for you'
  }
  const ask = SECRET_ASKS[method]
  if (!ask) return undefined
  return secretAskText({ ask, site: text(params.site), skill: text(record(params.metadata).skill_name) })
}

/** An agent needs the person in a chat. */
export function askNote(name: string, chat: { id: string; profile: string }, ask: string): Note {
  return { title: title(name), body: ask, tag: chatTag(chat.id), href: chatHref(chat), from: [chat.profile] }
}

// ── Routines and groups ─────────────────────────────────────────────────────

/**
 * A routine's run found something: titled with the routine, quoting what it
 * found. It opens the run, or the `chat` the routine reports to.
 */
export function runNote({
  agentId,
  runId,
  routine,
  text,
  chat,
}: {
  agentId: string
  runId: string
  routine: string
  text: string
  chat?: string
}): Note | null {
  const body = firstLine(text)
  if (!body) return null
  const at = chat ?? runId
  return { title: title(routine), body, tag: chatTag(at), href: chatHref({ id: at, profile: agentId }), from: [agentId] }
}

type NotedGroup = { id: string; name: string; members: string[] }

/** A group's round ended with something new from its agents. */
export function groupNote(group: NotedGroup & { lastLine: string }): Note | null {
  if (!group.lastLine || group.lastLine.startsWith('You: ')) return null
  return { title: title(group.name), body: clip(group.lastLine), tag: groupTag(group.id), href: groupHref(group.id), from: group.members }
}

/** One of a group's agents needs the person's OK. */
export function groupAskNote(group: NotedGroup, who: string): Note {
  return { title: title(group.name), body: `${who} needs your OK`, tag: groupTag(group.id), href: groupHref(group.id), from: group.members }
}
