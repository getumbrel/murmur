// The last thing said in each of an agent's chats: what a chat's row says
// under its name, so the list reads like the conversations it holds.
//
// Murmur's server keeps them (server/said.ts), the same on every device. On
// top of its answer, what this device has just seen happen in a chat it has
// open stands until the server has caught up with it: a reply that has just
// landed here is on its row at once, not after the server's next look, and a
// message taken back here is off it at once. After that the server's line is
// the line. Which of the two is ahead is never told by their times: one is
// this device's clock and the other Hermes's (see "Which line stands" below).
// Both read a message as a line the same way (shared/said.ts). The answer is
// filed with the agent's chats, so whatever refreshes that list refreshes
// this, and a whole one is kept on the device with them for when nothing can
// be reached (state/kept.ts), forgotten on sign-out. A chat or an agent
// deleted here takes its lines out of both there and then.
//
// The roster shows one line an agent, its newest chat's, and can hold thirty
// agents: `useSaidIn` asks only for an agent whose newest chat has moved since
// its line was last read, so a reply landing in one chat is one request, not
// one for every row.

import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { queryOptions, useQueries, useQuery, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query'
import { useShallow } from 'zustand/react/shallow'
import { agentLine, yourLine, type Said } from '@shared/said.ts'
import { HERMES_GONE, hermesOf, profileOf } from '@/hermes/instance'
import { SESSION_CHECK, hermesHeaders } from '@/hermes/rest'
import { atAddress } from './connection'
import type { ChatItem } from '@/features/chat/types'
import { useChats, type Chat } from '@/state/chats'
import { clearDeletedChats, deletedChats, forgetKeptChat, onForgetKeptFor, rewriteKeptList } from '@/state/kept'

export type { Said }

const NONE: Record<string, Said> = Object.freeze({}) as Record<string, Said>

// ── Asking Murmur's server ─────────────────────────────────────────────────

/**
 * What the server last said: each chat's line, whether it was still reading,
 * and its tag for the lot. `unknown`: it's a server that keeps no lines, and
 * this stands in for an answer.
 */
export type Known = { said: Record<string, Said>; reading: boolean; tag: string; unknown?: true }

type Answer = { said?: unknown; unavailable?: unknown; reading?: unknown; tag?: unknown; same?: unknown; error?: unknown }

const NOTHING: Known = { said: NONE, reading: false, tag: '', unknown: true }

/** While the server's still reading chats, asked again this often. */
const READING_MS = 1500

/**
 * An older Murmur server (a phone's app can be ahead of it) doesn't keep
 * these: rows go without, and it isn't asked again until the app next loads.
 * What this device kept from a server that did is left where it is.
 */
let unknown = false
/** The server has answered since the app loaded: it keeps them, whatever one request comes back as. */
let answered = false

/** Under the agent's chats, so what refreshes the list refreshes its lines. */
export const saidKey = (agentId: string | undefined) => ['chats', agentId, 'said'] as const

/** The lines in an answer that are lines: nothing else reaches a row. */
function linesIn(said: object): Record<string, Said> {
  const lines: Record<string, Said> = {}
  for (const [id, line] of Object.entries(said as Record<string, Partial<Said> | null>)) {
    if (line && typeof line.text === 'string' && typeof line.at === 'number' && (line.by === 'you' || line.by === 'agent')) {
      // (`v`: which reading of the chat the server took it from. "Which line stands" goes by it; no row does.)
      lines[id] = { text: line.text, at: line.at, by: line.by, ...(typeof line.v === 'string' && { v: line.v }) }
    }
  }
  return lines
}

/**
 * The server's answer. `have` is what's shown now: the server is told its
 * tag, and when nothing has changed says so in a few bytes instead of sending
 * every line again. `collecting`: this is only asking again because the last
 * answer said the server was still reading.
 *
 * An answer that says `reading` may hold only the lines read so far (the
 * first after the server's way of reading changed, or it lost what it kept,
 * starts from none). The lines there already stay for the chats it doesn't
 * mention yet, and give way to the answer that's whole. Lines put together
 * like that aren't the lines the server's tag is for (it may have dropped a
 * chat for good, not just not read it yet), so they go without one: the next
 * ask is told everything, and can't be told "the same" of a set that isn't.
 * The same goes for an answer a chat deleted on this device was still in.
 */
export async function fetchSaid(agentId: string, have?: Known, { collecting = false, signal, offset }: { collecting?: boolean; signal?: AbortSignal; offset?: number } = {}): Promise<Known> {
  if (unknown) return NOTHING
  const query = `agent=${encodeURIComponent(profileOf(agentId))}${have?.tag ? `&have=${encodeURIComponent(have.tag)}` : ''}${collecting ? '&poll=1' : ''}${offset ? '&offset=' + offset : ''}`
  const res = await fetch(`/murmur/said?${query}`, {
    cache: 'no-store',
    signal,
    headers: hermesHeaders({}, hermesOf(agentId)),
  })
  const data = (await res.json().catch(() => null)) as Answer | null
  if (data?.error === 'hermes_gone') window.dispatchEvent(new Event(HERMES_GONE))
  if (res.status === 401 && data?.error === 'signed_out') window.dispatchEvent(new Event(SESSION_CHECK))
  // From a server that has answered before, a 404 is a stumble like any other: the lines stay as they were.
  if (res.status === 404 && !answered) {
    unknown = true
    return NOTHING
  }
  if (!res.ok || !data) throw new Error('said')
  answered = true
  const reading = !!data.reading
  // (Only of lines it was told the tag of: said of any others, "the same" isn't an answer.)
  if (data.same && have?.tag) return stillHere(agentId, have.reading === reading ? have : { ...have, reading })
  if (!data.said || typeof data.said !== 'object') throw new Error('said')
  const said = linesIn(data.said)
  let theirs = true
  if (reading && have) {
    // Older pages name exactly which transcripts failed. A missing
    // neighbour was removed or cleared, so don't restore it as well.
    const unavailable = offset && Array.isArray(data.unavailable) ? new Set(data.unavailable) : undefined
    for (const [id, line] of Object.entries(have.said)) {
      if (unavailable ? !unavailable.has(id) : id in said) continue
      said[id] = line
      theirs = false
    }
  }
  return stillHere(agentId, { said, reading, tag: theirs && typeof data.tag === 'string' ? data.tag : '' })
}

/** For tests: as if the app had just loaded. */
export function forgetUnknown() {
  unknown = answered = false
  clearDeletedChats()
}

/** This device is changing what it holds, there and then: whoever watches for the server's answers isn't to take that for one. */
let own = false

/** What's known without one chat's line: no longer the lines its tag was for. */
const without = (known: Known, chat: string): Known => {
  if (!(chat in known.said)) return known
  const said = { ...known.said }
  delete said[chat]
  return { ...known, said, tag: '' }
}

/** An answer without the chats deleted here since: whatever the server sent, and whatever this device held when it asked. */
function stillHere(agentId: string, known: Known): Known {
  const deleted = deletedChats(agentId)
  if (!deleted?.size) return known
  let still = known
  for (const id of Object.keys(known.said)) if (deleted.has(id)) still = without(still, id)
  return still
}

/**
 * A chat was deleted, or (with no chat) an agent and all its chats. What was
 * last said there leaves this device at once: the answer it holds, and the
 * copy of it kept for when nothing can be reached. And Murmur's server is
 * told, so it leaves its disk now and not at its next look; if that can't be
 * done, the look will do it.
 */
export function forgetSaid(agentId: string, chat?: string, tellServer = true) {
  const key = saidKey(agentId)
  if (chat === undefined) {
    // (An answer still on its way for it goes with what it was for.)
    watching?.removeQueries({ queryKey: key, exact: true })
    rewriteKeptList(key, () => undefined)
  } else {
    forgetKeptChat(chat, agentId)
    watching?.setQueriesData<Known>({ queryKey: ['chats', agentId, 'said-before'] },
      (known) => known && chat in known.said ? without(known, chat) : undefined)
    const state = watching?.getQueryState<Known>(key)
    if (watching && state?.data && chat in state.data.said) {
      // As old as it was, and as due to be asked for again: this is no answer, and nothing is to take it for one.
      own = true
      try {
        watching.setQueryData<Known>(key, without(state.data, chat), { updatedAt: state.dataUpdatedAt })
      } finally {
        own = false
      }
      if (state.isInvalidated) void watching.invalidateQueries({ queryKey: key, exact: true, refetchType: 'none' })
    }
  }
  if (unknown || !tellServer) return
  const query = `agent=${encodeURIComponent(profileOf(agentId))}${chat ? `&chat=${encodeURIComponent(chat)}` : ''}`
  try {
    const { headers, hermes } = atAddress(hermesOf(agentId))
    void fetch(`/murmur/said?${query}`, { method: 'DELETE', headers: hermesHeaders(headers, hermes) }).catch(() => {})
  } catch {
    // Deleting the chat never waits on this, or fails for it.
  }
}

export const saidQuery = (agentId: string | undefined) => ({
  queryKey: saidKey(agentId),
  enabled: !!agentId,
  queryFn: ({ signal, client, queryKey }: { signal?: AbortSignal; client: QueryClient; queryKey: QueryKey }) => {
    const have = client.getQueryData<Known>(queryKey)
    // Asked again by the clock below, not because anything changed (the list being refreshed marks this stale).
    const collecting = !!have?.reading && !client.getQueryState(queryKey)?.isInvalidated
    return fetchSaid(agentId!, have, { collecting, signal })
  },
  staleTime: 10_000,
  refetchInterval: (q: { state: { data?: Known } }) => (q.state.data?.reading ? READING_MS : false),
  retry: 1,
})

// ── What this device has seen ──────────────────────────────────────────────

/** Each settled message's line, read once: a reply still being written changes many times a second around them. */
const lines = new WeakMap<ChatItem, Said | null>()

function lineOf(item: ChatItem): Said | null {
  let said = lines.get(item)
  if (said !== undefined) return said
  said = null
  if (item.kind === 'assistant') {
    const text = agentLine(item.text)
    if (text) said = { text, at: item.at, by: 'agent' }
  } else if (item.kind === 'user' && !item.started) {
    const text = yourLine(item.text, item.attachments ?? item.images?.map(() => ({ kind: 'image' })))
    if (text) said = { text, at: item.at, by: 'you' }
  }
  lines.set(item, said)
  return said
}

/** The last thing said in a chat as it stands on this device: a finished reply, or a message of yours that's been sent. */
export function saidHere(items: readonly ChatItem[]): Said | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item.kind === 'assistant' ? item.streaming : item.kind !== 'user' || item.pending) continue
    const said = lineOf(item)
    if (said) return said
  }
  return null
}

/** Date a chat by the same line its row shows, including a photo without words. */
export const saidAt = (items: readonly ChatItem[]) => saidHere(items)?.at ?? 0

/** The same for every chat of an agent's that this device has open or has opened. */
export function saidOnDevice(chats: Record<string, Pick<Chat, 'id' | 'profile' | 'items'>>, agentId: string | undefined) {
  const here: Record<string, Said> = {}
  if (!agentId) return here
  for (const chat of Object.values(chats)) {
    if (chat.profile !== agentId) continue
    const said = saidHere(chat.items)
    if (said) here[chat.id] = said
  }
  return here
}

// ── Which line stands ──────────────────────────────────────────────────────
//
// A line this device learned live is timed by this device's clock, and the
// server's by Hermes's: a device a few minutes fast would keep its own line
// over a newer one from another device, and one a few minutes slow would show
// the server's old line over the message it had just sent. So the two are
// never compared by time. What's kept instead is what this device knows to
// have happened, in the order it saw it:
//
//   - When a chat's line changes on this device (a reply lands, a message is
//     sent, the last exchange is taken back, the chat is read from Hermes),
//     this device is ahead: nothing the server has told it so far can be
//     newer. It stands by that line, and notes the lines it knows to be older:
//     the one the server had at that moment, and each line the chat had here
//     before, since the server may yet answer with any of them on its way.
//   - Once the server says the same as this device, it has caught up. After
//     that, or whenever it says something this device hasn't seen go by
//     (another device has moved the chat on), the server's line is the line,
//     until something next happens here.
//   - While the server says one of the older lines, what matters is whether
//     it has read the chat again since this device learned its own. Each of
//     its lines says which reading of the chat it's from (`v`, server/said.ts):
//       - The same reading as when this device learned its line: it hasn't
//         looked since. Still behind, and this device's line stands, however
//         long that takes (a reply taken back in an old chat can take the
//         server a minute to notice).
//       - Another reading: it has read the chat since, and doesn't say what
//         this device says. Either its reading fell in the middle of things
//         (after your message was saved and before the reply was), which the
//         next look puts right within seconds, or the chat has moved on
//         somewhere else to a line this device has seen before (another
//         device took the exchange back). The line alone can't tell the two
//         apart, so this device's stands for a short grace, by its own clock
//         and nobody else's. Then the server is asked once more, and what it
//         says once it's done reading is the line.
//     A server from before its lines said which reading they're from is only
//     ever behind: its older line stands down to nothing but a newer one.
//
// "The same" is by a line's words and whose they are. Two of the server's own
// lines can also be told apart by their times, both being Hermes's: so the
// line the server had when this device learned its own is known for the old
// one even when it reads the same as the new ("Done." after "Done.").
//
// Where the server has no line for a chat there's nothing to weigh: it hasn't
// read the chat, or nothing's said in it, and this device's own stands in
// either way (as `lineFor` has it, with or without any of this).
//
// A chat as it was kept for offline (state/kept.ts), or as it stood before
// any of this was watching, makes no such claim: it fills in only where the
// server has no line at all. Nor is the copy of the server's lines this
// device kept an answer from the server, when it's put back as the app opens.

/** A line this device stands by until the server has caught up with it. */
type Standing = {
  /** Whose chat it is. */
  agent: string
  /** The chat's last line as this device has it: null when nothing's said in it now. */
  line: Said | null
  /** Lines this device knows to be older than that, by their words: the latest of them. */
  behind: Set<string>
  /** The server's line when this device learned its own, with the reading of the chat it was from. */
  against?: Said
  /** When the server first answered from a later reading of the chat with a line that isn't this one (this device's clock). */
  doubted?: number
}

/**
 * How long this device's line stands once the server has read the chat again
 * and still says an older one: longer than a reading that fell mid-turn takes
 * to be put right (the server looks again within a few seconds), and short
 * for a row that's showing a reply another device took back.
 * A live event tied to the stored revision would let us drop this grace.
 */
export const GRACE_MS = 15_000
/**
 * The most lines a chat is known to have left behind. The server is never
 * that many behind, and a chat left open for a month of talk holds no more.
 */
export const BEHIND = 20

/** By chat. */
const standing = new Map<string, Standing>()
/** Each chat's line as it last stood here, for the chats read from Hermes or begun here. */
const stood = new Map<string, Said | null>()
/** Goes up when any of it changes, so whoever shows lines shows them again. */
let turn = 0
const watchers = new Set<() => void>()

function turned() {
  turn++
  for (const tell of [...watchers]) tell()
}

const onTurn = (tell: () => void) => {
  watchers.add(tell)
  return () => void watchers.delete(tell)
}

/** A line by what it says and who said it: when it was said is another clock's business. */
const wordsOf = (line: Said | null | undefined) => (line ? `${line.by}\n${line.text}` : '')

/** This device stands by `line` for a chat: `passed` are the lines it had here before, `theirs` the server's now. */
function stand(chat: Pick<Chat, 'id' | 'profile'>, line: Said | null, passed: (Said | null)[], theirs: Said | undefined) {
  const before = standing.get(chat.id)
  // What it knew to be older before still is, unless the server had caught up: then only what's passed since.
  const behind = new Set(before?.agent === chat.profile ? before.behind : [])
  for (const older of [...passed, theirs]) {
    // (Said again, it's the latest of them again.)
    behind.delete(wordsOf(older))
    behind.add(wordsOf(older))
  }
  behind.delete(wordsOf(line))
  for (const oldest of behind) {
    if (behind.size <= BEHIND) break
    behind.delete(oldest)
  }
  standing.set(chat.id, { agent: chat.profile, line, behind, against: theirs })
}

/** Read from Hermes (or begun here), as opposed to shown from this device's own copy while Hermes can't be read. */
const fresh = (chat: Pick<Chat, 'ready' | 'asOf'>) => chat.ready && !chat.asOf

type Seen = Pick<Chat, 'id' | 'profile' | 'items' | 'ready' | 'asOf'>

/**
 * The chats on this device changed. `theirs` gives the server's line for a
 * chat as this device last had it. `claims: false` only takes note of how
 * each chat stands (the first look, at chats that were here already).
 */
export function chatsChanged(chats: Record<string, Seen>, before: Record<string, Seen>, theirs: (agentId: string, chat: string) => Said | undefined, claims = true) {
  let changed = false
  for (const chat of Object.values(chats)) {
    const was = before[chat.id]
    if (was && was.items === chat.items && fresh(was) === fresh(chat) && was.profile === chat.profile) continue
    if (!fresh(chat)) {
      // Not Hermes's word on it: nothing to stand by.
      stood.delete(chat.id)
      changed = standing.delete(chat.id) || changed
      continue
    }
    const line = saidHere(chat.items)
    const known = stood.has(chat.id)
    const last = stood.get(chat.id) ?? null
    stood.set(chat.id, line)
    if (known && wordsOf(last) === wordsOf(line)) continue
    if (!claims) continue
    stand(chat, line, known ? [last] : [], theirs(chat.profile, chat.id))
    changed = true
  }
  for (const id of Object.keys(before)) {
    if (chats[id]) continue
    stood.delete(id)
    changed = standing.delete(id) || changed
  }
  if (changed) turned()
}

/**
 * The server answered for an agent: each line this device stood by there is
 * caught up with, moved past, still ahead, or in doubt (the rule above).
 * `reading`: the server says it's still looking, so this isn't its last word;
 * `now`: by this device's clock.
 */
export function serverSaid(agentId: string, said: Record<string, Said>, { reading = false, now = Date.now() }: { reading?: boolean; now?: number } = {}) {
  let changed = false
  for (const [id, mine] of standing) {
    if (mine.agent !== agentId) continue
    const theirs = said[id]
    const words = wordsOf(theirs)
    // Opened by link before the first list arrived: an unfamiliar line can still be
    // the server's old copy. Wait for it to finish reading before giving way.
    if (reading && !mine.against && words !== wordsOf(mine.line)) continue
    // The very line it had when this device learned its own, whatever that line reads like; or another this device knows to be older.
    const theSame = !!theirs && !!mine.against && theirs.at === mine.against.at && words === wordsOf(mine.against)
    if (theSame || (words !== wordsOf(mine.line) && mine.behind.has(words))) {
      // From the reading it was from then (or with nothing to say which): it hasn't read the chat since.
      if (theirs?.v === undefined || theirs.v === mine.against?.v) continue
      // It has, and this still isn't what it says: this device's line has its grace, and then the server's word, once it's done reading, is the word.
      mine.doubted ??= now
      if (reading || now - mine.doubted < GRACE_MS) continue
    }
    // Caught up or moved on: the server's words stand now, with the time it gives them.
    standing.delete(id)
    changed = true
  }
  if (changed) turned()
}

/** When the first of an agent's lines in doubt has had its grace, if any is in doubt. */
export function graceEnds(agentId: string) {
  let ends: number | undefined
  for (const mine of standing.values()) {
    if (mine.agent === agentId && mine.doubted !== undefined) ends = Math.min(ends ?? Infinity, mine.doubted + GRACE_MS)
  }
  return ends
}

let watching: QueryClient | undefined
let unwatch: (() => void) | undefined
/** For each agent with a line in doubt, the ask that's to settle it. */
const settling = new Map<string, ReturnType<typeof setTimeout>>()

/** For tests: as if nothing had been seen to happen here. */
export function forgetStanding() {
  standing.clear()
  stood.clear()
  for (const timer of settling.values()) clearTimeout(timer)
  settling.clear()
  turned()
}

/**
 * A line in doubt is settled by what the server says after its grace, so the
 * server is asked then, whether or not any row is asking: a row asks only
 * when its chat moves, and this chat may have moved back to where it was. If
 * it's still reading then, it's asked again shortly, as a list on screen
 * would.
 */
function settleInTime(client: QueryClient, agentId: string) {
  clearTimeout(settling.get(agentId))
  settling.delete(agentId)
  const ends = graceEnds(agentId)
  if (ends === undefined) return
  const ask = () => {
    settling.delete(agentId)
    // (The chat may have closed, or something happened in it, while this waited.)
    if (graceEnds(agentId) === undefined) return
    const { queryKey, queryFn } = saidQuery(agentId)
    // If it can't be asked, the next answer there is settles it.
    void client.fetchQuery({ queryKey, queryFn, staleTime: 0 }).catch(() => {})
  }
  settling.set(agentId, setTimeout(ask, Math.max(ends - Date.now(), READING_MS)))
}

/**
 * Watches the chats on this device and the server's answers, from when the
 * app starts (app.tsx): a chat opened by its link, before any list of chats
 * was on screen, is seen to change like any other. The chats here already are
 * only noted: when they were read against the server's last answer isn't
 * known. Gives back the way to stop (for tests).
 */
export function watchSaid(client: QueryClient): () => void {
  if (watching === client && unwatch) return unwatch
  unwatch?.()
  watching = client
  const theirs = (agentId: string, chat: string) => client.getQueryData<Known>(saidKey(agentId))?.said[chat]
  chatsChanged(useChats.getState().chats, {}, theirs, false)
  const chats = useChats.subscribe((now, before) => chatsChanged(now.chats, before.chats, theirs))
  const forgotten = onForgetKeptFor(forgetSaidFor)
  const answers = client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success') return
    const [list, agentId, what] = event.query.queryKey
    const { data: known, dataUpdatedAt } = event.query.state as { data?: Known; dataUpdatedAt: number }
    // Only what the server said: the lines this device kept, put back as the app opens, have no time (state/kept.ts),
    // and a chat's line taken out as the chat is deleted here is this device's own doing.
    if (list !== 'chats' || what !== 'said' || typeof agentId !== 'string' || !known || !dataUpdatedAt || own) return
    serverSaid(agentId, known.said, { reading: known.reading })
    settleInTime(client, agentId)
  })
  const stop = () => {
    chats()
    forgotten()
    answers()
    for (const timer of settling.values()) clearTimeout(timer)
    settling.clear()
    if (unwatch !== stop) return
    watching = unwatch = undefined
  }
  return (unwatch = stop)
}

/** One chat's line: this device's while it stands by one, or else the server's, or else whatever this device has. */
export function lineFor(agentId: string, chat: string, theirs: Said | undefined, here: Said | null | undefined): Said | undefined {
  if (deletedChats(agentId)?.has(chat)) return
  const mine = standing.get(chat)
  if (mine && mine.agent === agentId) return mine.line ?? undefined
  return theirs ?? here ?? undefined
}

/** The server's lines for an agent's chats, with this device's own where it stands by one or the server has none. */
export function mergeSaid(fetched: Record<string, Said> | undefined, here: Record<string, Said>, agentId: string | undefined): Record<string, Said> {
  const theirs = fetched ?? NONE
  let merged = theirs
  const put = (id: string, line: Said | undefined) => {
    if (theirs[id] === line) return
    if (merged === theirs) merged = { ...theirs }
    if (line) merged[id] = line
    else delete merged[id]
  }
  if (!agentId) return merged
  for (const [id, said] of Object.entries(here)) put(id, lineFor(agentId, id, theirs[id], said))
  // Where nothing's said here any more (the only exchange was taken back), the server's line is one of the older ones.
  for (const [id, mine] of standing) if (mine.agent === agentId && !mine.line) put(id, undefined)
  return merged
}

/** By chat id. Empty until it's known, and for an agent nothing has been said to. */
export function useSaid(agentId: string | undefined): Record<string, Said> {
  return useSaidList(agentId).said
}

/** The lines and whether more are on their way, from the same look at the agent's chats. */
export function useSaidList(agentId: string | undefined) {
  const client = useQueryClient()
  // (The app is watching already. This is for a page with a client of its own: the ones that show its pieces.)
  useEffect(() => void watchSaid(client), [client])
  const query = useQuery(saidQuery(agentId))
  const fetched = query.data?.said
  const here = useChats(useShallow((s) => saidOnDevice(s.chats, agentId)))
  const at = useSyncExternalStore(onTurn, () => turn)
  // (`at`: which line stands has changed, though neither list has.)
  const said = useMemo(() => mergeSaid(fetched, here, agentId), [fetched, here, agentId, at])
  const coming = !!agentId && (query.data ? query.data.reading : query.isPending && !query.isPaused)
  return { said, coming }
}

// ── One chat's, for the roster ─────────────────────────────────────────────

/** Where each agent's newest chat stood when its line was last read whole, and when that was. */
const read = new Map<string, { stamp: string; at: number }>()

/** The saved address went away or now answers for a different Hermes. */
function forgetSaidFor(hermes: string) {
  const on = (agent: string) => hermesOf(agent) === hermes
  for (const agent of read.keys()) if (on(agent)) read.delete(agent)
  for (const [agent, timer] of settling) {
    if (!on(agent)) continue
    clearTimeout(timer)
    settling.delete(agent)
  }
}

/**
 * A line that's been read is read again at most this often, and only once the
 * lists have been refreshed since: Hermes's list of agents doesn't show a
 * reply being taken back, and this catches up with one.
 */
const AGAIN_MS = 60_000

/** An agent's newest chat, as it stands at `stamp`, has had its line read. */
export function noteRead(agentId: string, stamp: string, now = Date.now()) {
  read.set(agentId, { stamp, at: now })
}

/** For tests: as if no line had been read. */
export function forgetRead() {
  read.clear()
}

/**
 * Whether an agent's lines want asking for, for the sake of its newest chat:
 * nothing's known yet, the chat has moved since its line was read, or the
 * lists were refreshed a while after.
 */
export function wantsAsking(agentId: string, stamp: string, known: { has: boolean; refreshed: boolean }, now = Date.now()) {
  const last = read.get(agentId)
  return !known.has || last?.stamp !== stamp || (known.refreshed && now - last.at > AGAIN_MS)
}

export function saidForRow(agentId: string | undefined, stamp: string, on: boolean) {
  const options = saidQuery(agentId)
  return queryOptions({
    ...options,
    // An invalidation can itself make the row due. Let the query check when it's invalidated,
    // even if nothing else on the row changed to have it render again.
    enabled: ({ state }) =>
      on && !!agentId && !!stamp && (state.data?.reading || wantsAsking(agentId, stamp, { has: !!state.data, refreshed: state.isInvalidated })),
    staleTime: 0,
    queryFn: async (request) => {
      const answer = await options.queryFn(request)
      // Only this request's whole answer counts, never the line on screen while it's on the way.
      if (agentId && !answer.reading && !request.signal.aborted) noteRead(agentId, stamp)
      return answer
    },
  })
}

// A first request is shared even if the newest chat changes before it
// answers. Follow just that request, once for the row still on screen.
export function followRow(client: QueryClient, agentId: string, stamp: string, ask: () => void) {
  const query = client.getQueryCache().find<Known>({ queryKey: saidKey(agentId) })
  if (!query?.promise || query.state.fetchStatus === 'idle') return
  let current = true
  void query.promise.then(
    (answer) => {
      if (current && !answer.reading && read.get(agentId)?.stamp !== stamp) ask()
    },
    () => {}, // A cancelled or failed request leaves retrying to the query.
  )
  return () => { current = false }
}

/**
 * The last thing said in one chat of an agent's: the roster's line for its
 * newest (`at` is when that chat last moved, as the list of agents has it).
 * Murmur's server is asked while `on` (the row's on screen), and only when
 * `wantsAsking`; what this device has seen happen there is always counted.
 */
export function useSaidIn(agentId: string | undefined, chat: { id: string; at: number } | undefined, on = true): Said | undefined {
  const client = useQueryClient()
  useEffect(() => void watchSaid(client), [client])
  const stamp = chat ? `${chat.id}:${chat.at}` : ''
  const { data, refetch } = useQuery(saidForRow(agentId, stamp, on))
  useEffect(() => {
    if (on && agentId && stamp) return followRow(client, agentId, stamp, () => void refetch({ cancelRefetch: false }))
  }, [client, agentId, stamp, on, refetch])
  const here = useChats((s) => {
    const open = chat && s.chats[chat.id]
    return open && open.profile === agentId ? saidHere(open.items) : null
  })
  useSyncExternalStore(onTurn, () => turn)
  return agentId && chat ? lineFor(agentId, chat.id, data?.said[chat.id], here) : undefined
}

// Older pages follow the agent's ordinary listing. Each has its own
// answer, so a slow page never replaces the newer lines or their tag.
export function useOlderLines(owners: Map<string, number>) {
  const pages = [...owners].flatMap(([agent, count]) =>
    Array.from({ length: Math.max(0, Math.ceil(count / 100) - 1) }, (_, i) => ({ agent, offset: (i + 1) * 100 })))
  const answers = useQueries({ queries: pages.map(({ agent, offset }) => queryOptions({
    queryKey: ['chats', agent, 'said-before', offset],
    queryFn: ({ signal, client, queryKey }) => fetchSaid(agent, client.getQueryData<Known>(queryKey), { signal, offset }),
    refetchInterval: q => q.state.data?.reading ? 60_000 : false,
    staleTime: 60_000,
    retry: 1,
  })) })
  const lines = new Map<string, Record<string, Said>>()
  pages.forEach(({ agent }, i) => {
    const found = answers[i].data?.said
    if (found) lines.set(agent, Object.assign(lines.get(agent) ?? {}, found))
  })
  return lines
}

/** A row in a mixed list watches just its own words. All of an agent's
 * rows share the same reading, even when they're on different days. */
export function useChatSaid(agent: string, id: string) {
  const { data } = useQuery({ ...saidQuery(agent), select: (known: Known) => known.said[id] })
  const here = useChats(s => {
    const chat = s.chats[id]
    return chat?.profile === agent ? saidHere(chat.items) : null
  })
  return useSyncExternalStore(onTurn, () => lineFor(agent, id, data, here))
}
