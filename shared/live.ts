// What a phone knows about an agent at work. Only the state, numbers and
// a short question digest may travel in the clear. The page and the server read the same approval.

import { sha256 } from '@noble/hashes/sha2.js'
import { callPriority, terminalRules } from './terminal-rules.ts'
import { approvalText, type ApprovalChoice } from './approval-text.ts'
import { isSendApproval } from './mail-approval.ts'
import { askText, clip } from './notes.ts'

export type LiveAsk = { key: string; words: string; answers?: ['once', 'deny'] }
export type LiveWait = { id: string; now?: false }
export type LiveDetail = { v: 1; ask?: LiveAsk; doing?: string; wait?: LiveWait }
export type LiveState = 'working' | 'asking' | 'done' | 'waiting' | 'gone'
export type LiveSelection = { state: LiveState; rev: number; until?: number; q?: string; detail?: LiveDetail }
export type LiveContent = { state: LiveState; rev?: number; q?: string; sealed?: string; until?: number }
export type LiveAgent = { id: string; name: string; hue: number; seed: string }
// After a restart the phone can dismiss by destination even if the
// conversation and the agent's identity are no longer available.
export type LiveWithdrawal = { state: 'gone'; tag: string; hermes: string; rev: number }
export type LiveMessage = {
  q?: string
  silent?: true
  tag: string
  hermes?: string
  rev?: number
  state: LiveState
  until?: number
  detail?: LiveDetail
  agent: LiveAgent
  title: string
  href: string
  since: number
}

// A device can retire old answers before it has opened the new detail.
// This digest never authorizes a press.
export function questionTag(key: string) {
  const bytes = sha256('murmur-live-q-1 ' + key).subarray(0, 16)
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export type AskSource = { hermes: string; chat: string }

/** A press names the complete decision, even when the card shows just
 * its first line. Object field order can change on replay. Keep list order. */
export function askKey(source: AskSource, id: string, params: Record<string, unknown>, method = 'approval') {
  const { session_id: _runtime, timeout_s: _timeout, ...decision } = params
  const text = JSON.stringify([source.hermes, source.chat, method, id, decision], (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, value[k]]))
      : value)
  return btoa(String.fromCharCode(...sha256(text))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

// The dashboard names its rule twice. The gateway needs an independently
// checked terminal step before the rule text can mean the same thing.
function terminalCheck(p: Record<string, unknown>, rules: ReadonlySet<string> | undefined, terminal?: boolean) {
  if (!rules) return false
  if (p.gateway) return !!terminal && p.kind === 'approval' &&
    p.pattern_key === undefined && p.pattern_keys === undefined && p.tool_name === undefined &&
    !p.tool && !p.edit && !p.file_diff && !p.email && !p.mail && typeof p.description === 'string' && rules.has(p.description) &&
    Number.isSafeInteger(p.execution_generation) && Array.isArray(p.choices) && p.choices.length === 4 &&
    ['once', 'deny', 'session', 'always'].every((choice) => (p.choices as unknown[]).includes(choice))
  return typeof p.pattern_key === 'string' && rules.has(p.pattern_key) &&
    Array.isArray(p.pattern_keys) && p.pattern_keys.length === 1 && p.pattern_keys[0] === p.pattern_key &&
    (p.kind === undefined || p.kind === 'command') && (p.tool_name === undefined || p.tool_name === 'terminal') &&
    !p.tool && !p.edit && !p.file_diff && !p.email && !p.mail
}

export function oldestAsk<T>(items: readonly T[], read: (item: T) => (LiveAsk & { priority?: boolean }) | undefined) {
  return items.find((item) => {
    const ask = read(item)
    return ask?.answers || ask?.priority
  }) ?? items.find((item) => read(item))
}

// Don't split a character at the note's edge. A lone surrogate in JSON
// would keep the widget from decoding even the words that did fit.
const lineOf = (text: string) => clip(text.replace(/\s+/g, ' ').trim()).replace(/[\ud800-\udbff]…$/, '…')
const UNSPECIFIC = /^(?:(?:.* )?needs? your OK|OK|allow|approve|confirm|continue|proceed|approval required|run a command)[.!?]*$/i

/** Local ordering for the call's stage and voice. No bridge controls. */
export function pageAsk(id: string, p: Record<string, unknown>, source: AskSource & { version?: string }) {
  const card = describeAsk(id, 'approval', p, source, !p.gateway && terminalCheck(p, source.version ? terminalRules(source.version) : callPriority))
  if (!card) return
  const { answers, ...ask } = card
  return answers ? { ...ask, priority: true } : ask
}

export function liveAsk(id: string, method: string, p: Record<string, unknown>, source: AskSource & { version?: string; terminal?: boolean }) {
  const checked = terminalCheck(p, terminalRules(source.version), source.terminal)
  return describeAsk(id, method, p, source, !!checked)
}

/** Read the request itself. A clipped command, a stand-in and a card whose
 * preview matters all need opening before the person can say yes. */
function describeAsk(id: string, method: string, p: Record<string, unknown>, source: AskSource, checked: boolean): LiveAsk | undefined {
  const fallback = askText(method, p)
  if (!fallback || !id) return undefined
  const key = askKey(source, id, p, method)
  const plain = { key, words: lineOf(fallback) }
  if (method !== 'approval') return plain
  const patternKeys = [...(Array.isArray(p.pattern_keys) ? p.pattern_keys.map(String) : []), ...(typeof p.pattern_key === 'string' ? [p.pattern_key] : [])]
  const raw = typeof p.command === 'string' ? p.command : ''
  const command = raw.trim()
  const description = typeof p.description === 'string' ? p.description.trim() : ''
  const choices = Array.isArray(p.choices) ? p.choices as ApprovalChoice[] : undefined
  const card = approvalText({ command, description, choices, patternKeys, payment: p.payment, fileDiff: p.file_diff })
  if (card.email || card.payment || p.payment || isSendApproval(patternKeys) || /^Send an email from /.test(description) ||
    /^Fill payment card /.test(command) || /^The agent wants to enter your saved card details/.test(description) ||
    /^<(?:email_send|(?:fill_)?(?:payment_)?card|card_fill|payment)(?:[ >_]|$)/i.test(command) ||
    card.tool === 'email_send' || p.tool_name === 'email_send') return { key, words: 'Needs your OK' }

  if (card.routine) return plain
  const action = card.title.replace(/^Your agent wants to /, '')
  const generic = card.title === 'Your agent needs your OK'
  // (A connected tool by what it does alone. What it was given can be a password to type, and a locked phone shows this.)
  const line = card.tool || (!generic && action !== 'run a command')
    ? [action.replace(/^./, (c) => c.toUpperCase()), !card.tool && card.command].filter(Boolean).join(' · ')
    : card.command || ''
  const words = lineOf(line)
  if (!words || UNSPECIFIC.test(words)) return { key, words: 'Needs your OK' }
  const ordinary = action === 'run a command' && card.command === command && !command.startsWith('<')
  const identified = /^[!-~]+$/.test(id) && typeof p.request_id === 'string' && /^[!-~]+$/.test(p.request_id) &&
    (p.execution_generation === undefined || (Number.isSafeInteger(p.execution_generation) && Number(p.execution_generation) >= 0))
  const whole = raw === command && raw === words && words.length <= 90 && /^[ -~]+$/.test(raw) &&
    !/  |[^ ]{41}|\?$|\.\.\.|\[REDACTED\]/.test(words) && !/^MCP tool '/.test(command)
  return checked && ordinary && !card.prose && !card.tool && whole && identified && !!source.hermes && !!source.chat &&
    choices?.includes('once') && choices.includes('deny')
    ? { key, words, answers: ['once', 'deny'] }
    : { key, words }
}
