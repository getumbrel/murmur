// Home asks whether there's a newer Murmur in the Umbrel App Store.
// Only a Murmur on an Umbrel looks, and if it can't tell it says nothing.
//
//   GET /murmur/update → { newer: the store's version, or null }

import type http from 'node:http'
import { olderThan } from '../shared/native-app.ts'
import { builtVersion, memo, setting } from './config.ts'
import { onUmbrel } from './discovery.ts'
import { sendJson } from './http.ts'

const MANIFEST = 'https://raw.githubusercontent.com/getumbrel/umbrel-apps/refs/heads/master/murmur/umbrel-app.yml'
/** As long as GitHub keeps serving the file it has. */
const KEEP_MS = 5 * 60_000

/** Only the package's own version, never one indented under another key. */
export const storeVersion = (text: string) => /^version:[ \t]*(["']?)([\w.+-]{1,32})\1[ \t]*(?:#.*)?\r?$/m.exec(text)?.[2]

// An Umbrel package can be built again without a new Murmur: "0.22.0-patch.1", or "0.22.0-1".
// Any other suffix isn't a number, so it's neither newer nor older.
const build = (version: string) => Number(version.replace(/^[^-]*-?(?:patch[.-])?/i, ''))

export const storeNewer = (store: string, mine: string) =>
  olderThan(mine, store) || (!olderThan(store, mine) && build(store) > build(mine))

type Deps = {
  onUmbrel: () => boolean
  ownVersion: () => string | null
  fetch: typeof fetch
  now?: () => number
}

export function createUpdateCheck({ onUmbrel, ownVersion, fetch, now = Date.now }: Deps) {
  let last: { at: number; newer: Promise<string | null> } | undefined

  async function ask() {
    const mine = onUmbrel() && ownVersion()
    if (!mine) return null
    const res = await fetch(MANIFEST, { headers: { 'user-agent': 'Murmur' }, signal: AbortSignal.timeout(5000) })
    const store = res.ok && storeVersion(await res.text())
    return store && storeNewer(store, mine) ? store : null
  }

  // One request for every device, and its answer kept even when there was none.
  return () => {
    if (!last || now() - last.at >= KEEP_MS) last = { at: now(), newer: ask().catch(() => null) }
    return last.newer
  }
}

const updateCheck = memo(() =>
  createUpdateCheck({
    onUmbrel,
    ownVersion: () => setting('MURMUR_UMBREL_VERSION')?.trim() || builtVersion(),
    fetch,
  }),
)

export async function handleUpdate(req: http.IncomingMessage, res: http.ServerResponse, path: string) {
  if (path !== '/murmur/update' || req.method !== 'GET') return false
  const check = updateCheck()
  sendJson(res, 200, { newer: await check() })
  return true
}
