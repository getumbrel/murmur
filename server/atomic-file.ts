// Atomic, durable file writes for Murmur's data folder: write to a sibling
// temp file with owner-only permissions, fsync before closing, then rename into
// place so a crash or power cut never leaves a half-written file.
//
// And reads that take only a file that isn't there for empty. One that can't be
// read just now, or that's damaged, may be all there is of someone's Hermes or
// phones: it's moved aside, whole, before anything is written in its place.

import { randomBytes } from 'node:crypto'
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** Files that are there and couldn't be read, to be moved aside by the next write. */
const unread = new Set<string>()

/** What a JSON file holds: undefined when there's no such file, null when it's there and can't be read, or isn't JSON. */
export function readKept<T>(file: string): T | null | undefined {
  const again = unread.delete(file)
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch (error) {
    // (What's wrong with the JSON isn't logged: the error can quote what's in it, a password too.)
    const { code = 'it’s damaged' } = error as NodeJS.ErrnoException
    if (code === 'ENOENT') return undefined
    unread.add(file)
    if (!again) console.warn(`Murmur: couldn’t read ${file} (${code}). It’s moved aside before anything is written in its place.`)
    return null
  }
}

export type WriteAtomicOptions = {
  /** Flush file contents to disk before renaming into place. Default: true. */
  fsync?: boolean
}

export function writeAtomicSync(
  file: string,
  data: string | Buffer,
  mode = 0o600,
  { fsync = true }: WriteAtomicOptions = {},
) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  let fd: number | undefined
  try {
    fd = openSync(tmp, 'w', mode)
    writeFileSync(fd, data)
    if (fsync) fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    chmodSync(tmp, mode)
    // What couldn't be read is moved aside first, unless someone has taken it away meanwhile.
    if (unread.has(file) && readKept(file) !== undefined) renameSync(file, `${file}.unreadable-${Date.now()}`)
    unread.delete(file)
    renameSync(tmp, file)
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // Best-effort close.
      }
    }
    try {
      unlinkSync(tmp)
    } catch {
      // Best-effort cleanup of temp file.
    }
    throw error
  }
}
