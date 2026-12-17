// Home asks whether there's a newer Murmur in the Umbrel App Store.
// Only a Murmur on an Umbrel looks, and if it can't tell it says nothing.
//
//   GET /murmur/update → { newer: the store's version, or null }

import { once } from 'node:events'
import type http from 'node:http'
import { builtVersion, memo, setting } from './config.ts'
import { onUmbrel } from './discovery.ts'
import { sendJson } from './http.ts'

const MANIFEST = 'https://raw.githubusercontent.com/getumbrel/umbrel-apps/refs/heads/master/murmur/umbrel-app.yml'
const KEEP_MS = 5 * 60_000

/** Only the package's own version, never one indented under another key. */
export function storeVersion(text: string) {
  if (text.trimStart().startsWith('<')) return null
  return /^version:[ \t]*(["']?)([\w.+-]{1,32})\1[ \t]*(?:#.*)?\r?$/m.exec(text)?.[2] ?? null
}

function parts(version: string) {
  const match = /^(\d+(?:\.\d+)*)(?:-(.+))?$/.exec(version.trim().replace(/^v/, ''))
  if (!match) return null
  return { numbers: match[1].split('.').map(BigInt), suffix: match[2] }
}

// An Umbrel package can be built again without a new Murmur image.
// The plain version comes first. A suffix we don't know tells us nothing.
function build(suffix: string | undefined) {
  if (!suffix) return -1n
  const match = /^(?:patch[.-])?(\d+)$/i.exec(suffix)
  return match ? BigInt(match[1]) : null
}

export function storeNewer(store: string, mine: string): boolean {
  const a = parts(store)
  const b = parts(mine)
  if (!a || !b) return false
  for (let i = 0; i < Math.max(a.numbers.length, b.numbers.length); i++) {
    const left = a.numbers[i] ?? 0n
    const right = b.numbers[i] ?? 0n
    if (left !== right) return left > right
  }
  const theirs = build(a.suffix)
  const ours = build(b.suffix)
  return theirs !== null && ours !== null && theirs > ours
}

type Deps = {
  onUmbrel: () => boolean
  ownVersion: () => string | null
  fetch: typeof fetch
  url?: string
  now?: () => number
  timeoutMs?: number
}

async function readStore(deps: Deps, signal: AbortSignal) {
  const res = await deps.fetch(deps.url ?? MANIFEST, {
    method: 'GET',
    redirect: 'follow',
    credentials: 'omit',
    cache: 'no-store',
    headers: { 'user-agent': 'Murmur' },
    signal,
  })
  if (!res.ok || !res.body) {
    void res.body?.cancel().catch(() => {})
    return null
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of res.body) {
    size += chunk.byteLength
    if (size > 64 * 1024) return null
    chunks.push(chunk)
  }
  return storeVersion(Buffer.concat(chunks).toString('utf8'))
}

type Update = { newer: string | null }

export function createUpdateCheck(deps: Deps) {
  const now = deps.now ?? Date.now
  let last: { at: number; answer: Update } | undefined
  let checking: Promise<Update> | null = null

  async function ask(): Promise<Update> {
    const mine = deps.ownVersion()
    if (!mine) return { newer: null }
    const signal = AbortSignal.timeout(deps.timeoutMs ?? 5000)
    // Stop waiting even if the request never answers its abort.
    const store = await Promise.race([readStore(deps, signal), once(signal, 'abort').then(() => null)])
    return { newer: store && storeNewer(store, mine) ? store : null }
  }

  // Share one request across devices. Keep even a failed answer for as long as GitHub caches the file.
  return async (): Promise<Update> => {
    try {
      if (!deps.onUmbrel()) return { newer: null }
      if (last && now() - last.at < KEEP_MS) return last.answer
      if (checking) return checking
      checking = ask().catch(() => ({ newer: null }))
      const answer = await checking
      checking = null
      last = { at: now(), answer }
      return answer
    } catch {
      return { newer: null }
    }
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
  sendJson(res, 200, await check())
  return true
}
