// Files that live on the Hermes host, reached through the Murmur proxy.
//
// Agents deliver files by path (MEDIA:/abs/path). The browser can't read the
// host's disk, so everything goes through Hermes's /api/fs routes:
//   /api/fs/download   streams the bytes (Range-aware, so <video> can seek)
//   /api/fs/read-text  returns a 512 KB text preview as JSON
// Both validate the path server-side and refuse credential files.

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { ios, standalone } from '@/lib/device'
import { isNative } from '@/lib/native'
import { firstHermes, hermesOf, homeOf, HERMES_PARAM, profileOf } from '@/hermes/instance'
import { rpc } from '@/hermes/gateway'

/** Where a file lives: its path on the host, and (optionally) the chat it came from and the agent (its id) whose host that is. */
export type FileRef = { path: string; sessionId?: string; profile?: string }

/**
 * A file sent to a group. Hermes keeps it with the room, not on any agent's
 * disk, and hands it back to whoever can read the message it came with.
 */
export type RoomRef = { room: string; event: string; attachment: string }

/** Where a file's bytes are: an agent's disk, or a group's. */
export type Source = FileRef | RoomRef

const inRoom = (ref: Source): ref is RoomRef => 'room' in ref

export type MediaKind = 'image' | 'video' | 'audio' | 'file'

const ext = (path: string) => /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? ''

const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp', 'ico', 'apng'])
const VIDEO = new Set(['mp4', 'm4v', 'webm', 'mov', 'ogv'])
const AUDIO = new Set(['mp3', 'wav', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'flac', 'weba'])
const TEXT = new Set([
  'txt',
  'md',
  'markdown',
  'csv',
  'tsv',
  'json',
  'jsonl',
  'ndjson',
  'yaml',
  'yml',
  'toml',
  'xml',
  'html',
  'htm',
  'css',
  'js',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'jsx',
  'py',
  'rb',
  'go',
  'rs',
  'java',
  'kt',
  'swift',
  'c',
  'h',
  'cpp',
  'hpp',
  'cs',
  'php',
  'sh',
  'bash',
  'zsh',
  'sql',
  'log',
  'ini',
  'conf',
  'cfg',
  'env',
  'lua',
  'r',
  'tex',
  'srt',
  'vtt',
  'graphql',
  'proto',
  'diff',
  'patch',
])

export function mediaKind(path: string): MediaKind {
  const e = ext(path)
  if (IMAGE.has(e)) return 'image'
  if (VIDEO.has(e)) return 'video'
  if (AUDIO.has(e)) return 'audio'
  return 'file'
}

export const isTextFile = (path: string) => TEXT.has(ext(path)) || !ext(path)
export const extOf = ext
export const baseName = (path: string) =>
  path
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() || path

/**
 * Which Hermes's disk a file is on: its agent's, or its chat's. Said in the
 * address (an image or a download carries no header), except for the first
 * Hermes, whose addresses stay as they always were.
 */
function onHost(q: URLSearchParams, ref: Pick<FileRef, 'sessionId' | 'profile'>) {
  const hermes = ref.profile ? hermesOf(ref.profile) : (homeOf(ref.sessionId) ?? firstHermes())
  if (hermes && hermes !== firstHermes()) q.set(HERMES_PARAM, hermes)
  return q
}

function query(ref: FileRef) {
  const q = new URLSearchParams({ path: ref.path })
  if (ref.sessionId) q.set('session_id', ref.sessionId)
  if (ref.profile) q.set('profile', profileOf(ref.profile))
  return onHost(q, ref).toString()
}

/** A URL the browser can stream from (img/video/audio src, or a download link). */
export const fileUrl = (ref: FileRef) => `/hermes/api/fs/download?${query(ref)}`

const key = (ref: Source) =>
  inRoom(ref) ? `room|${ref.room}|${ref.attachment}` : `${ref.profile ?? ''}|${ref.sessionId ?? ''}|${ref.path}`

// ── Bytes ───────────────────────────────────────────────────────────────────

export class FileError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function fetchOk(url: string, init?: RequestInit) {
  const res = await fetch(url, init)
  if (!res.ok) {
    const message =
      res.status === 404
        ? 'This file isn’t there anymore.'
        : res.status === 403
          ? 'This file is private.'
          : res.status === 413
            ? 'This file is too large to show.'
            : 'Couldn’t load this file.'
    throw new FileError(res.status, message)
  }
  return res
}

type Loaded = { blob: Blob; url: string }
const blobs = new Map<string, Promise<Loaded>>()

/**
 * The file's bytes as a blob URL, fetched once per page. Images open in the
 * lightbox, share and save from this same blob, so nothing loads twice.
 */
export function loadBlob(ref: Source): Promise<Loaded> {
  const k = key(ref)
  let task = blobs.get(k)
  if (!task) {
    task = (inRoom(ref) ? fromRoom(ref) : fetchOk(fileUrl(ref)).then((r) => r.blob())).then((blob) => ({
      blob,
      url: URL.createObjectURL(blob),
    }))
    task.catch(() => blobs.delete(k))
    blobs.set(k, task)
  }
  return task
}

/** A group's file, from Hermes. It comes whole, in the socket's answer. */
async function fromRoom(ref: RoomRef) {
  const file = await rpc<{ mime?: string; data_base64?: string }>(
    'groups.attachment.download',
    { room_id: ref.room, event_id: ref.event, attachment_id: ref.attachment },
    60_000,
  ).catch((error: { message?: string }) => {
    // Hermes lets a group's files go some time after the group does.
    throw /not.?found|expired|gone/i.test(String(error?.message))
      ? new FileError(404, 'This file isn’t there anymore.')
      : new FileError(0, 'Couldn’t load this file.')
  })
  if (!file.data_base64) throw new FileError(0, 'Couldn’t load this file.')
  return (await fetch(`data:${file.mime || 'application/octet-stream'};base64,${file.data_base64}`)).blob()
}

/** Forget a cached file (the agent rewrote it). */
export function forgetBlob(ref: FileRef) {
  const k = key(ref)
  const task = blobs.get(k)
  blobs.delete(k)
  task?.then(
    (l) => URL.revokeObjectURL(l.url),
    () => {},
  )
}

export function useBlob(ref: Source | null) {
  const k = ref ? key(ref) : ''
  const [state, setState] = useState<{ key: string; data?: Loaded; error?: FileError }>({ key: k })
  useEffect(() => {
    if (!ref) return
    let live = true
    loadBlob(ref).then(
      (data) => live && setState({ key: k, data }),
      (error) =>
        live &&
        setState({ key: k, error: error instanceof FileError ? error : new FileError(0, 'Couldn’t load this file.') }),
    )
    return () => {
      live = false
    }
  }, [k])
  return state.key === k ? state : { key: k }
}

// ── Size ────────────────────────────────────────────────────────────────────

const sizes = new Map<string, Promise<number | null>>()

/** The file's size, from a one-byte ranged read (Hermes has no stat route). */
export function fileSize(ref: FileRef): Promise<number | null> {
  const k = key(ref)
  let task = sizes.get(k)
  if (!task) {
    task = fetchOk(fileUrl(ref), { headers: { range: 'bytes=0-0' } })
      .then((res) => {
        void res.body?.cancel()
        const total = /\/(\d+)$/.exec(res.headers.get('content-range') ?? '')?.[1] ?? res.headers.get('content-length')
        return total ? Number(total) : null
      })
      .catch(() => null)
    sizes.set(k, task)
  }
  return task
}

export function useFileSize(ref: FileRef | null) {
  const [size, setSize] = useState<number | null>(null)
  const k = ref ? key(ref) : ''
  useEffect(() => {
    if (!ref) return
    let live = true
    fileSize(ref).then((s) => live && setSize(s))
    return () => {
      live = false
    }
  }, [k])
  return size
}

export function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  const mb = bytes / 1024 / 1024
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`
}

// ── Text ────────────────────────────────────────────────────────────────────

export type TextFile = { text: string; truncated: boolean; binary: boolean; byteSize: number; language: string }

/** A text preview (Hermes caps it at 512 KB) of a file on an agent's host. Never cached: widgets get rewritten. */
export async function readText(path: string, profile?: string): Promise<TextFile> {
  const res = await fetchOk(`/hermes/api/fs/read-text?${onHost(new URLSearchParams({ path }), { profile })}`)
  return res.json()
}

// ── Saving and sharing ──────────────────────────────────────────────────────

const nameOf = (ref: Source) => (inRoom(ref) ? 'file' : baseName(ref.path))

/** Save the file to the device. Uses the browser's download (Hermes sends it as an attachment). */
export async function download(ref: Source, name = nameOf(ref)) {
  const a = document.createElement('a')
  // (A group's file is had whole first: there's no address to fetch it from.)
  a.href = inRoom(ref) ? (await loadBlob(ref)).url : fileUrl(ref)
  a.download = name
  a.rel = 'noopener'
  document.body.append(a)
  a.click()
  a.remove()
}

export const canShareFiles = () => typeof navigator !== 'undefined' && typeof navigator.canShare === 'function'

/** Open the system share sheet with the file itself. Resolves false if sharing isn't possible. */
export async function shareFile(ref: Source, name = nameOf(ref)) {
  if (!canShareFiles()) return false
  return shareBlob((await loadBlob(ref)).blob, name)
}

/** The same, for bytes already here. */
export async function shareBlob(blob: Blob, name: string) {
  if (!canShareFiles()) return false
  // The bare type: iOS may not know what to make of Hermes's "; charset=utf-8".
  const file = new File([blob], name, { type: blob.type.split(';')[0].trim() })
  if (!navigator.canShare({ files: [file] })) return false
  try {
    await navigator.share({ files: [file] })
  } catch {
    /* dismissed */
  }
  return true
}

/** Save bytes already here with the browser's download (the desktop app asks where). */
export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.rel = 'noopener'
  document.body.append(a)
  a.click()
  a.remove()
  // (Once the browser has had time to start reading it.)
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

/**
 * Murmur opened from an iPhone's Home Screen, or as Murmur's own iPhone app,
 * is one window with no browser around it. A download has nowhere to go
 * there: iOS shows the file in that window, with no way back to the chat. So
 * saving hands the file to the share sheet instead, which saves it to Files,
 * opens it in another app or sends it.
 */
export const savesByShare = () => ios && (isNative || standalone()) && canShareFiles()

/**
 * Save the file to the device: the browser's download, or the share sheet
 * where a download would take the window. Done once the file is here, not once
 * the sheet is put away. A sheet iOS won't open (the tap was too long ago)
 * stays shut, and the file is ready for the next tap.
 */
export async function save(ref: Source, name = nameOf(ref)) {
  if (!savesByShare()) return download(ref, name)
  const { blob } = await loadBlob(ref)
  void shareBlob(blob, name)
}

/** Saving, for a button: busy while the file loads for the share sheet, and a word when it can't be had. */
export function useSave(ref: Source | null, name?: string) {
  const [saving, setSaving] = useState(false)
  const start = () => {
    if (!ref || saving) return
    // (A group's file is had whole before it's saved, too.)
    setSaving(savesByShare() || inRoom(ref))
    save(ref, name)
      .catch((e) => toast.error(e instanceof FileError ? e.message : 'Couldn’t load this file.'))
      .finally(() => setSaving(false))
  }
  return { saving, save: start }
}
