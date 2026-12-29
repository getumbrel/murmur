// What an approval card says. Hermes asks before risky commands, and it also
// relays requests from connected tools (umbrelOS and other MCP servers): either
// Hermes asking before it uses a tool on a server it doesn't fully trust, or
// the tool itself asking you to confirm. Both arrive with pattern_key
// "mcp_elicitation" and worded for developers ("MCP tool 'delete_files' on
// UNTRUSTED server 'umbrel' wants to run…"), so they're retold here. So does
// Hermes asking before it fills in a saved card ("Fill payment card 'Visa ••••
// 4242' on https://www.bestbuy.com", with the site's details alongside). Checks
// that aren't about a command (a plugin's rule) put a stand-in like "<terminal>
// (plugin approval rule)" where the command goes; that's never shown, only what
// it stands for. A routine the agent wants to set up or change comes that way
// too (routine-approval.ts), as does a change to a file that steers SSH or
// agents, or comes with what would change (write-approval.ts). And a step in
// the agent's browser comes as the script that drives it, which is about the
// site it's on, not the script (browser-approval.ts).

import { readBrowserApproval, siteNames, type BrowserApproval } from './browser-approval.ts'
import { readRoutineApproval, routineNames, type RoutineApproval } from './routine-approval.ts'
import { peopleOf, isSendApproval, readSendApproval, type SendApproval } from './mail-approval.ts'
import { readWriteApproval, writeNames, writeWords, type WriteApproval } from './write-approval.ts'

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
  /** What using the tool costs, for one that has a price: "Costs about 25 credits." */
  price?: string
  /** There's more to it than `command` says: Hermes cut it short, and which call it's for isn't certain. */
  cut?: boolean
  /** `command` is a sentence to read, not code. */
  prose?: boolean
  choices: ApprovalChoice[]
  /** The connected tool it's about, so the card goes once its call is over. */
  tool?: string
  /** An email the agent wants to send: the card shows it whole, and asks Send or Don't send. */
  email?: SendApproval
  /** A saved card the agent wants to fill in: the card shows the site and the card. */
  payment?: CardPayment
  /** Routines the agent wants to set up, or one it wants to change: the card shows each, and when it runs. */
  routine?: RoutineApproval
  /** A step in the agent's browser: the card shows which site it's on, and the script only when asked. */
  browser?: BrowserApproval
  /** A change to files Hermes guards: the card shows each, and what changes in it. */
  write?: WriteApproval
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
  /** The chat's tool calls under way: the one waiting on this is among them, once it has started. */
  calls?: Iterable<ToolCall>
  /** What Hermes sends with a card fill: the card, the page's origin, its site, and whether a card has gone there. */
  payment?: unknown
  /** The routines on a card for several, by Hermes's numbers. */
  jobs?: unknown
  /** What changes in a file it asks to edit: its path and a diff. */
  fileDiff?: unknown
}

// What Hermes adds for a tool with a price: "This call goes past the chat's spend limit. Costs about 25 credits. …"
const PRICE = /wants to run\. ((?:This call goes past|Costs|Spend limit|This chat has used) .*?\.) (?:This tool is|Server-declared)/
// And what it's asked with, which Hermes cuts short past 1,200 characters. (Without any, it says nothing of them.)
const ARGUMENTS = /\n\nArguments:\n(\{[\s\S]*?)(\n\.\.\. \[arguments truncated\])?$/
// What Hermes puts in place of a password, a number or a run of spaces it leaves out of those.
const LEFT_OUT = /"\*{3}"|\*{3,}|\.{3}|«redacted[^»]*»|\[REDACTED[^\]]*\]| ?⟨[^⟩]*⟩ ?/
const UNTRUSTED = /^MCP tool '([^']+)' on UNTRUSTED server '([^']+)'/
// Hermes's card fill: "Fill payment card 'Visa •••• 4242' on https://www.bestbuy.com".
const PAYMENT = /^Fill payment card '(.+)' on ([a-z][a-z0-9+.-]*:\/\/\S+)$/
const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i
// And its words about it, for a gateway Hermes, which sends no keys: a command can be worded like a
// card fill, but what Hermes says of a command is its own (the check that caught it), never these.
const CARD_FILL = /^The agent wants to enter your saved card details/
// What Hermes says when a plugin asks without giving a reason.
const NO_REASON = /^Plugin requires approval for (\S+)$/
// A stand-in, not a command: "<terminal> (plugin approval rule)".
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
  calls,
  payment,
  jobs,
  fileDiff,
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
      ...askedWith(command, calls),
      price: PRICE.exec(command ?? '')?.[1],
      choices: ONCE,
      tool,
    }
  }
  const card = patternKeys.includes('mcp_elicitation') || (!patternKeys.length && CARD_FILL.test(description ?? ''))
    ? cardPayment(command, payment)
    : undefined
  if (card) return paying(card, who)
  if (patternKeys.includes('mcp_elicitation')) {
    return { title: `${who} needs your OK`, command: command || description, prose: true, choices: ONCE }
  }
  const asked = choices?.length ? choices : (['once', 'always', 'deny'] as ApprovalChoice[])
  const browser = readBrowserApproval({ command, description, patternKeys })
  if (browser) {
    return {
      title: `${who} wants to use its browser`,
      command: siteNames(browser) || undefined,
      prose: true,
      choices: asked,
      browser,
    }
  }
  const write = readWriteApproval({ command, description, patternKeys, fileDiff })
  if (write) {
    return {
      title: `${who} wants to ${writeWords(write)}`,
      command: writeNames(write) || undefined,
      prose: true,
      ...(write.cut && { cut: true }),
      choices: asked,
      write,
    }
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

/** Paying with a saved card, on the site it's filled in on. */
export const paying = (payment: CardPayment, who = 'Your agent') => ({
  title: `${who} wants to pay with your card`,
  command: payment.host,
  prose: true,
  choices: ONCE,
  payment,
})

/** A page's host, from its origin. */
export const hostOf = (origin: string) => origin.replace(SCHEME, '')

/** The card and the site a card fill names: Hermes's details when it sends them, else its words. */
function cardPayment(command: string | undefined, details: unknown): CardPayment | undefined {
  const said = PAYMENT.exec(command ?? '')
  if (!said) return undefined
  const d = (details && typeof details === 'object' ? details : {}) as Record<string, unknown>
  const origin = typeof d.origin === 'string' ? d.origin : said[2]
  return {
    card: typeof d.card === 'string' && d.card ? d.card : said[1],
    host: hostOf(origin),
    ...(typeof d.site === 'string' && d.site && { site: d.site }),
    ...(typeof d.first_time === 'boolean' && { first: d.first_time }),
  }
}

/** Whether a tool call is the one an approval names (calls carry a server prefix: "mcp__umbrel__delete_files"). */
export const isCallTo = (name: string, tool: string) => name === tool || name.endsWith(`__${tool}`)

/** What a call will act on: its arguments, or Hermes's own preview of it. */
const detailOf = (call: ToolCall) => summarize(call.args) ?? (call.context?.trim() || undefined)

/** The arguments a question about a connected tool came with, and whether they're cut short. */
function argumentsOf(command = '') {
  const [, text = '{}', cut] = ARGUMENTS.exec(command) ?? []
  // Hermes spells out characters that don't show, some in ways JSON doesn't have (\xad).
  const plain = text.replace(/\\(?:x([\da-f]{2})|u([\da-f]{4})|U([\da-f]{8})|.)/g, (as, x, u, U) => {
    const code = parseInt(x ?? u ?? U, 16)
    return code > 0x7e && code <= 0x10ffff ? String.fromCodePoint(code) : as
  })
  return { text: plain, cut: !!cut }
}

/**
 * Whether a call can be the one a question is about. Hermes doesn't say which it is, and an agent can
 * call one tool several times at once, so it goes by what the call was given, as far as both are known.
 */
export function canBeAbout(call: ToolCall, tool: string, command?: string) {
  if (!isCallTo(call.name, tool)) return false
  if (!UNTRUSTED.test(command ?? '') || !call.args) return true
  const { text, cut } = argumentsOf(command)
  const given = JSON.stringify(call.args, null, 2)
  const [start, ...rest] = text.split(LEFT_OUT)
  if (!given.startsWith(start)) return false
  let at = start.length
  const end = cut ? '' : rest.pop()
  for (const part of rest) {
    const found = given.indexOf(part, at)
    if (found < 0) return false
    at = found + part.length
  }
  return end === undefined ? at === given.length : given.length - end.length >= at && given.endsWith(end)
}

/** Hermes shortens very long arguments in a step too (each to 4,096 characters, and 64 of them), without saying so. */
const isWhole = ({ args }: ToolCall) => JSON.stringify(args).length < 4096 && Object.keys(args!).length < 64

/**
 * What a connected tool is asked with. The call says it best, with nothing cut or left out, but only when
 * every call it can be about says the same; otherwise it's what Hermes sent with this very question.
 */
export function askedWith(command: string | undefined, calls: Iterable<ToolCall> = []): Pick<ApprovalText, 'command' | 'cut'> {
  const { text, cut } = argumentsOf(command)
  const about = [...calls].filter((call) => canBeAbout(call, toolAsked(command)!, command))
  const [detail, ...others] = new Set(about.map(detailOf))
  if (about.length && !others.length && about.every((call) => call.args)) return { command: detail, cut: (cut && !about.every(isWhole)) || undefined }
  const whole = cut ? undefined : parsed(text)
  return { command: summarize(whole ?? readable(text)), cut: !whole || undefined }
}

function parsed(json: string): unknown {
  try {
    return JSON.parse(json)
  } catch {
    return undefined
  }
}

/** As much as reads of arguments cut short, by their names still, so a password among them stays hidden. */
function readable(json: string): unknown {
  // A number that stops there may have gone on: never "12" of 1200.
  let said = json.replace(/[-+.\w]+$/, (last) => (openIn(json).startsWith('"') ? last : ''))
  for (const cut = said; said; said = said.slice(0, -1)) {
    const ends = openIn(said)
    const value = parsed(said + (said === cut && ends.startsWith('"') ? '…' : '') + ends)
    if (value) return value
  }
}

/** What would close the text, lists and objects still open at the end of some JSON. */
function openIn(json: string) {
  let ends = ''
  for (const [mark] of json.matchAll(/\\.|["{}[\]]/g)) {
    const quoted = ends.startsWith('"')
    if (mark === '"') ends = quoted ? ends.slice(1) : mark + ends
    else if (quoted || mark.startsWith('\\')) continue
    else ends = mark === '{' ? `}${ends}` : mark === '[' ? `]${ends}` : ends.slice(1)
  }
  return ends
}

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

/** Each argument given, by its name: the ones inside another too, unless that one's a secret. */
function* each(args: object): Generator<[name: string, value: unknown]> {
  for (const [name, value] of Object.entries(args)) {
    if (value == null || value === '') continue
    if (typeof value !== 'object' || isSecret(name)) yield [name, value]
    else if (!Array.isArray(value)) yield* each(value)
    else if (value.every((v) => typeof v !== 'object')) yield [name, value]
    else for (const v of value) yield* each({ [name]: v })
  }
}

/** An argument as a card shows it: a path or a name by itself, a number by what it counts. */
function shown(name: string, value: unknown) {
  if (typeof value === 'string') return value.trim()
  if (!Array.isArray(value)) return `${words(name)}: ${value}`
  return value.length > 3 ? `${value.slice(0, 3).join(', ')} and ${value.length - 3} more` : value.join(', ')
}

/** What a tool call will act on: each path, name or value it was given, since that's what the person says yes to. */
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
  // Named, never quoted: a "token" can be the coin that's being sent.
  const secrets = new Set<string>()
  for (const [name, value] of each(a)) {
    // (One Hermes hid itself, too.)
    if (isSecret(name) || value === '***') secrets.add(words(name))
    else parts.push(shown(name, value))
  }
  if (secrets.size) parts.push(`${[...secrets].join(', ')}: hidden`)
  return parts.filter(Boolean).join(' · ') || undefined
}
