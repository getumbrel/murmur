// What an approval card says. Hermes asks before risky commands, and it also
// relays requests from connected tools (umbrelOS and other MCP servers): either
// Hermes asking before it uses a tool on a server it doesn't fully trust, or
// the tool itself asking you to confirm. Both arrive with pattern_key
// "mcp_elicitation" and worded for developers ("MCP tool 'delete_files' on
// UNTRUSTED server 'umbrel' wants to run…"), so they're retold here. So does
// Hermes asking before it fills in a saved card ("Fill payment card 'Visa ••••
// 4242' on https://www.bestbuy.com", with the site's details alongside). Checks
// that aren't about a command (a plugin's rule, a write to a file that steers
// SSH or agents) put a stand-in like "<terminal> (plugin approval rule)" where
// the command goes; that's never shown, only what it stands for. A routine the
// agent wants to set up or change comes that way too (routine-approval.ts).

import { readRoutineApproval, routineNames, type RoutineApproval } from './routine-approval.ts'
import { peopleOf, isSendApproval, readSendApproval, type SendApproval } from './mail-approval.ts'

export type ApprovalChoice = 'once' | 'session' | 'always' | 'deny'

/**
 * A saved card the agent wants to fill in: which card ("Visa •••• 4242"), the
 * page's host and the name it's registered under ("bestbuy.com"), both as the
 * browser reports them, and whether a card has gone there before. A Hermes
 * from before cards for any website says only the card and the host.
 */
export type CardPayment = { card: string; host: string; site?: string; first?: boolean }

export type ApprovalText = {
  title: string
  /** The exact command, or what the tool will act on. */
  command?: string
  /** `command` is a sentence to read, not code. */
  prose?: boolean
  choices: ApprovalChoice[]
  /** The connected tool it's about, so its details can fill in once the call shows up. */
  tool?: string
  /** An email the agent wants to send: the card shows it whole, and asks Send or Don't send. */
  email?: SendApproval
  /** A saved card the agent wants to fill in: the card shows the site and the card. */
  payment?: CardPayment
  /** Routines the agent wants to set up, or one it wants to change: the card shows each, and when it runs. */
  routine?: RoutineApproval
}

/** A tool call: Hermes's name for it, its arguments and its own one-line preview. */
export type ToolCall = { name: string; args?: unknown; context?: string }

export type Request = {
  /** The agent's name, when there is one. */
  who?: string
  command?: string
  description?: string
  choices?: ApprovalChoice[]
  patternKeys?: string[]
  /** The tool call waiting on this, when it has already started. */
  call?: ToolCall
  /** What Hermes sends with a card fill: the card, the page's origin, its site, and whether a card has gone there. */
  payment?: unknown
  /** The routines on a card for several, by Hermes's numbers. */
  jobs?: unknown
}

const UNTRUSTED = /^MCP tool '([^']+)' on UNTRUSTED server '([^']+)'/
// Hermes's card fill: "Fill payment card 'Visa •••• 4242' on https://www.bestbuy.com".
const PAYMENT = /^Fill payment card '(.+)' on ([a-z][a-z0-9+.-]*:\/\/\S+)$/
const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i
// And its words about it, for a gateway Hermes, which sends no keys: a command can be worded like a
// card fill, but what Hermes says of a command is its own (the check that caught it), never these.
const CARD_FILL = /^The agent wants to enter your saved card details/
// What Hermes says when a plugin asks without giving a reason.
const NO_REASON = /^Plugin requires approval for (\S+)$/
// Writes Hermes asks about, by their pattern key.
const WRITES: Record<string, string> = {
  ssh_config_write: 'edit SSH settings',
  protected_instruction_file: 'edit agent instructions',
}
// And by its words for them, for a Hermes whose gateway keeps its chats: it doesn't send the key.
const WRITE_WORDS: [RegExp, string][] = [
  [/^Write to SSH client config/, WRITES.ssh_config_write],
  [/^Write to protected agent-instruction/, WRITES.protected_instruction_file],
]
// A stand-in, not a command: "<terminal> (plugin approval rule)", "<write to ~/.ssh/config>".
const STAND_IN = /^<[^<>]+>(?: \([^()]*\))?$/
// Each of these is for one call: Hermes doesn't remember a yes for later.
const ONCE: ApprovalChoice[] = ['once', 'deny']

/** The connected tool an approval is about, if it's Hermes asking before using one. */
export const toolAsked = (command?: string) => UNTRUSTED.exec(command ?? '')?.[1]

export function approvalText({
  who = 'Your agent',
  command,
  description,
  choices,
  patternKeys = [],
  call,
  payment,
  jobs,
}: Request, label?: (name: string) => string): ApprovalText {
  // An email (the murmur-mail plugin): every send is its own yes, never "always". A Hermes whose
  // gateway keeps its chats doesn't say which rule asked; then it's the plugin's stand-in for the
  // call (never a command that could run) with the plugin's own description.
  const email =
    isSendApproval(patternKeys) || (!patternKeys.length && STAND_IN.test(command ?? '')) ? readSendApproval(description) : null
  if (email) {
    const to = peopleOf(email.to)
    return {
      title: to ? `Send this email to ${to}?` : 'Send this email?',
      command: email.subject || 'No subject',
      prose: true,
      choices: ONCE,
      tool: 'email_send',
      email,
    }
  }
  // A routine: each is looked at, so never "always" (Hermes would then add every later one unasked).
  const routine = readRoutineApproval({ command, description, jobs })
  if (routine) {
    return {
      title: routine.kind === 'change' ? 'Change this routine?' : routine.routines.length > 1 ? 'Set up these routines?' : 'Set up this routine?',
      command: routineNames(routine),
      prose: true,
      choices: ONCE,
      routine,
    }
  }
  const untrusted = UNTRUSTED.exec(command ?? '')
  if (untrusted) {
    const [, tool, server] = untrusted
    return {
      title: `${who} wants to ${words(tool)} ${placeOf(server)}`,
      command: call && detailOf(call),
      choices: ONCE,
      tool,
    }
  }
  const card = patternKeys.includes('mcp_elicitation') || (!patternKeys.length && CARD_FILL.test(description ?? ''))
    ? cardPayment(command, payment)
    : undefined
  if (card) {
    return {
      title: `${who} wants to pay with your card`,
      command: card.host,
      prose: true,
      choices: ONCE,
      payment: card,
    }
  }
  if (patternKeys.includes('mcp_elicitation')) {
    return { title: `${who} needs your OK`, command: command || description, prose: true, choices: ONCE }
  }
  const asked = choices?.length ? choices : (['once', 'always', 'deny'] as ApprovalChoice[])
  const write = patternKeys.length
    ? patternKeys.map((key) => WRITES[key]).find(Boolean)
    : WRITE_WORDS.find(([said]) => said.test(description ?? ''))?.[1]
  if (write) {
    return { title: `${who} wants to ${write}`, command: /^<write to (.+)>$/.exec(command ?? '')?.[1], choices: asked }
  }
  // A plugin's rule, or any other check that isn't a command: its own words.
  if (patternKeys.some((key) => key.startsWith('plugin_rule:')) || STAND_IN.test(command ?? '')) {
    const tool = NO_REASON.exec(description ?? '')?.[1]
    return {
      title: `${who} needs your OK`,
      command: tool ? label?.(tool) : description || undefined,
      prose: true,
      choices: asked,
    }
  }
  return {
    title: command
      ? `${who} wants to run a command`
      : description
        ? `${who} wants to ${description}`
        : `${who} needs your OK`,
    command,
    choices: asked,
  }
}

/** The card and the site a card fill names: Hermes's details when it sends them, else its words. */
function cardPayment(command: string | undefined, details: unknown): CardPayment | undefined {
  const said = PAYMENT.exec(command ?? '')
  if (!said) return undefined
  const d = (details && typeof details === 'object' ? details : {}) as Record<string, unknown>
  const origin = typeof d.origin === 'string' ? d.origin : said[2]
  return {
    card: typeof d.card === 'string' && d.card ? d.card : said[1],
    host: origin.replace(SCHEME, ''),
    ...(typeof d.site === 'string' && d.site && { site: d.site }),
    ...(typeof d.first_time === 'boolean' && { first: d.first_time }),
  }
}

/** Whether a tool call is the one an approval names (calls carry a server prefix: "mcp__umbrel__delete_files"). */
export const isCallTo = (name: string, tool: string) => name === tool || name.endsWith(`__${tool}`)

/** What a call will act on: its arguments, or Hermes's own preview of it. */
export const detailOf = (call: ToolCall) => summarize(call.args) ?? (call.context?.trim() || undefined)

/** "umbrel" → "on your Umbrel"; any other server by its name. */
function placeOf(server: string) {
  if (/^umbrel(os)?$/i.test(server)) return 'on your Umbrel'
  return `in ${words(server).replace(/^./, (c) => c.toUpperCase())}`
}

/** "delete_files" / "deleteFiles" → "delete files". */
function words(name: string) {
  return name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/[_\-.:\s]+/)
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
}

const SECRET = /pass(word|phrase|code|wd|key)|\b(pass|pwd|pin|t?otp|cvv|cvc|2fa|mfa|psk)\b|secret|token|credential|(api|access|private|license|encryption|signing|ssh) ?key|\b(verification|security|auth|authentication|login|sms|backup|recovery|confirmation|one time) code\b/

/** Whether an argument is a password or the like, by its name ("newPassword", "api_key"): never one to show. */
export const isSecret = (name: string) => SECRET.test(words(name))

/** What a tool call will act on, briefly: its paths, names or values. */
export function summarize(args: unknown): string | undefined {
  let a = args
  if (typeof args === 'string') {
    try {
      a = JSON.parse(args)
    } catch {
      return args.trim() || undefined
    }
  }
  if (!a || typeof a !== 'object' || Array.isArray(a)) return undefined
  const parts: string[] = []
  for (const [key, value] of Object.entries(a as Record<string, unknown>)) {
    if (isSecret(key)) continue
    if (typeof value === 'string' && value.trim()) parts.push(value.trim())
    else if (Array.isArray(value)) {
      const items = value.filter((v): v is string => typeof v === 'string')
      if (items.length)
        parts.push(items.length > 3 ? `${items.slice(0, 3).join(', ')} and ${items.length - 3} more` : items.join(', '))
    } else if (typeof value === 'number' || typeof value === 'boolean') parts.push(`${words(key)}: ${value}`)
    if (parts.length === 2) break
  }
  return parts.join(' · ') || undefined
}
