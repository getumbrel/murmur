// The relay in Murmur's own app (iPhone or Android), from the page's side.
// Inside the app it listens on this device and passes every request on to the person's own
// Murmur, wherever that runs. A few things it answers itself, under
// /__app/api/ on the page's own address: which Murmurs this device knows and
// which it opens, showing a code to the Murmur it names, opening another of
// the ones it knows, and forgetting one. In a browser there's no relay, and
// nothing here is asked.

/** The device the app is on, in the words people use for it: Apple's names, and on Android just what it is. */
export type Device = 'iPhone' | 'iPad' | 'Mac' | 'phone' | 'tablet'

/**
 * A Murmur this device knows: one whose code it was shown (Settings › Devices
 * › Add a device, in Murmur itself). It's reached wherever the device is, by a
 * key the two hold, never at an address.
 */
export type Murmur = {
  /** What the app knows it by (64 hex): sent back to open or forget it, never shown. */
  id: string
  /** Where its person opens it in a browser, as it said when it let this device in ("umbrel.local"). Only for show. Null when it couldn't say. */
  name: string | null
  /** When this device was let in, in milliseconds since 1970. */
  added: number
}

export type RelayState = {
  app: { platform: 'ios' | 'macos' | 'android'; device: Device; version: string }
  /** The Murmur this device opens, or null before there is one. */
  murmur: Murmur | null
  /** Every Murmur this device knows, the one it opens among them, oldest first. */
  murmurs: Murmur[]
  /**
   * Why the app's own page is showing in Murmur's place, when it is: nothing
   * answered; Murmur is newer than this app can work with; or older than it needs.
   */
  reach: null | 'unreachable' | 'app-too-old' | 'murmur-too-old'
  /**
   * A Murmur that no longer knows this device (it was removed there, in Settings › Devices) and that the app has let go
   * of, as Forget does: said, by the name it went by, until a Murmur is opened or added. Missing from an app before it.
   */
  removed?: { name: string | null } | null
}

/**
 * Why a code didn't lead to its Murmur:
 *   invalid      not a Murmur code at all
 *   device       this device couldn't read or save its key
 *   unreachable  nothing answered: the Murmur is off, or this device is offline
 *   code         its Murmur wouldn't take it: used already, or too old
 *   busy         its Murmur has had too many wrong codes, and takes none for a minute
 */
export type Problem = 'invalid' | 'device' | 'unreachable' | 'code' | 'busy'

const PROBLEMS = new Set<string>(['invalid', 'device', 'unreachable', 'code', 'busy'])

/** The relay said no, and why. Anything else that goes wrong is a plain Error. */
export class RelayProblem extends Error {
  constructor(readonly problem: Problem) {
    super(problem)
  }
}

/** Why it didn't work, when the relay said: undefined for anything else (the relay itself not answering, say). */
export const problemOf = (error: unknown) => (error instanceof RelayProblem ? error.problem : undefined)

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/__app/api/${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = (await res.json().catch(() => null)) as (T & { error?: unknown }) | null
  if (res.ok && data) return data
  // 422 says which of the problems it is; anything else is unexpected.
  if (typeof data?.error === 'string' && PROBLEMS.has(data.error)) throw new RelayProblem(data.error as Problem)
  throw new Error(`The app returned ${res.status}`)
}

export const relay = {
  state: () => call<RelayState>('GET', 'state'),
  /**
   * Shows a code to the Murmur it names. If the Murmur takes it, this device is one it lets in from then on, and it's
   * the Murmur this device opens: once this has answered, `/` is that Murmur.
   */
  pair: (code: string) => call<{ ok: true; id: string }>('POST', 'pair', { code }),
  /** Opens another of the Murmurs this device knows. Once it has answered, `/` is that Murmur. */
  open: (id: string) => call<{ ok: true }>('POST', 'open', { id }),
  /** Forgets one (the one this device opens, unless told which). Another it knows, if there is one, is opened in its place. */
  forget: (id?: string) => call<{ ok: true }>('POST', 'forget', id ? { id } : {}),
}
