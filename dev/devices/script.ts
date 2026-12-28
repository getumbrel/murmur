// The script a run is asked for. It can be from anywhere: it goes on beside the files here, so that's where its imports
// are from, on this computer as on GitHub's.

import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Script } from './device.ts'

/** Answers what the script does. Whatever is wrong with how it's written shows here, before anything has started. */
export async function load(source: string | Buffer): Promise<Script> {
  const file = join(import.meta.dirname, `asked-${process.pid}.ts`)
  writeFileSync(file, source)
  try {
    const { default: script } = (await import(file)) as { default?: Script }
    if (typeof script !== 'function') throw new Error('A script ends by saying what it does: export default check')
    return script
  } finally {
    rmSync(file)
  }
}
