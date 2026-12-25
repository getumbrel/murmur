// Asking Murmur's own server (/murmur/…), as rest.ts asks Hermes through it.

import { HERMES_GONE } from './instance'
import { hermesHeaders, SESSION_CHECK } from './rest'

type Ask = Omit<RequestInit, 'body' | 'headers'> & {
  /** Sent as JSON. */
  body?: object
  headers?: Record<string, string>
  /** The Hermes it's about, when it's about one. */
  hermes?: string | null
}

/**
 * What Murmur's server says, whether it went well or not: `data` is null when
 * that isn't JSON. Fails, in words, only when there's no answer. Each caller
 * says the rest its own way.
 */
export async function askMurmur<T>(path: string, { body, headers, hermes, ...init }: Ask = {}) {
  const sent = body ? { 'content-type': 'application/json', ...headers } : headers
  let res: Response
  try {
    res = await fetch(path, {
      cache: 'no-store',
      ...init,
      headers: hermes === undefined ? sent : hermesHeaders(sent, hermes),
      body: body && JSON.stringify(body),
    })
  } catch {
    throw new Error('Can’t reach Murmur. Check your connection, then try again.')
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: unknown }) | null
  if (data?.error === 'hermes_gone') window.dispatchEvent(new Event(HERMES_GONE))
  if (res.status === 401 && data?.error === 'signed_out') window.dispatchEvent(new Event(SESSION_CHECK))
  return { ok: res.ok, status: res.status, data }
}
