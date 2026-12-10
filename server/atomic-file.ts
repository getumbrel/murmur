// Atomic, durable file writes for Murmur's data folder: write to a sibling
// temp file with owner-only permissions, fsync before closing, then rename into
// place so a crash or power cut never leaves a half-written file.

import { randomBytes } from 'node:crypto'
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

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
