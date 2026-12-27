// Reading a group's log the same way in the app (src/state/groups.ts) and on
// the server (server/watch.ts): whether a round is running, and the last
// thing said. Each group is a Hermes "hosted room" whose log is a list of events.

import { titleCase } from './agents.ts'
import { toNames, type Mentionable } from './mentions.ts'
import { withoutSilence } from './silence.ts'

type Actor = { kind: string; id: string; profile?: string; display_name?: string }

export type RoomEvent = {
  seq: number
  event_id: string
  kind: string
  actor: Actor
  payload: Record<string, unknown>
  created_at: number
}

/** "Atlas & Nova", "Atlas, Nova & Sol", "Atlas, Nova & 2 more": a group without a name of its own. */
export function joinNames(names: string[]) {
  if (names.length <= 1) return names.join('')
  if (names.length > 3) return `${names.slice(0, 2).join(', ')} & ${names.length - 2} more`
  return `${names.slice(0, -1).join(', ')} & ${names.at(-1)}`
}

/** What ends a round: Hermes wrapped it up, it was stopped, or the room is gone. */
export const TERMINAL = new Set(['room.activity', 'room.stop_requested', 'room.disbanded'])

/** The member an event is from. */
export const memberOf = (ev: RoomEvent) => String(ev.payload.member_id ?? ev.actor.id ?? '')

/** Where Hermes runs a member's turns: on itself (`local`, or no seat in a group from before they had one), or on another Hermes (`peer`). */
type Seat = { kind?: string }

/**
 * A member that joined from another Hermes. It's none of this Hermes's agents,
 * even when its own Hermes calls it by the same name (every Hermes calls its
 * first agent `default`), so it goes by the name the room gave it. Any seat but
 * this Hermes's own counts, so one Murmur doesn't know yet is never taken for yours.
 */
export const isGuest = (m: { target?: Seat | null }) => Boolean(m.target?.kind) && m.target?.kind !== 'local'

/** A guest's name: what the room calls it, else its handle, readably. */
export const guestName = (m: { handle: string; display_name?: string }) => m.display_name?.trim() || titleCase(m.handle)

/** What an agent says in a group: nothing when it passes ("(pass)", or a silence marker), or could still be about to. */
export function visibleText(text: string, streaming = false) {
  const t = withoutSilence(text, streaming).trim()
  if ('(pass)'.startsWith(t.toLowerCase()) || /^\(pass\)\.?$/i.test(t)) return ''
  return t
}

/** Markdown as one line of words. */
export const plain = (md: string) =>
  md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#>~|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/** A round is running if the latest message hasn't been wrapped up yet. */
export function liveFromLog(events: RoomEvent[], now = Date.now()) {
  const last = events.at(-1)
  // Hermes gives up on a turn after ~30 minutes; anything older is stale.
  if (!last || now - last.created_at * 1000 > 35 * 60_000) return false
  for (let i = events.length - 1; i >= 0; i--) {
    if (TERMINAL.has(events[i].kind)) return false
    if (events[i].kind === 'message.user') return true
  }
  return false
}

/** A message's words, as the group shows them. */
function wordsOf(e: RoomEvent) {
  const text = String(e.payload.text ?? '')
  return e.kind === 'message.member' ? visibleText(text) : text
}

/** "Atlas: Sounds good" or "You: …", from the newest thing said; empty for a brand-new group. */
export function lastLine(events: RoomEvent[], roster: Mentionable[]) {
  const said = events.findLast((e) => e.kind === 'message.user' || (e.kind === 'message.member' && wordsOf(e)))
  if (!said) return ''
  const who = said.kind === 'message.user' ? 'You' : (roster.find((m) => m.id === memberOf(said))?.name ?? 'Someone')
  const words = plain(toNames(wordsOf(said), roster))
  return `${who}: ${words || sentFiles(said.payload.attachments)}`.slice(0, 140)
}

/** A message of photos and files alone, in words: "Photo", "3 photos", "notes.pdf", "A photo and 2 files". */
export function sentFiles(attachments: unknown) {
  const files = Array.isArray(attachments) ? (attachments as { kind?: string; name?: string }[]) : []
  const photos = files.filter((f) => f.kind === 'image').length
  const others = files.length - photos
  const some = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`)
  if (!others) return photos ? some(photos, 'Photo', 'photos') : ''
  if (!photos) return others === 1 ? String(files[0].name ?? 'File') : `${others} files`
  return `${some(photos, 'A photo', 'photos')} and ${some(others, 'a file', 'files')}`
}

/** What makes two chats the same group: the same agents, under the same name. */
export const teamKey = (name: string, profiles: string[]) => JSON.stringify([name, [...profiles].sort()])

/**
 * Chats gathered by group, each group's newest first, and the groups by their
 * latest chat. Hermes keeps one memory per agent per room, so a group's every
 * fresh start is a room of its own; this is what makes them one group again.
 */
export function foldChats<T extends { name: string; memberIds: string[]; originalMemberIds?: string[]; lastActivityAt: number }>(chats: T[]): T[][] {
  const groups = new Map<string, T[]>()
  for (const chat of chats) {
    const key = teamKey(chat.name, chat.originalMemberIds ?? chat.memberIds)
    groups.set(key, [...(groups.get(key) ?? []), chat])
  }
  return [...groups.values()]
    .map((all) => all.sort((a, b) => b.lastActivityAt - a.lastActivityAt))
    .sort((a, b) => b[0].lastActivityAt - a[0].lastActivityAt)
}
