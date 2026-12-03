// Reading a group's log the same way in the app (src/state/groups.ts) and on
// the server (server/watch.ts): whether a round is running, and the last
// thing said. Each group is a Hermes "hosted room" whose log is a list of events.

import { toNames, type Mentionable } from './mentions.ts'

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

/** Hide a reply while it's still on its way to being "(pass)". */
export function visibleText(text: string) {
  const t = text.trim()
  if (!t) return ''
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

/** "Atlas: Sounds good" or "You: …", from the newest thing said; empty for a brand-new group. */
export function lastLine(events: RoomEvent[], roster: Mentionable[]) {
  const said = events.findLast(
    (e) => e.kind === 'message.user' || (e.kind === 'message.member' && visibleText(String(e.payload.text ?? ''))),
  )
  if (!said) return ''
  const who = said.kind === 'message.user' ? 'You' : (roster.find((m) => m.id === memberOf(said))?.name ?? 'Someone')
  const words = plain(toNames(String(said.payload.text ?? ''), roster))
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
export function foldChats<T extends { name: string; memberIds: string[]; lastActivityAt: number }>(chats: T[]): T[][] {
  const groups = new Map<string, T[]>()
  for (const chat of chats) {
    const key = teamKey(chat.name, chat.memberIds)
    groups.set(key, [...(groups.get(key) ?? []), chat])
  }
  return [...groups.values()]
    .map((all) => all.sort((a, b) => b.lastActivityAt - a.lastActivityAt))
    .sort((a, b) => b[0].lastActivityAt - a[0].lastActivityAt)
}
