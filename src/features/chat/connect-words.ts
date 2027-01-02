// What a connect card says (connect-card.tsx): what the agent asks for, what a
// yes means, and how it went, in the person's words. Hermes's own about a
// failure ("[Errno 2] No such file…") are read for what they mean, never shown.

import { FINISH_THERE, SIGN_IN_OPENS } from '@/features/apps/parts'
import { appName } from '@/features/apps/marks'
import { brandOf } from '@/features/vault/site-icon'
import { askedName } from '@/state/hosted-apps-names'
import { CANT_MOVE, type ChatConnectTarget, type Stage } from '@/state/hosted-apps-chat'
import { problemOf } from '@/state/mcp-servers'
import { inWords } from '@shared/words.ts'

/** One of a card's, and where it's at. */
export type Row = { t: ChatConnectTarget; stage: Stage }

/** `yes`: what the go-ahead says, when there's one. */
export type Words = { title: string; body?: string; yes?: string }

/**
 * An address's host, and what's around it: "https://mcp.linear.app/mcp" is "mcp.linear.app" and "/mcp". Before it, only
 * what isn't usual: that it's plain http, or a name to sign in with, which can read like a host. Null for one that can't be read.
 */
export function partsOf(address: string) {
  const [, scheme, who = '', host, rest] = /^(https?:\/\/)([^/?#]*@)?([^/?#]+)(.*)$/i.exec(address) ?? []
  return host ? { before: (/^https:/i.test(scheme) ? '' : scheme) + who, host: spelled(host), rest: rest === '/' ? '' : rest } : null
}

/** A host in the letters it's looked up by, as a browser has it: one with a Cyrillic "і" doesn't pass for linear.app. */
function spelled(host: string) {
  if (/^[!-~]+$/.test(host)) return host
  try {
    return new URL(`https://${host}`).host
  } catch {
    return host
  }
}

/** Whose address a server's is, when it's one Murmur knows: a brand's name can be put in anyone's. */
export const brandAt = ({ launch }: Pick<ChatConnectTarget, 'launch'>) =>
  launch?.kind === 'remote' ? brandOf(partsOf(launch.target)?.host ?? '') : undefined

const SHOUTED = new Set(['ai', 'api', 'aws', 'db', 'id', 'ip', 'mcp', 'sql', 'ssh', 'uri', 'url'])

/** A key by what it is: "NOTES_API_KEY" → "Notes API key". */
export function keyName(env: string) {
  const [first = env, ...rest] = env.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  return [SHOUTED.has(first) ? first.toUpperCase() : appName(first), ...rest.map((w) => (SHOUTED.has(w) ? w.toUpperCase() : w))].join(' ')
}

/**
 * What the card says about the one it's at. `others`: the rest it still waits on. `waiting`: Hermes still holds the
 * agent's turn for it; a sign-in it couldn't wait for ends with asking the agent again.
 */
export function wordsFor({ t, stage }: Row, { agent, signsIn, waiting, others = [] }: { agent: string; signsIn: boolean; waiting: boolean; others?: Row[] }): Words {
  const name = askedName(t)
  const program = t.launch?.kind === 'stdio'
  const then = waiting ? `${agent} carries on` : `ask ${agent} again`
  switch (stage) {
    case 'ask':
      return asking(t, name, agent, signsIn)
    case 'sign-in':
      // (One that failed was tried without: Hermes won't wait for a sign-in it didn't know of.)
      if (t.kind !== 'connector')
        return {
          title: `Sign in to ${name}?`,
          body: t.state === 'failed' && t.action === 'install' ? `It wants to know who’s asking. Sign in, then ask ${agent} again.` : `Sign in, and ${agent} can use it.`,
          yes: 'Sign in',
        }
      return {
        title: `Connect ${inWords([name, ...others.map((r) => askedName(r.t))])}?`,
        body: `Through Nous Research. Sign in, and ${agent} carries on.`,
        yes: `Connect ${name}`,
      }
    case 'opened':
      return { title: `Sign in to ${name}`, body: `${FINISH_THERE}, ${waiting ? 'and' : 'then'} ${then}.`, yes: 'Open it again' }
    case 'blocked':
      return { title: `Sign in to ${name}`, body: `Then ${then}.`, yes: 'Continue' }
    case 'starting':
      if (signsIn) return { title: `Connecting ${name}…`, body: SIGN_IN_OPENS }
      return {
        title: `${UNDER_WAY[t.action] ?? (t.launch?.previous_target ? 'Changing' : t.update ? 'Setting up' : program ? 'Adding' : 'Connecting')} ${name}${ENDS[t.action] ?? ''}…`,
        body: !t.launch ? undefined : program ? 'Starting it can take a minute.' : 'This can take a few seconds.',
      }
    case 'failed':
      return { ...failing(t, name, agent), yes: t.trouble === CANT_MOVE ? undefined : 'Try again' }
    default:
      return wentWell([{ t, stage }], agent, waiting)
  }
}

const UNDER_WAY: Partial<Record<ChatConnectTarget['action'], string>> = {
  enable: 'Turning',
  disable: 'Turning',
  remove: 'Removing',
  authorize: 'Checking the key for',
}
const ENDS: Partial<Record<ChatConnectTarget['action'], string>> = { enable: ' on', disable: ' off' }

function asking(t: ChatConnectTarget, name: string, agent: string, signsIn: boolean): Words {
  switch (t.action) {
    case 'enable':
      return { title: `Turn ${name} back on?`, body: `${agent} can use it again.`, yes: 'Turn it on' }
    case 'disable':
      return { title: `Turn ${name} off?`, body: `${agent} can’t use it until it’s back on.`, yes: 'Turn it off' }
    case 'remove':
      return { title: `Remove ${name}?`, body: `${agent} won’t be able to use it. You can add it again any time.`, yes: 'Remove' }
    case 'authorize':
      return t.keys.length > 1
        ? { title: `Give ${name} new keys?`, body: `${agent} needs them to use ${name}.`, yes: 'Save' }
        : { title: `Give ${name} a new key?`, body: `${agent} needs it to use ${name}.`, yes: 'Save' }
  }
  if (!t.launch) return { title: `Add ${name}?`, body: `${agent} didn’t say what it would run, or where it is, so it can’t be added from here.` }
  const program = t.launch.kind === 'stdio'
  const reach = program ? `It’s a program that runs alongside ${agent} and can reach anything ${agent} can.` : `${agent} can use everything it offers.`
  if (t.update && !t.launch.previous_target)
    return { title: `Set up ${name} again?`, body: `${agent} already has it, ${program ? 'with this same command' : 'at this same address'}.`, yes: 'Set it up' }
  if (t.update) return { title: `Change ${name}?`, body: `${reach} Change it only if you trust the new one.`, yes: 'Change it' }
  if (program) return { title: `Add ${name}?`, body: `${reach} Add it only if you trust it.`, yes: 'Add it' }
  return {
    title: `Connect ${name}?`,
    body: signsIn && brandAt(t) ? `Sign in, and ${agent} carries on.` : `${reach} Connect it only if you trust it.`,
    yes: signsIn ? 'Sign in' : 'Connect',
  }
}

function failing(t: ChatConnectTarget, name: string, agent: string): Words {
  const again = 'Something went wrong. Try again in a moment.'
  const title = `Couldn’t ${t.launch?.previous_target ? 'change' : 'connect'} ${name}`
  // Murmur's own words, which can begin as the title does.
  if (t.trouble) return { title, body: t.trouble.replace(`${title}. `, '') }
  switch (t.action) {
    case 'connect':
    case 'reconnect':
      return { title: `${name} didn’t finish connecting`, body: `Sign in again, and ${agent} carries on.` }
    case 'disable':
      return { title: `Couldn’t turn ${name} off`, body: again }
    case 'remove':
      return { title: `Couldn’t remove ${name}`, body: again }
  }
  if (t.launch?.kind === 'stdio') return { title: `${name} didn’t start`, body: whyNot(t, agent) ?? again }
  return { title, body: whyNotReached(t, agent) ?? again }
}

/** Why a program didn't start, where what Hermes heard says so. */
function whyNot({ detail, keys }: ChatConnectTarget, agent: string) {
  if (/required credential/i.test(detail)) return 'It needs its key first.'
  if (keys.length && /\b40[13]\b|unauthori[sz]ed|forbidden|invalid.{0,20}(key|token)/i.test(detail)) return WRONG_KEY
  if (/no such file|not found|not installed|enoent/i.test(detail)) return `Something it needs is missing where ${agent} runs.`
  if (/timed? ?out|timeout/i.test(detail)) return 'It took too long to get ready.'
  if (/connection closed|exited|broken pipe/i.test(detail)) return `It stopped before it was ready.${keys.length ? ' Check the key is copied whole.' : ''}`
}

const WRONG_KEY = 'It didn’t take that key. Check it’s copied whole.'

/** Why a server wasn't reached, where what Hermes heard says so. */
function whyNotReached({ detail, keys }: ChatConnectTarget, agent: string) {
  if (!detail) return
  switch (problemOf(detail, keys.length > 0)) {
    case 'key':
      return 'It wants a sign-in, or a key.'
    case 'wrong-key':
      return WRONG_KEY
    case 'website':
      return 'There’s a website at that address, not an MCP server.'
    case 'not-there':
      return 'There’s no MCP server at that address.'
    case 'unreachable':
      return `${agent} can’t reach it. Check that it’s on.`
  }
}

/** How it went, for the ones that did. */
export function wentWell(rows: Row[], agent: string, waiting: boolean): Words {
  const names = inWords(rows.map((r) => askedName(r.t)))
  const body = waiting ? 'It’s carrying on.' : 'Ask it again.'
  const [{ t }] = rows
  if (t.action === 'disable') return { title: `Turned ${names} off`, body: `${agent} is carrying on.` }
  if (t.action === 'remove') return { title: `Removed ${names}`, body: `${agent} is carrying on.` }
  if (rows.every((r) => r.t.silent)) return { title: `${names} ${rows.length > 1 ? 'are' : 'is'} added`, body: `But ${agent} couldn’t reach ${rows.length > 1 ? 'them' : 'it'} just now.` }
  return { title: `${agent} can use ${names}`, body }
}
