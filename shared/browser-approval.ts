// How to read what an agent wants to do in its browser. A browser step is a
// short script (Python that drives the page), and since Hermes 1.1 one that its
// own review isn't sure of waits for a yes, with the script where a command
// goes ("browser_exec <<'PY' …"). What's said of it is which sites it names,
// and that it does more than browse when it does. The script is there for
// whoever wants to read it, less what it types: that can be a password.

import { inWords } from './words.ts'

export type BrowserApproval = {
  /** The sites it names: "johnlewis.com". None for a step on the page that's already open. */
  sites: string[]
  /** It opens a page and doesn't say which, as the address is worked out as it runs: besides any it does name. */
  unnamed?: boolean
  /** It does more than browse: with files, programs, or code of its own that it brings along. */
  more?: boolean
  /** The script, with what it types hidden. */
  code: string
}

const SCRIPT = /^browser_exec <<'(\w+)'\n([\s\S]*?)(?:\n\1)?\s*$/
// A gateway Hermes sends no keys: it's known by what Hermes says of it, as a command could be worded like one.
const SAID = /^browser_exec script execution/
// The files a step brings along, which Hermes lists after the script.
const BROUGHT = /^# --- .+ \((?:imported before the code|loaded into the harness environment)\) ---$/m

type Asked = { command?: string; description?: string; patternKeys?: readonly string[] }

/** The browser step an approval is for. Undefined when it isn't about one. */
export function readBrowserApproval({ command = '', description = '', patternKeys = [] }: Asked): BrowserApproval | undefined {
  const script = SCRIPT.exec(command)?.[2]
  const isStep = patternKeys.length ? patternKeys.includes('browser_exec') : script !== undefined && SAID.test(description)
  if (!isStep) return undefined
  const code = script ?? command
  const { bare, quotes } = apart(code)
  const { typed, unsure } = typedIn(bare, quotes)
  const brought = BROUGHT.exec(code)?.index
  // Its own quoted text, but for what it types.
  const own = quotes.filter((q) => !typed.has(q) && q.start < (brought ?? code.length))
  const named = own.flatMap(sitesIn)
  const sites = [...new Set(named.filter((site) => site !== undefined))]
  const opens = brought !== undefined || OPENS.test(bare) || own.some((q) => GOES.test(q.text))
  return {
    sites,
    ...((named.includes(undefined) || (opens && !sites.length)) && { unnamed: true }),
    ...((brought !== undefined || reachesOut(bare, quotes)) && { more: true }),
    code: hiding(code, quotes, (q) => typed.has(q) || (unsure && !/^https?:\/\/\S+$/i.test(q.text))),
  }
}

/** Everywhere it goes, as far as it says: "johnlewis.com and argos.co.uk", "johnlewis.com and elsewhere". */
const placesOf = ({ sites, unnamed }: BrowserApproval) => (sites.length && unnamed ? [...sites, 'elsewhere'] : sites)
export const everySite = (asked: BrowserApproval) => inWords(placesOf(asked))

/** The same in a few words, however many there are: "johnlewis.com, argos.co.uk and 3 others". */
export function siteNames(asked: BrowserApproval) {
  const places = placesOf(asked)
  return places.length > 3 ? `${places.slice(0, 2).join(', ')} and ${places.length - 2} others` : inWords(places)
}

/** What it asks, in a line for a notification: "Wants to use its browser on johnlewis.com". */
export const browserAskLine = (asked: BrowserApproval) =>
  asked.sites.length ? `Wants to use its browser on ${siteNames(asked)}` : 'Wants to use its browser'

// ── The script, taken apart ─────────────────────────────────────────────────

type Quote = {
  /** What it says, and where it sits, its quotes and all. */
  text: string
  start: number
  end: number
  /** What's in its braces is code: f"…{q}". */
  filled: boolean
  /** The script goes on to add to it, or change it: "…" + path. */
  added: boolean
}

const COMMENT_OR_QUOTE = /#[^\r\n]*|(?:\b([bfrtu]{1,2}))?("""|'''|"|')((?:\\[\s\S]?|(?!\2)[^\\])*)(?:\2|$)/gi
/** Stands where quoted text was, in a script without it. */
const MARK = '\0'

/** A script's quoted text, and its code with a mark for each and no comments. Pieces put together are one. */
function apart(script: string) {
  const quotes: Quote[] = []
  let bare = ''
  let at = 0
  /** The code since the last quote. */
  let since = ''
  for (const { 0: all, 1: kind = '', 2: quote, 3: text, index } of script.matchAll(COMMENT_OR_QUOTE)) {
    since += script.slice(at, index)
    at = index + all.length
    if (!quote) continue
    const last = quotes.at(-1)
    const piece = { text, start: index, end: at, filled: /[ft]/i.test(kind), added: false }
    if (last && /^[\s\\]*\+?[\s\\]*$/.test(since)) {
      quotes[quotes.length - 1] = { ...piece, text: last.text + text, start: last.start, filled: last.filled || piece.filled }
    } else {
      if (last) last.added = ADDS.test(since)
      quotes.push(piece)
      bare += since + MARK
    }
    since = ''
  }
  since += script.slice(at)
  if (quotes.length) quotes[quotes.length - 1].added = ADDS.test(since)
  return { bare: bare + since, quotes }
}

const ADDS = /^[\s\\]*[+%.]/

/** The script with some of its quoted text hidden. */
function hiding(script: string, quotes: Quote[], hide: (quote: Quote) => boolean) {
  let shown = ''
  let at = 0
  for (const quote of quotes.filter(hide)) {
    shown += `${script.slice(at, quote.start)}'•••'`
    at = quote.end
  }
  return shown + script.slice(at)
}

// ── Where it goes ───────────────────────────────────────────────────────────

const OPENS = /\b(?:new_tab|goto_url|http_get)\s*\(\s*[^\s)]/
// The browser's own way to open a page, and a page's: location.href = "…".
const GOES = /^(?:Page\.navigate|Target\.createTarget)$|\blocation(?:\.href)?\s*=(?!=)|\blocation\.(?:assign|replace)\(|\bwindow\.open\(/
const ADDRESS = /https?:\/\/[^\s/?#"'`<>\\${}(),;|]*/gi

/** The site of each address in some quoted text. Undefined for one that can't be told. */
function sitesIn({ text, added }: Quote) {
  return [...text.matchAll(ADDRESS)].flatMap(({ 0: address, index }) => {
    const after = text.slice(index + address.length)
    // No address at all, only how one starts: startswith("https://").
    if (address.endsWith('/') && (after ? /^["'`](?!\s*\+)/.test(after) : !added)) return []
    // Its name is all there, or is all that is: "https://www.argos.co.uk{path}", but not "https://m.shop{n}.com" or "https://www." and more.
    const ends = after ? /^(?:[^\\${]|\\[nrt"'])/.test(after) : !added
    const whole = /^https?:\/\/(?:[\w-]+\.)+[a-z]{2,}$/i.test(address) && /^(?:$|\$?\{[^}]*\}(?![\w.-]))/.test(after)
    return [ends || whole ? siteOf(address) : undefined]
  })
}

function siteOf(address: string) {
  try {
    const { host } = new URL(address)
    return /^[\w.:[\]-]+$/.test(host) ? host.replace(/^www\.(?=[^.]+\.)/, '') : undefined
  } catch {
    return undefined
  }
}

// ── What else it does ───────────────────────────────────────────────────────

// What reaches past the browser: the computer's files and programs, the network, and code made up as it runs.
const OUT =
  /(?<![\p{L}\p{N}_])(?:os|sys|importlib|builtins|Path|open|upload_file|urlopen|exec|eval|(?<!re\.)compile|getattr|globals|locals|vars|__\w+__)(?![\p{L}\p{N}_])/u
const IMPORTS = /(?:\bfrom\s+([\w.]+)\s+)?\bimport\s+([^\n;]+)/g
// What it can bring in and still only browse.
const PLAIN =
  /^(?:json|re|time|datetime|zoneinfo|calendar|math|random|statistics|decimal|string|textwrap|unicodedata|html|csv|io|base64|hashlib|uuid|collections|itertools|functools|operator|copy|dataclasses|enum|typing|pprint|traceback|concurrent\.futures|urllib\.parse)$/

function reachesOut(bare: string, quotes: Quote[]) {
  const filled = quotes.filter((q) => q.filled).flatMap((q) => q.text.replace(/\{\{|\}\}/g, '').match(/\{[^}]*\}/g) ?? [])
  // (Python reads "ｏｓ" as os.)
  const code = [bare, ...filled].join('\n').normalize('NFKC')
  const imports = [...code.matchAll(IMPORTS)].flatMap(([, from, names]) => (from ? [from] : names.split(',')))
  return OUT.test(code) || imports.some((name) => !PLAIN.test(name.trim().split(/\s/)[0]))
}

// ── What it types ───────────────────────────────────────────────────────────

const TYPES = /\bfill_input\(\s*(?:\0|[\w.]+)\s*,\s*(?:text\s*=\s*)?\0(?=\s*[,)])|\btype_text\(\s*(?:text\s*=\s*)?\0(?=\s*\))/g
const TYPING = /\b(?:fill_input|type_text)\b|\bpress_key\(\s*[^\s\0]/
// The browser's own way to type, and a page's: el.value = "…".
const FILLS = /^Input\.(?:insertText|dispatchKeyEvent|imeSetComposition)$|\.value\s*=(?!=)/

/** What it types, as far as it's spelled out. `unsure`: it types something it works out, which any of its quoted text could be. */
function typedIn(bare: string, quotes: Quote[]) {
  const typed = new Set<Quote>()
  let seen = 0
  let at = 0
  const rest = bare.replace(TYPES, (call, index: number) => {
    seen += bare.slice(at, index + call.length).split(MARK).length - 1
    at = index + call.length
    typed.add(quotes[seen - 1])
    return ''
  })
  return { typed, unsure: TYPING.test(rest) || quotes.some((q) => FILLS.test(q.text) || (q.filled && typed.has(q))) }
}
