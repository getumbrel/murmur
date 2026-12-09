// The relay in Murmur's own app (iPhone or Android), from the page's side.
// Inside the app it listens on this device and passes every request on to the person's own
// Murmur, wherever that runs. A few things it answers itself, under
// /__app/api/ on the page's own address: which Murmur this device opens,
// looking for one on the network, checking an address someone typed, and
// choosing or forgetting one. In a browser there's no relay, and nothing here
// is asked.

/**
 * On an Umbrel, or anywhere else on a network. `anywhere` is one a code led to
 * (Settings › Anywhere › Add a phone, in Murmur itself): it has no address
 * this device could name, and is reached wherever the device is.
 */
export type Where = 'umbrel' | 'network' | 'anywhere'

/** The device the app is on, in the words people use for it: Apple's names, and on Android just what it is. */
export type Device = 'iPhone' | 'iPad' | 'Mac' | 'phone' | 'tablet'

/** A Murmur the relay found, or checked at an address. */
export type Found = {
  /** Where it answers ("http://umbrel.local:18793"): sent back to connect. */
  origin: string
  /** What to show for it ("umbrel.local"): no scheme, and no port unless it's an unusual one. */
  host: string
  where: Where
  /** It asks the person to sign in (to their Umbrel, say) before it opens. */
  signIn: boolean
}

export type RelayState = {
  app: { platform: 'ios' | 'macos' | 'android'; device: Device; version: string }
  /** The Murmur this device opens, or null before one is chosen. */
  server: null | (Pick<Found, 'origin' | 'host' | 'where'> & { /** It can be reached away from home too. Missing in older builds. */ anywhere?: boolean })
  /**
   * Why the app's own page is showing in Murmur's place, when it is: nothing
   * answered, the device won't let the app onto the network, or an Umbrel answered
   * with a certificate that isn't the one the app remembers for it.
   */
  reach: null | 'unreachable' | 'local-network-denied' | 'identity-changed'
}

/**
 * Why an address can't be used:
 *   invalid               not an address
 *   unreachable           nothing answered
 *   not-murmur            something answered that isn't Murmur
 *   hermes                it's a Hermes itself, not Murmur
 *   local-network-denied  the device won't let the app onto the network
 *   code                  a code its Murmur wouldn't take: used already, or too old
 */
export type Problem = 'invalid' | 'unreachable' | 'not-murmur' | 'hermes' | 'local-network-denied' | 'code'

const PROBLEMS = new Set<string>(['invalid', 'unreachable', 'not-murmur', 'hermes', 'local-network-denied', 'code'])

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
  /** Looks on the network: back within about three seconds with whatever it found. `denied`: the device wouldn't let it look. */
  find: () => call<{ found: Found[]; denied: boolean }>('POST', 'find'),
  /**
   * Checks an address as the person typed it ("umbrel.local", "192.168.1.20:3000", "https://murmur.example.com").
   * A code from a Murmur's Settings goes the same way: the app shows it to that Murmur, which lets this device in.
   */
  probe: (address: string) => call<{ found: Found }>('POST', 'probe', { address }).then((answer) => answer.found),
  /** Makes it this device's Murmur. Once it has answered, `/` is that Murmur. */
  connect: (origin: string) => call<{ ok: true }>('POST', 'connect', { origin }),
  /** This device has no Murmur again. */
  forget: () => call<{ ok: true }>('POST', 'forget'),
}
