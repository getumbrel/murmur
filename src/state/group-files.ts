// Photos and files sent to a group. Hermes keeps them with the room (not on
// any one agent's disk) and hands them to each agent with the message: photos
// as pictures to look at, anything else as a file to open. It checks each one
// is what it says it is, so what goes up is named by its first bytes, not by
// what the browser guessed. A Hermes from before 0.23 takes words alone, and
// then nothing here is offered.

import { useQuery } from '@tanstack/react-query'
import { rpc } from '@/hermes/gateway'
import { firstHermes, homeOf } from '@/hermes/instance'
import { stillOn } from '@/state/kept'
import { isMissingMethod } from '@/hermes/compat'
import { fitPhoto, isPhoto } from '@/features/media/upload'
import type { FileLimits } from '@/features/chat/composer-files'

/** What one message to a group can carry (Hermes's own limits, `session_rules/hosted_attachments.py`). */
export const GROUP_LIMITS: FileLimits = {
  count: 8,
  each: 15_000_000,
  eachLabel: '15 MB',
  // A photo can always be made to fit in a megabyte, so that's all one is held to here.
  total: { bytes: 25_000_000, label: '25 MB', photo: 1_000_000 },
  where: 'in a group',
}

/** One file of a message, as `groups.send` names it: what Hermes said when it took it. */
export type RoomFile = {
  attachment_id: string
  kind: 'image' | 'pdf' | 'file'
  name: string
  size: number
  mime: string
}

const roomHermes = (room: string) => homeOf(room) ?? firstHermes()

/** Whether the group's Hermes takes photos and files. */
export function useGroupTakesFiles(room: string) {
  const hermes = roomHermes(room)
  return (
    useQuery({
      queryKey: ['group-files', hermes],
      queryFn: async () =>
        (
          await rpc<{ methods?: string[] }>('groups.capabilities', {}, undefined, hermes).catch((error) => {
            if (isMissingMethod(error)) return { methods: [] as string[] }
            throw error
          })
        ).methods?.includes('groups.attachment.upload') === true,
      staleTime: 5 * 60_000,
      retry: 1,
    }).data === true
  )
}

/**
 * How big each photo may be, so that it and everything going with it fit in
 * one message: what the other files leave, shared out.
 */
export function photoBudget(files: File[]) {
  const photos = files.filter(isPhoto).length
  if (!photos) return GROUP_LIMITS.each
  const others = files.reduce((sum, f) => sum + (isPhoto(f) ? 0 : f.size), 0)
  return Math.min(GROUP_LIMITS.each, Math.floor((GROUP_LIMITS.total!.bytes - others) / photos))
}

/**
 * Up to the group, ready for a message to name. Retried with the same
 * `uploadId`, Hermes keeps the one it already has.
 */
export async function uploadToGroup(
  room: string, uploadId: string, file: File, budget: number, hermes = roomHermes(room), valid = stillOn(hermes),
): Promise<RoomFile> {
  const sendable = isPhoto(file) ? await fitPhoto(file, budget) : file
  const bytes = new Uint8Array(await sendable.arrayBuffer())
  if (!valid()) throw new Error('The server changed.')
  const sniffed = sniff(bytes.subarray(0, 16))
  const { kind, mime } = wireType(sendable.type, sniffed, !sniffed && /^text\//i.test(sendable.type) && isText(bytes))
  const data = base64(bytes)
  const taken = await rpc<RoomFile>(
    'groups.attachment.upload',
    {
      room_id: room,
      upload_id: uploadId,
      kind,
      name: fileName(sendable.name, kind === 'image' ? `photo.${mime.split('/')[1]}` : 'file'),
      mime,
      data_base64: data,
    },
    // It goes in one piece: give a slow connection time, at 50 KB a second.
    Math.max(120_000, sendable.size / 50),
    hermes,
    valid,
  )
  const { attachment_id, name, size } = taken
  return { attachment_id, kind: taken.kind ?? kind, name, size, mime: taken.mime ?? mime }
}

/** What a failed upload says. Hermes refusing one says so; anything else was the connection. */
export function uploadError(error: unknown, name: string) {
  const said = error as { code?: unknown; message?: unknown }
  if (typeof said?.code !== 'number') return undefined
  if (/quota/i.test(String(said.message))) return 'This group can’t take any more files.'
  return `“${name}” couldn’t be sent to the group.`
}

// ── What a file is ──────────────────────────────────────────────────────────

/** The types Hermes recognises by a file's first bytes (`hosted_room_attachments.py`'s `_sniff_known_mime`). */
export function sniff(head: Uint8Array): string | undefined {
  const starts = (...bytes: number[]) => bytes.every((b, i) => head[i] === b)
  const ascii = (at: number, text: string) => [...text].every((c, i) => head[at + i] === c.charCodeAt(0))
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png'
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return 'image/gif'
  if (ascii(0, 'BM')) return 'image/bmp'
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp'
  if (ascii(0, '%PDF-')) return 'application/pdf'
  return undefined
}

/** Words Hermes will take as text: UTF-8, with no NUL in them. */
export function isText(bytes: Uint8Array) {
  if (bytes.includes(0)) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}

const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/

/**
 * How a file goes up: a photo or a PDF when its bytes say so, otherwise a file
 * of the type the browser gave, unless that type would be refused for not
 * matching (a picture or PDF it isn't, text that isn't text), when it goes as
 * plain bytes.
 */
export function wireType(declared: string, sniffed: string | undefined, text: boolean) {
  if (sniffed === 'application/pdf') return { kind: 'pdf' as const, mime: sniffed }
  if (sniffed) return { kind: 'image' as const, mime: sniffed }
  const mime = declared.split(';')[0].trim().toLowerCase()
  const refused =
    !MIME.test(mime) || mime.startsWith('image/') || mime === 'application/pdf' || (mime.startsWith('text/') && !text)
  return { kind: 'file' as const, mime: refused ? 'application/octet-stream' : mime }
}

/** A name Hermes takes: one line, no folders, at most 255 characters, its extension kept. */
export function fileName(name: string, fallback: string) {
  const clean = name
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/]/g, '-')
    .trim()
  if (!clean || clean === '.' || clean === '..') return fallback
  if ([...clean].length <= 255) return clean
  const dot = clean.lastIndexOf('.')
  const ext = dot > 0 && clean.length - dot <= 16 ? clean.slice(dot) : ''
  return [...clean.slice(0, clean.length - ext.length)].slice(0, 255 - ext.length).join('') + ext
}

function base64(bytes: Uint8Array) {
  const native = (bytes as Uint8Array & { toBase64?: () => string }).toBase64
  if (native) return native.call(bytes)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}
