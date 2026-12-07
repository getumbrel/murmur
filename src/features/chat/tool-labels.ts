// Hermes tool names → warm, present-tense words people understand. The raw
// name never reaches the screen; unknown tools fall back to humanized text.

import { connectorTool, hostedAppFrom } from '@/state/hosted-apps-names'
import { readMailResult } from '@/state/mail-chat'
import { skillTitle } from '@/state/skill-names'
import { MARKS } from '@/features/apps/marks'

export type ToolCategory =
  | 'web'
  | 'browser'
  | 'terminal'
  | 'file'
  | 'code'
  | 'helper'
  | 'memory'
  | 'skill'
  | 'plan'
  | 'vision'
  | 'image'
  | 'voice'
  | 'message'
  | 'schedule'
  | 'question'
  | 'history'
  | 'mail'
  | 'app'
  | 'machine'
  | 'other'

/**
 * `app`: the mark (a MARKS key) of the app the step uses, drawn in place of the category's icon.
 * `page`: the whole address a browser step opened, when it opened one a link can go to.
 */
export type ToolLabel = { label: string; category: ToolCategory; detail?: string; app?: string; page?: string }

type Args = Record<string, unknown>
type Rule = {
  label: string
  category: ToolCategory
  detail?: (a: Args) => string | undefined
  /** Hermes's own one-line summary is jargon here (a shell command): never show it. */
  private?: boolean
  /** Verb that reads naturally with the detail: "Reading" + "notes.md". */
  verb?: string
  /** The detail is the point of its own card, so it's never cut short. */
  whole?: boolean
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const pick = (a: Args, ...keys: string[]) => keys.map((k) => str(a[k])).find(Boolean)
/** A skill by the name its page shows: "weekly-groceries" → "Weekly groceries". */
const skill = (a: Args) => {
  const name = pick(a, 'name', 'skill')
  return name && skillTitle(name)
}

export function basename(path: string) {
  const clean = path.replace(/[/\\]+$/, '')
  return clean.slice(clean.search(/[^/\\]*$/)) || clean
}

export function domain(url: string) {
  try {
    return new URL(url.includes('://') ? url : `https://${url}`).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/**
 * A page's whole address, as a link can open it: http or https only, and never
 * one that carries a sign-in. "example.com/sale" is taken the way a browser's
 * address bar takes it.
 */
export function pageAddress(raw: string | undefined) {
  if (!raw?.trim()) return undefined
  try {
    const url = new URL(raw.includes('://') ? raw.trim() : `https://${raw.trim()}`)
    const web = url.protocol === 'http:' || url.protocol === 'https:'
    return web && url.hostname && !url.username && !url.password ? url.href : undefined
  } catch {
    return undefined
  }
}

const query = (a: Args) => pick(a, 'query', 'q', 'search', 'pattern', 'text')
const path = (a: Args) => {
  const p = pick(a, 'path', 'file_path', 'file', 'filename', 'target')
  return p && basename(p)
}
const url = (a: Args) => {
  const u = pick(a, 'url', 'href')
  if (u) return domain(u)
  const urls = a.urls
  return Array.isArray(urls) && typeof urls[0] === 'string' ? domain(urls[0]) : undefined
}
/** Commands are jargon; the site one reaches is the only part worth saying. */
const site = (a: Args) => {
  const u = /https?:\/\/[^\s'"`]+/.exec(pick(a, 'command', 'cmd') ?? '')?.[0]
  return u ? domain(u) : undefined
}

/** The murmur-screen plugin's tool: the agent asks the person to take over its browser, and waits until they hand it back. */
export const ASK_TOOL = 'ask_for_a_hand'
/** Browser steps whose detail is the site they opened (browser_exec's, when it opened one). */
export const OPENS_PAGES = new Set(['browser_navigate', 'browser_exec'])

const RULES: Record<string, Rule> = {
  web_search: { label: 'Searching the web', category: 'web', detail: query },
  web_extract: { label: 'Reading a page', category: 'web', detail: url },
  web_crawl: { label: 'Reading a website', category: 'web', detail: url },

  browser_navigate: { label: 'Opening a page', category: 'browser', detail: url },
  // Hermes Desktop's preview pane; in Murmur what it opens shows under the step.
  desktop_preview: { label: 'Opening a page', category: 'browser', detail: url },
  browser_click: { label: 'Clicking', category: 'browser', detail: (a) => pick(a, 'element', 'ref', 'text') },
  browser_type: { label: 'Typing', category: 'browser', detail: (a) => pick(a, 'text') },
  browser_snapshot: { label: 'Looking at the page', category: 'browser' },
  browser_scroll: { label: 'Scrolling the page', category: 'browser' },
  browser_back: { label: 'Going back', category: 'browser' },
  browser_press: { label: 'Pressing a key', category: 'browser', detail: (a) => pick(a, 'key') },
  browser_vision: { label: 'Looking at the page', category: 'vision' },
  browser_get_images: { label: 'Collecting images', category: 'browser' },
  browser_close: { label: 'Closing the browser', category: 'browser' },

  terminal: { label: 'Running a command', category: 'terminal', detail: site, private: true },
  process: { label: 'Checking on a task', category: 'terminal' },
  // Hermes 0.21 renamed process, todo and cronjob; the old names still work.
  process_manage: { label: 'Checking on a task', category: 'terminal' },

  read_file: { label: 'Reading a file', verb: 'Reading', category: 'file', detail: path },
  write_file: { label: 'Writing a file', verb: 'Writing', category: 'file', detail: path },
  patch: { label: 'Editing a file', verb: 'Editing', category: 'file', detail: path },
  search_files: { label: 'Searching files', category: 'file', detail: query },

  execute_code: { label: 'Running code', category: 'code' },
  delegate_task: { label: 'Asking a helper', category: 'helper', detail: (a) => pick(a, 'goal', 'task') },
  memory: { label: 'Remembering', category: 'memory' },
  skill_view: { label: 'Using a skill', category: 'skill', detail: skill },
  skills_list: { label: 'Looking through its skills', category: 'skill' },
  skill_manage: { label: 'Updating its skills', category: 'skill', detail: skill },
  todo: { label: 'Planning', category: 'plan' },
  todo_list: { label: 'Planning', category: 'plan' },
  vision_analyze: { label: 'Looking at the image', category: 'vision' },
  image_generate: { label: 'Making an image', category: 'image', detail: (a) => pick(a, 'prompt') },
  text_to_speech: { label: 'Recording a voice note', category: 'voice' },
  send_message: { label: 'Sending a message', category: 'message', detail: (a) => pick(a, 'target', 'to') },
  cronjob: { label: 'Scheduling', category: 'schedule', detail: (a) => pick(a, 'name', 'schedule') },
  cronjob_manage: { label: 'Scheduling', category: 'schedule', detail: (a) => pick(a, 'name', 'schedule') },
  clarify: { label: 'Asking you', category: 'question' },
  // The murmur-screen plugin: the agent asks the person to take over its browser.
  ask_for_a_hand: { label: 'Asking you for a hand', category: 'question', detail: (a) => pick(a, 'reason'), whole: true },
  session_search: { label: 'Looking through past chats', category: 'history', detail: query },
}

const PREFIXES: [string, Rule][] = [
  ['browser_', { label: 'Using the browser', category: 'browser', detail: url }],
  ['skill', { label: 'Using a skill', category: 'skill', detail: skill }],
  ['web_', { label: 'Searching the web', category: 'web', detail: query }],
]

// Tools from connected servers (umbrelOS and other MCP servers) arrive as
// "mcp__umbrel__delete_files". Common verbs read naturally ("Deleting files",
// then "Deleted files"); anything else is the tool's own name, tidied.
const VERBS: Record<string, [string, string]> = {
  get: ['Checking', 'Checked'],
  check: ['Checking', 'Checked'],
  list: ['Listing', 'Listed'],
  find: ['Finding', 'Found'],
  search: ['Searching', 'Searched'],
  read: ['Reading', 'Read'],
  fetch: ['Fetching', 'Fetched'],
  open: ['Opening', 'Opened'],
  create: ['Creating', 'Created'],
  add: ['Adding', 'Added'],
  update: ['Updating', 'Updated'],
  set: ['Setting', 'Set'],
  rename: ['Renaming', 'Renamed'],
  move: ['Moving', 'Moved'],
  copy: ['Copying', 'Copied'],
  delete: ['Deleting', 'Deleted'],
  remove: ['Removing', 'Removed'],
  install: ['Installing', 'Installed'],
  uninstall: ['Uninstalling', 'Uninstalled'],
  start: ['Starting', 'Started'],
  stop: ['Stopping', 'Stopped'],
  restart: ['Restarting', 'Restarted'],
  upload: ['Uploading', 'Uploaded'],
  download: ['Downloading', 'Downloaded'],
  send: ['Sending', 'Sent'],
  run: ['Running', 'Ran'],
}

const MCP = /^mcp__(.+?)__(.+)$/

/**
 * "umbrel" → "your Umbrel"; other servers by the name Apps and MCP show them
 * by: their maker's ("n8n_official" → "n8n"), else each word capitalized.
 * Hermes writes a server's name into its tools with "_" for "-".
 */
export function serverName(server: string) {
  if (/^umbrel(os)?$/i.test(server)) return 'your Umbrel'
  const name = server.replace(/_/g, '-')
  return MARKS[name]?.[0] ?? MARKS[server]?.[0] ?? name.replace(/[-\s]+/g, ' ').trim().replace(/\b\w/g, (c) => c.toUpperCase())
}

/** Keys as a keyboard prints them: "ctrl+alt+Delete" → "Ctrl+Alt+Delete", "Return" → "Return". */
const keysOf = (combo: string) =>
  combo
    .split(/\s+/)
    .map((keys) => keys.split('+').map((k) => (k.length > 1 ? k[0].toUpperCase() + k.slice(1) : k.toUpperCase())).join('+'))
    .join(', ')

/**
 * umbrelOS's machine tools (umbrel/…/mcp/tools/machines.ts): what the agent does at a machine's
 * keyboard and mouse, as a person would say it. The machine's screen, just below, names it.
 */
function machineLabel(tool: string, a: Args): ToolLabel | undefined {
  const at = (label: string): ToolLabel => ({ label, category: 'machine' })
  if (tool === 'get_machine_screenshot') return at('Looking at the screen')
  if (tool !== 'control_machine') return undefined
  const text = str(a.text)
  switch (a.action) {
    case 'type':
      return at(text ? `Typing ‘${clip(text, 32)}’` : 'Typing')
    case 'key':
      return at(text ? `Pressing ${clip(keysOf(text), 32)}` : 'Pressing a key')
    case 'double_click':
      return at('Double-clicking')
    case 'right_click':
      return at('Right-clicking')
    case 'left_click_drag':
      return at('Dragging')
    case 'mouse_move':
      return at('Pointing')
    case 'scroll':
      return at(typeof a.scrollDirection === 'string' ? `Scrolling ${a.scrollDirection}` : 'Scrolling')
    case 'wait':
      return at('Waiting')
    default:
      return at('Clicking')
  }
}

const lastOf = (path: unknown) => (typeof path === 'string' ? path.split('/').filter(Boolean).pop() : undefined)

/**
 * umbrelOS's own tools (umbrel/…/mcp/tools/{search,photos,files,system}.ts), where the tool's name
 * tidied isn't how a person would say it: "set photos favorite", a photo by its ID.
 */
function umbrelLabel(server: string, tool: string, a: Args): ToolLabel | undefined {
  const step = (label: string, detail?: string): ToolLabel => ({ label, category: 'other', ...(detail && { detail: clip(detail) }) })
  // Someone with a second Umbrel hears which one: "Checking on Umbrel Office".
  const umbrel = serverName(server)
  const app = str(a.appId) && serverName(str(a.appId)!)
  switch (tool) {
    case 'search':
    case 'search_files':
      return step(a.scope === 'photos' ? 'Searching your photos' : a.scope === 'files' ? 'Searching your files' : `Searching ${umbrel}`, str(a.query))
    case 'list_photos':
      return step('Looking through your photos')
    case 'get_photo':
      return step('Looking at a photo')
    case 'list_albums':
      return step('Looking through your albums')
    case 'list_people':
      return step('Checking who’s in your photos')
    case 'create_album':
      return step('Making an album', str(a.name))
    case 'update_album':
      return step('Renaming an album', str(a.name))
    case 'delete_album':
      return step('Deleting an album')
    case 'add_photos_to_album':
      return step('Adding photos to an album')
    case 'remove_photos_from_album':
      return step('Removing photos from an album')
    case 'set_photos_favorite':
      return step(a.favorite === false ? 'Removing from your favorites' : 'Adding to your favorites')
    case 'trash_photos':
      return step('Deleting photos')
    case 'restore_photos':
      return step('Restoring photos')
    case 'update_person':
      return step('Naming someone in your photos', str(a.name))
    case 'merge_people':
      return step('Tidying who’s in your photos')
    case 'list_directory':
      return step('Looking in a folder', lastOf(a.path))
    case 'create_directory':
      return step('Making a folder', lastOf(a.path))
    case 'move':
      return step('Moving a file', lastOf(a.path))
    case 'copy':
      return step('Copying a file', lastOf(a.path))
    case 'rename':
      return step('Renaming a file', lastOf(a.path))
    case 'trash':
      return step('Moving a file to Trash', lastOf(a.path))
    case 'list_apps':
      return step('Checking your apps')
    case 'get_app_status':
    case 'get_app_details':
      return step('Checking on an app', app)
    case 'search_app_store':
      return step('Looking in the App Store', str(a.query))
    case 'get_app_store_details':
      return step('Looking at an app', app)
    case 'install_app':
      return step('Installing an app', app)
    case 'update_app':
      return step('Updating an app', app)
    case 'start_app':
      return step('Starting an app', app)
    case 'stop_app':
      return step('Stopping an app', app)
    case 'restart_app':
      return step('Restarting an app', app)
    case 'uninstall_app':
      return step('Removing an app', app)
    case 'get_system_info':
    case 'get_system_resources':
      return step(`Checking on ${umbrel}`)
    case 'check_os_update':
      return step('Checking for an update')
    case 'install_os_update':
      return step('Updating umbrelOS')
    case 'get_os_update_status':
      return step('Checking on the update')
    case 'restart_device':
      return step(`Restarting ${umbrel}`)
  }
  return undefined
}

function connected(name: string, args: Args): ToolLabel | undefined {
  const m = MCP.exec(name)
  if (!m) return undefined
  const machine = machineLabel(m[2], args)
  if (machine) return machine
  const umbrel = /^umbrel(os)?(_|$)/i.test(m[1]) ? umbrelLabel(m[1], m[2], args) : undefined
  if (umbrel) return umbrel
  const [verb, ...rest] = humanize(m[2]).toLowerCase().split(' ')
  const known = VERBS[verb]
  const label = known ? [known[0], ...rest].join(' ') : humanize(m[2])
  const value = Object.values(args).find((v) => typeof v === 'string' && v.trim()) as string | undefined
  return { label, category: 'other', detail: clip(value ?? serverName(m[1])) }
}

function humanize(name: string) {
  const words = name
    .replace(/^mcp_+/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/[_\-.:\s]+/)
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  return words ? words[0].toUpperCase() + words.slice(1) : 'Working'
}

function parseArgs(args: unknown): Args {
  if (args && typeof args === 'object' && !Array.isArray(args)) return args as Args
  if (typeof args === 'string') {
    try {
      const parsed: unknown = JSON.parse(args)
      if (parsed && typeof parsed === 'object') return parsed as Args
    } catch {
      /* not JSON: treat as a free-form preview */
    }
  }
  return {}
}

const clip = (s: string, max = 48) => {
  const line = s.replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line
}

// ── Email (the murmur-mail plugin) and apps through Nous ─────────────────────

/** Who an address is ("Priya Raman <priya@…>" → "Priya Raman", "sam@…" → "sam"). */
export function personOf(address: string) {
  const named = /^\s*"?([^"<]*?)"?\s*<([^>]*)>\s*$/.exec(address)
  const name = named?.[1].trim()
  if (name) return name
  const bare = (named?.[2] ?? address).trim()
  return bare.split('@')[0] || bare
}

/** "Priya Raman", "Priya and Sam", "Priya and 2 others". */
export function peopleOf(addresses: unknown) {
  const list = (Array.isArray(addresses) ? addresses : typeof addresses === 'string' ? addresses.split(',') : [])
    .filter((a): a is string => typeof a === 'string' && !!a.trim())
    .map(personOf)
  if (list.length <= 1) return list[0]
  const first = (n: string) => n.split(/\s+/)[0]
  if (list.length === 2) return `${first(list[0])} and ${first(list[1])}`
  return `${first(list[0])} and ${list.length - 1} others`
}

/** "Reading ‘Your boarding pass’": an email, by its subject once Murmur knows it. */
export const readingLabel = (subject?: string) => (subject?.trim() ? `Reading ‘${clip(subject, 40)}’` : 'Reading an email')

/** The subjects an email search found, by message id, so reading one can say which. */
export function foundSubjects(name: string, result: unknown): [id: string, subject: string][] {
  if (name !== 'email_search') return []
  const found = readMailResult<{ messages?: { id?: unknown; subject?: unknown }[] }>(result)
  return (Array.isArray(found?.messages) ? found.messages : []).flatMap((m) =>
    typeof m?.id === 'string' && typeof m.subject === 'string' && m.subject.trim() ? [[m.id, m.subject] as [string, string]] : [],
  )
}

/**
 * A step's label once its result is in, when that says more than the call did: an email read, by
 * its subject; a question the agent stopped waiting on, unanswered.
 */
export function resultLabel(name: string, result: unknown): string | undefined {
  if (name === 'clarify') return unanswered(result) ? 'Asking you, no answer' : undefined
  if (name !== 'email_read') return undefined
  const read = readMailResult<{ subject?: unknown }>(result)
  return typeof read?.subject === 'string' && read.subject.trim() ? readingLabel(read.subject) : undefined
}

/** A question's result when the agent gave up waiting: `timed_out` (Hermes 0.23), or its older note. */
function unanswered(result: unknown) {
  const read = readMailResult<{ outcome?: unknown }>(result)
  if (read) return read.outcome === 'timed_out'
  return typeof result === 'string' && /\bdid not respond within\b/i.test(result)
}

/** How long the person had the agent's browser when it asked for a hand, if they handed it back (ms). */
export function tookFor(name: string, result: unknown): number | undefined {
  if (name !== ASK_TOOL) return undefined
  const back = readMailResult<{ handed_back?: unknown; seconds?: unknown }>(result)
  return back?.handed_back === true && typeof back.seconds === 'number' ? back.seconds * 1000 : undefined
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const SPAN: Record<string, [string, string]> = { d: ['day', 'days'], w: ['week', 'weeks'], m: ['month', 'months'], y: ['year', 'years'] }
const IS: Record<string, string> = { unread: 'unread', read: 'read', starred: 'starred', flagged: 'starred', important: 'important' }

/** "2026/10/01" → "1 Oct" (with the year when it isn't this one), or null. */
function day(text: string) {
  const m = /^(\d{4})[/-](\d{1,2})(?:[/-](\d{1,2}))?$/.exec(text)
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null
  const month = MONTHS[Number(m[2]) - 1]
  const when = m[3] ? `${Number(m[3])} ${month}` : month
  return Number(m[1]) === new Date().getFullYear() ? when : `${when} ${m[1]}`
}

/**
 * An email search in words: "from:priya is:unread newer_than:7d flight" →
 * "flight, unread, from priya, last 7 days". The agent writes Gmail's search
 * syntax; the person reads what it looked for. Anything it doesn't know stays.
 */
export function searchWords(query: string) {
  const words: string[] = []
  const filters: string[] = []
  for (const m of query.matchAll(/(-?)(?:(\w+):)?(?:"([^"]*)"|(\S+))/g)) {
    const [, not, op = '', quoted, bare] = m
    const value = quoted ?? bare ?? ''
    if (!value) continue
    const key = op.toLowerCase()
    const span = /^(\d+)([dwmy])$/i.exec(value)
    const said =
      key === 'from' ? `from ${value}`
      : key === 'to' ? `to ${value}`
      : key === 'cc' ? `cc ${value}`
      : key === 'subject' ? `about “${value}”`
      : key === 'is' && IS[value.toLowerCase()] ? IS[value.toLowerCase()]
      : key === 'has' && /^attachments?$/i.test(value) ? 'with attachments'
      : (key === 'in' || key === 'label') ? `in ${value.charAt(0).toUpperCase()}${value.slice(1)}`
      : (key === 'newer_than' || key === 'newer') && span ? `last ${span[1] === '1' ? SPAN[span[2].toLowerCase()][0] : `${span[1]} ${SPAN[span[2].toLowerCase()][1]}`}`
      : (key === 'older_than' || key === 'older') && span ? `older than ${span[1]} ${SPAN[span[2].toLowerCase()][Number(span[1]) === 1 ? 0 : 1]}`
      : (key === 'after' || key === 'since') && day(value) ? `since ${day(value)}`
      : (key === 'before' || key === 'until') && day(value) ? `before ${day(value)}`
      : null
    if (said) filters.push(not ? `not ${said}` : said)
    else words.push(`${not}${key ? `${op}:` : ''}${quoted !== undefined ? `“${value}”` : value}`)
  }
  return [words.join(' '), ...filters].filter(Boolean).join(', ')
}

function mailLabel(name: string, a: Args): ToolLabel | undefined {
  switch (name) {
    case 'email_search': {
      const q = str(a.query)
      return q ? { label: 'Searching your email', category: 'mail', detail: clip(searchWords(q) || q) } : { label: 'Checking your inbox', category: 'mail' }
    }
    case 'email_read':
      return { label: readingLabel(), category: 'mail' }
    case 'email_draft': {
      const to = peopleOf(a.to)
      const label = to ? `Drafting an email to ${clip(to, 32)}` : str(a.reply_to_id) ? 'Drafting a reply' : 'Drafting an email'
      return { label, category: 'mail', detail: str(a.subject) && clip(str(a.subject)!) }
    }
    case 'email_send': {
      const to = peopleOf(a.to)
      return { label: to ? `Sending an email to ${clip(to, 32)}` : 'Sending an email', category: 'mail', detail: str(a.subject) && clip(str(a.subject)!) }
    }
  }
}

/** The calls a `tool_call` wraps (Hermes's bridge for tools loaded on demand), or the call itself. */
function callsOf(name: string, args: Args): { name: string; args: Args }[] {
  if (name !== 'tool_call' || !Array.isArray(args.calls)) return [{ name, args }]
  const calls = (args.calls as { name?: unknown; arguments?: unknown }[])
    .filter((c) => typeof c?.name === 'string')
    .map((c) => ({ name: c.name as string, args: parseArgs(c.arguments) }))
  return calls.length ? calls : [{ name, args }]
}

/** "Using Slack" (and what it's doing there), for apps connected through Nous. */
function connectorLabel(calls: { name: string }[]): ToolLabel | undefined {
  const used = calls.map((c) => connectorTool(c.name))
  if (!used.length || used.some((u) => !u)) return undefined
  const apps = [...new Map(used.map((u) => [u!.app.slug, u!.app])).values()]
  const actions = [...new Set(used.map((u) => u!.action).filter(Boolean))]
  const names = apps.map((app) => app.name)
  return {
    label: `Using ${names.length > 2 ? `${names[0]} and ${names.length - 1} more` : names.join(' and ')}`,
    category: 'app',
    detail: actions.length === 1 ? actions[0].charAt(0).toUpperCase() + actions[0].slice(1) : undefined,
    app: apps.length === 1 ? apps[0].icon : undefined,
  }
}

/**
 * browser_exec, Hermes's default browser tool (the Browser Use CLI): Python driving the browser, opening
 * with a comment Hermes writes for the person ("# Searching Amazon for paper towels"), which is the step.
 * The site it opens, if it opens one, is the detail.
 */
function browserCodeLabel(a: Args, preview?: string): ToolLabel {
  const code = str(a.code) ?? ''
  const step = str(code.match(/^\s*#\s*(.+)/)?.[1]) ?? str(preview)
  const opened = [...code.matchAll(/\b(?:new_tab|goto_url)\(\s*(['"])(.+?)\1/g)].map((m) => m[2])
  const to = opened[0]
  // Where it ends up is the last page it opens.
  const page = pageAddress(opened.at(-1))
  return { label: step ? clip(step, 60) : 'Using the browser', category: 'browser', detail: to && domain(to), ...(page && { page }) }
}

/** manage_connections: the agent looking at, or connecting, apps through Nous. */
function connectionsLabel(a: Args): ToolLabel {
  const action = str(a.action)?.toLowerCase() ?? 'status'
  const named = (Array.isArray(a.connectors) ? a.connectors : [])
    .map((c) => (typeof c === 'string' ? c : typeof (c as { name?: unknown })?.name === 'string' ? (c as { name: string }).name : ''))
    .filter(Boolean)
  const one = named.length === 1 ? hostedAppFrom({ slug: named[0] }) : undefined
  if (['connect', 'reconnect', 'authorize', 'install', 'enable'].includes(action))
    return { label: one ? `Connecting ${one.name}` : 'Connecting apps', category: 'app', app: one?.icon }
  if (action === 'display') return { label: 'Finding apps', category: 'app' }
  return { label: 'Checking your apps', category: 'app' }
}

/**
 * Human label, icon category and a short detail for a Hermes tool call.
 * `args` may be an object or a JSON string; `preview` is Hermes' own one-line
 * summary, used when args don't yield a detail.
 */
export function toolLabel(name: string, args?: unknown, preview?: string): ToolLabel {
  const rule = RULES[name] ?? PREFIXES.find(([p]) => name.startsWith(p))?.[1]
  const a = parseArgs(args)
  const calls = callsOf(name, a)
  const viaNous = connectorLabel(calls)
  if (viaNous) return viaNous
  // One call through the bridge: label the tool it wraps.
  if (name === 'tool_call' && calls.length === 1 && calls[0].name !== name) return toolLabel(calls[0].name, calls[0].args, preview)
  const mail = mailLabel(name, a)
  if (mail) return mail
  if (name === 'manage_connections') return connectionsLabel(a)
  if (name === 'browser_exec') return browserCodeLabel(a, preview)
  const tool = connected(name, a)
  if (tool) return tool
  if (!rule) {
    const detail = str(preview)
    return { label: humanize(name), category: 'other', detail: detail && clip(detail) }
  }
  const detail = rule.detail?.(a) ?? (rule.detail && !rule.private ? str(preview) : undefined)
  if (detail && rule.verb) return { label: `${rule.verb} ${clip(detail, 40)}`, category: rule.category }
  const page = OPENS_PAGES.has(name) ? pageAddress(pick(a, 'url', 'href')) : undefined
  return { label: rule.label, category: rule.category, detail: detail && (rule.whole ? detail : clip(detail)), ...(page && { page }) }
}

export function toolCategory(name: string): ToolCategory {
  return toolLabel(name).category
}

// ── Past tense, for steps that are done and the summary of a stretch of work.

const PAST: Record<string, string> = {
  Searching: 'Searched',
  // A model on Hermes's own machine before its first word (errors.ts localWait).
  Getting: 'Got',
  Catching: 'Caught',
  Reading: 'Read',
  Opening: 'Opened',
  Clicking: 'Clicked',
  Typing: 'Typed',
  Looking: 'Looked',
  Scrolling: 'Scrolled',
  Going: 'Went',
  Pressing: 'Pressed',
  Collecting: 'Collected',
  Closing: 'Closed',
  Using: 'Used',
  Running: 'Ran',
  Checking: 'Checked',
  Writing: 'Wrote',
  Editing: 'Edited',
  Asking: 'Asked',
  Remembering: 'Remembered',
  Planning: 'Planned',
  Making: 'Made',
  Recording: 'Recorded',
  Sending: 'Sent',
  Scheduling: 'Scheduled',
  Following: 'Followed',
  Drafting: 'Drafted',
  Connecting: 'Connected',
  Finding: 'Found',
  Naming: 'Named',
  Tidying: 'Tidied',
  Restoring: 'Restored',
  'Double-clicking': 'Double-clicked',
  'Right-clicking': 'Right-clicked',
  Dragging: 'Dragged',
  Pointing: 'Pointed',
  Waiting: 'Waited',
}

/** "Searching the web" → "Searched the web". Labels it doesn't know stay as they are. */
export function pastLabel(label: string) {
  const [verb, ...rest] = label.split(' ')
  const past = PAST[verb] ?? Object.values(VERBS).find(([now]) => now === verb)?.[1]
  return past ? [past, ...rest].join(' ') : label
}

/** How a run of the same kind of step reads afterwards: one, or `n` of them. */
type Done = { key: string; one: string; many?: (n: number) => string }

const DONE: Record<string, Done> = {
  web_search: { key: 'search', one: 'Searched the web' },
  web_extract: { key: 'page', one: 'Read a page', many: (n) => `Read ${n} pages` },
  web_crawl: { key: 'page', one: 'Read a website', many: (n) => `Read ${n} pages` },
  terminal: { key: 'command', one: 'Ran a command', many: (n) => `Ran ${n} commands` },
  process: { key: 'command', one: 'Checked on a task', many: (n) => `Ran ${n} commands` },
  process_manage: { key: 'command', one: 'Checked on a task', many: (n) => `Ran ${n} commands` },
  read_file: { key: 'read', one: 'Read a file', many: (n) => `Read ${n} files` },
  write_file: { key: 'edit', one: 'Wrote a file', many: (n) => `Edited ${n} files` },
  patch: { key: 'edit', one: 'Edited a file', many: (n) => `Edited ${n} files` },
  search_files: { key: 'find', one: 'Searched files' },
  execute_code: { key: 'code', one: 'Ran some code' },
  delegate_task: { key: 'helper', one: 'Asked a helper', many: (n) => `Asked ${n} helpers` },
  memory: { key: 'memory', one: 'Updated memory' },
  skill_view: { key: 'skill', one: 'Used a skill', many: (n) => `Used ${n} skills` },
  skills_list: { key: 'skills', one: 'Looked through its skills' },
  skill_manage: { key: 'skill-saved', one: 'Updated its skills' },
  todo: { key: 'plan', one: 'Made a plan' },
  todo_list: { key: 'plan', one: 'Made a plan' },
  vision_analyze: { key: 'look', one: 'Looked at an image', many: (n) => `Looked at ${n} images` },
  browser_vision: { key: 'browse', one: 'Used the browser' },
  image_generate: { key: 'image', one: 'Made an image', many: (n) => `Made ${n} images` },
  text_to_speech: { key: 'voice', one: 'Recorded a voice note', many: (n) => `Recorded ${n} voice notes` },
  send_message: { key: 'message', one: 'Sent a message', many: (n) => `Sent ${n} messages` },
  cronjob: { key: 'schedule', one: 'Set up a routine' },
  cronjob_manage: { key: 'schedule', one: 'Set up a routine' },
  clarify: { key: 'ask', one: 'Asked you' },
  ask_for_a_hand: { key: 'hand', one: 'Asked you for a hand' },
  session_search: { key: 'history', one: 'Looked through past chats' },
  email_search: { key: 'mail-search', one: 'Searched your email' },
  email_read: { key: 'mail-read', one: 'Read an email', many: (n) => `Read ${n} emails` },
  email_draft: { key: 'mail-draft', one: 'Drafted an email', many: (n) => `Drafted ${n} emails` },
  email_send: { key: 'mail-send', one: 'Sent an email', many: (n) => `Sent ${n} emails` },
  manage_connections: { key: 'connections', one: 'Checked your apps' },
}

const DONE_PREFIXES: [string, Done][] = [
  ['browser_', { key: 'browse', one: 'Used the browser' }],
  ['skill', { key: 'skill', one: 'Used a skill', many: (n) => `Used ${n} skills` }],
  ['web_', { key: 'search', one: 'Searched the web' }],
]

const MACHINE: Done = { key: 'machine', one: 'Used a machine' }

const OTHER: Done = { key: 'other', one: 'Used a tool', many: (n) => `Used ${n} tools` }

/**
 * What a set of tool calls did, in a few human words: "Searched the web",
 * "Read 3 pages", "Searched the web and read 2 pages". Undefined when it was
 * too varied to say briefly.
 */
export function didSummary(names: string[]): string | undefined {
  const groups = new Map<string, { done: Done; n: number }>()
  for (const name of names) {
    const server = MCP.exec(name)?.[1]
    const viaNous = connectorTool(name)?.app
    const machine = /^mcp__.+?__(get_machine_screenshot|control_machine)$/.test(name)
    const done =
      (viaNous && { key: `nous:${viaNous.slug}`, one: `Used ${viaNous.name}` }) ??
      (machine ? MACHINE : undefined) ??
      DONE[name] ??
      DONE_PREFIXES.find(([p]) => name.startsWith(p))?.[1] ??
      (server ? { key: `mcp:${server}`, one: `Used ${serverName(server)}` } : OTHER)
    const g = groups.get(done.key)
    if (g) g.n++
    else groups.set(done.key, { done, n: 1 })
  }
  if (!groups.size || groups.size > 2) return undefined
  const [a, b] = [...groups.values()].map(({ done, n }) => (n > 1 && done.many ? done.many(n) : done.one))
  return b ? `${a} and ${b[0].toLowerCase()}${b.slice(1)}` : a
}
