// How to read what an agent wants to set up or change as a routine. Since
// Hermes 1.1 it asks first, on a card worded for people who run a terminal
// ("Schedule "Water the plants" (0 8 * * *, first run Sat Dec 26 08:00 UTC,
// runs until you stop it): Remind me to…; only looks things up, never acts;
// runs on your main model, …; results go to inbox"). Its parts are told in
// Murmur's words, and whatever isn't recognized stays in the request, where
// it's read in full (tools/cronjob_consent.py).

/** The first Hermes that asks before it keeps a routine an agent came up with, whatever a chat says about asking. */
export const ASKS_SINCE = '1.1.0'

/** When it runs, as Hermes keeps a schedule (src/features/routines/schedule.ts reads it). */
export type AskedSchedule = { kind: 'cron'; expr: string } | { kind: 'interval'; minutes: number } | { kind: 'once'; run_at: string }

export type AskedRoutine = {
  name: string
  schedule?: AskedSchedule
  /** Its first run on the agent's clock, with no zone: "2026-12-26T08:00". "2026-12-26T08:00Z" where that clock is still on UTC. */
  first?: string
  /** It stops by itself after this many runs. */
  times?: number
  /** How late a run may start: "1h". */
  late?: string
  /** What the agent is asked to do each time, and anything else Hermes says of it. */
  prompt: string
  /** What it uses besides looking things up, by Hermes's names; 'all' for everything the agent has, none for nothing. */
  tools?: string[] | 'all'
  /** Where what it finds goes, when that's somewhere besides Murmur ("telegram:123"). */
  sendsTo?: string
}

/** One thing a change changes: Hermes's word for it, and what it was and becomes. */
export type RoutineChange = { field: string; was: string; now: string }

export type RoutineApproval =
  /**
   * `pick`: it's one card for several, and an answer says which to keep. `offered`: it's Hermes's own idea,
   * to do again what a reply just did (1.1.2, cron/routine_offer.py). Nothing in the reply speaks of it.
   */
  | { kind: 'new'; routines: AskedRoutine[]; pick: boolean; offered?: true }
  | { kind: 'change'; name: string; changes: RoutineChange[]; /** Its next run then. */ next?: string }

// The stand-in Hermes puts where a command goes. A terminal could never run it.
const ASKED = /^<cronjob_manage> \((schedule|change) "([\s\S]*)"\)$/
/** Why Hermes asks, when it's its own idea. Otherwise it quotes what you said. */
const OFFERS = '\nWhy: you just had this done once'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
// The days Hermes takes in one word, as cron has them.
const TOGETHER: Record<string, string> = { day: '*', daily: '*', everyday: '*', weekday: '1-5', weekdays: '1-5', weekend: '0,6', weekends: '0,6' }

/** The routines an approval asks to set up, or the one it asks to change. Undefined when it isn't about one. */
export function readRoutineApproval(
  { command, description = '', jobs }: { command?: string; description?: string; jobs?: unknown },
  now = Date.now(),
): RoutineApproval | undefined {
  const asked = ASKED.exec(command ?? '')
  if (!asked) return undefined
  const [, does, name] = asked
  // Why, and what else Hermes adds, comes after. (Its last one: a request can say "Why:" too.)
  const why = description.lastIndexOf('\nWhy: ')
  const said = why < 0 ? description : description.slice(0, why)
  if (does === 'change') {
    const head = `Change "${name}": `
    return { kind: 'change', name, ...readChanges(said.startsWith(head) ? said.slice(head.length) : said, now) }
  }
  const several = Array.isArray(jobs) ? jobs.map((j) => (j && typeof j === 'object' ? (j as Record<string, unknown>) : {})) : []
  if (several.length)
    return { kind: 'new', pick: true, routines: several.map((j) => readRoutine(String(j.name ?? ''), String(j.summary ?? ''), now)) }
  const offered = why >= 0 && description.startsWith(OFFERS, why)
  return { kind: 'new', pick: false, routines: [readRoutine(name, said.replace(/^Schedule /, ''), now)], ...(offered && { offered }) }
}

/** Hermes's own idea, under a reply that says nothing of it. */
export const isOffer = (asked: RoutineApproval | undefined) => asked?.kind === 'new' && !!asked.offered

/** Its names, in a line: "Water the plants", "Water the plants and Pay rent". */
export const routineNames = (asked: RoutineApproval) =>
  asked.kind === 'change' ? asked.name : new Intl.ListFormat('en', { type: 'conjunction' }).format(asked.routines.map((r) => r.name))

/** What it asks, in a line for a notification: "Set up “Water the plants”?". */
export function routineAskLine(asked: RoutineApproval) {
  if (asked.kind === 'change') return `Change “${asked.name}”?`
  return asked.routines.length > 1 ? `Set up ${asked.routines.length} routines?` : `Set up “${asked.routines[0].name}”?`
}

/** One routine, as Hermes sums it up: "NAME" (WHEN): REQUEST; what it can do; what it runs on; where results go. */
function readRoutine(name: string, summary: string, now: number): AskedRoutine {
  const head = `"${name}" (`
  const end = summary.indexOf('): ')
  if (!summary.startsWith(head) || end < 0) return { name, prompt: summary }
  return { name, ...readWhen(summary.slice(head.length, end), now), ...readRequest(summary.slice(end + 3)) }
}

function readWhen(text: string, now: number): Partial<AskedRoutine> {
  const once = /^once, (.+)$/.exec(text)
  if (once) {
    const run_at = instant(once[1], now)
    return run_at ? { schedule: { kind: 'once', run_at }, first: run_at } : {}
  }
  // (Days have commas of their own: "every monday, wednesday at 9am, first run…".)
  const [when, ...more] = text.split(/, (?!(?:and )?(?:sun|mon|tue|wed|thu|fri|sat))/i)
  const out: Partial<AskedRoutine> = {}
  const schedule = readSchedule(when)
  if (schedule) out.schedule = schedule
  for (const part of more) {
    const first = /^first run (.+)$/.exec(part)
    const late = /^each run starts up to (.+) late$/.exec(part)
    const times = /^(\d+) runs?(?: only)?$/.exec(part)
    if (first) out.first = instant(first[1], now)
    if (late) out.late = late[1]
    if (times) out.times = Number(times[1])
  }
  return out
}

/** Hermes's wording of a schedule: a cron line, "every 30m" or the agent's own words, then its timezone when it has its own. */
function readSchedule(text: string): AskedSchedule | undefined {
  const every = /^every (\d+)m(?: \S+)?$/.exec(text)
  if (every) return { kind: 'interval', minutes: Number(every[1]) }
  const cron = /^((?:[\d*/,-]+ ){4}[\w*/,-]+)(?: \S+)?$/.exec(text)
  const expr = cron?.[1] ?? cronOf(text) ?? cronOf(text.replace(/ \S+$/, ''))
  return expr ? { kind: 'cron', expr } : undefined
}

/** Days and a time in words, the ones Hermes takes: "every weekday at 8am", "mon, wed and fri 18:30". As cron has them. */
function cronOf(words: string): string | undefined {
  const said = /^(?:every )?([a-z ]+?)(?: at)? (?:(noon|midday)|midnight|(\d{1,2})(?::(\d{2}))? ?(am|pm)?)$/.exec(words.toLowerCase().replace(/[\s,]+/g, ' '))
  if (!said) return undefined
  const [, on, noon, h = noon ? 12 : 0, minute = 0, half] = said
  const days = on.split(' ').filter((d) => d !== 'and').map((d) => DAYS.findIndex((day) => d.startsWith(day.toLowerCase())))
  const dow = TOGETHER[on] ?? (days.includes(-1) ? undefined : [...new Set(days)].join(','))
  const hour = half ? (Number(h) % 12) + (half === 'pm' ? 12 : 0) : Number(h)
  return dow && `${Number(minute)} ${hour} * * ${dow}`
}

/**
 * "Sat Dec 26 08:00 PST", in the year that day falls in: this one or the next. On the agent's clock, which
 * a new Hermes keeps on UTC until it next starts (src/state/timezone.ts): that one says so.
 */
function instant(text: string, now: number): string | undefined {
  const at = /^(\w{3}) (\w{3}) (\d{2}) (\d{2}:\d{2})(?::\d{2})?(?: (\S+))?$/.exec(text)
  const month = MONTHS.indexOf(at?.[2] ?? '')
  if (!at || month < 0) return undefined
  const year = new Date(now).getFullYear()
  const on = [year, year + 1, year - 1].find((y) => new Date(Date.UTC(y, month, Number(at[3]))).getUTCDay() === DAYS.indexOf(at[1]))
  return on ? `${on}-${String(month + 1).padStart(2, '0')}-${at[3]}T${at[4]}${at[5] === 'UTC' ? 'Z' : ''}` : undefined
}

function readRequest(text: string): Pick<AskedRoutine, 'prompt' | 'tools' | 'sendsTo'> {
  // Hermes adds these after the request, in this order. Read from the end, where only they can be.
  const tail =
    /^([\s\S]*?)(?:; (?:(only looks things up, never acts)|tools: ([^;\n]*)))?(?:; copied into the chat's history)?(?:; runs on [^;\n]*)?; results go to ([^;\n]*)(?:; failure notices go to [^;\n]*)?$/.exec(text)
  if (!tail) return { prompt: text }
  const [, prompt, looks, tools, to] = tail
  const sendsTo = elsewhere(to)
  return {
    prompt,
    ...((looks || tools) && { tools: tools ? readTools(tools) : [] }),
    ...(sendsTo && { sendsTo }),
  }
}

/** Kept in Murmur, or nowhere, isn't somewhere else: only another place is worth saying. */
const elsewhere = (to: string) =>
  to.split(', ').filter((t) => t && t !== 'inbox' && t !== 'this chat' && !t.startsWith('nowhere')).join(', ') || undefined

/** "terminal, web and your MCP servers". What only looks things up isn't among them. */
function readTools(text: string): string[] | 'all' {
  if (text === 'every toolset cron jobs get') return 'all'
  const apps = /(?:^| and )your MCP servers$/.exec(text)
  const named = (apps ? text.slice(0, apps.index) : text).split(', ').filter((t) => t && t !== 'none' && !LOOKS.has(t))
  return apps ? [...named, 'mcp'] : named
}
const LOOKS = new Set(['web', 'search', 'x_search', 'vision', 'session_search', 'no_mcp'])

// What a change can name, in the order Hermes lists them.
const FIELDS = [
  'prompt', 'what runs', 'skills', 'reads output of', 'schedule', 'timezone', 'start delay', 'catch-up window (minutes)',
  'catch up missed runs', 'runs', 'delivers to', 'failure notices to', "copied into the chat's history", 'monitor', 'script',
  'tools', 'workdir', 'model', 'state',
]

/** "prompt: A -> B; schedule: X -> Y; next run Mon Dec 28 16:30 UTC". */
function readChanges(text: string, now: number): { changes: RoutineChange[]; next?: string } {
  const next = /; next run (\w{3} \w{3} \d{2} \d{2}:\d{2}(?: \S+)?)$/.exec(text)
  const list = next ? text.slice(0, next.index) : text
  // Where each one starts: in Hermes's order, so a request that says "; tools: " isn't cut in two by it.
  const starts: { field: string; at: number }[] = []
  let from = 0
  for (const field of FIELDS) {
    const lead = starts.length ? `; ${field}: ` : `${field}: `
    const at = starts.length ? list.indexOf(lead, from) : list.startsWith(lead) ? 0 : -1
    if (at < 0) continue
    starts.push({ field, at })
    from = at + lead.length
  }
  const changes = starts.map(({ field, at }, i): RoutineChange => {
    const value = list.slice(at + field.length + (i ? 4 : 2), starts[i + 1]?.at)
    const arrow = value.indexOf(' -> ')
    // More than one arrow: which is Hermes's can't be told, so all of it is shown.
    const split = arrow >= 0 && value.indexOf(' -> ', arrow + 4) < 0
    const of = (v: string) => (v === '(none)' ? '' : v)
    return split ? { field, was: of(value.slice(0, arrow)), now: of(value.slice(arrow + 4)) } : { field, was: '', now: value }
  })
  const run = next && instant(next[1], now)
  return { changes: changes.length ? changes : [{ field: '', was: '', now: text }], ...(run && { next: run }) }
}

/** Hermes's reading of a schedule in a change: a cron line, "every 30m", or "once, Sat Dec 26 08:00 UTC". */
export function changedSchedule(text: string, now = Date.now()): AskedSchedule | undefined {
  return readWhen(text, now).schedule
}

/** The routines a yes was for: the ones kept, or every one. */
export const keptOf = (asked: RoutineApproval | undefined, kept?: readonly number[]) =>
  asked?.kind === 'new' ? asked.routines.filter((_, i) => !kept || kept.includes(i)) : []

/** What an answer keeps, as Hermes counts them: from 1. */
export const keeping = (picked: readonly number[]) => [...picked].sort((a, b) => a - b).map((i) => i + 1)
