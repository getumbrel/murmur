// Why nothing answered at a Hermes's address, in words ready to show.
//
// A name in it is looked up where Murmur's server runs, not on the phone or
// computer it was typed on. One that opens in a browser there (Tailscale's, a
// router's, "studio.local") may mean nothing here, above all in a container.
// That says nothing about Hermes, which may well be up, so it isn't blamed.

import { lookup } from 'node:dns/promises'
import { setTimeout as pause } from 'node:timers/promises'
import { builtinConfig, UMBREL_HOST } from './config.ts'

export const UNREACHABLE = 'Couldn’t reach that address. Check that Hermes is running and the address is right.'

// (Newer versions of the Hermes Agent app let Murmur through and check it themselves.)
export const UMBREL_LOGIN =
  'Your Umbrel asks for its login before it opens Hermes. Update the Hermes Agent app on your Umbrel, then try again.'

/** How long a name may take to be found again. It was just looked up, so one that's known is known at once. */
const KNOWN_MS = 1000

/** Whether a request got nowhere because the name in its address couldn't be looked up. */
async function nameLost(error: unknown, hostname: string): Promise<boolean> {
  const { name, cause } = error as { name?: string; cause?: { syscall?: string; code?: string } }
  if (cause?.syscall === 'getaddrinfo') return true
  // Out of time. Nobody answering for the name may be what took it, which isn't said: so it's looked up again.
  if (name !== 'TimeoutError' && cause?.code !== 'UND_ERR_CONNECT_TIMEOUT') return false
  const found = lookup(hostname.replace(/^\[|\]$/g, '')).then(() => false, () => true)
  return Promise.race([found, pause(KNOWN_MS, true)])
}

/**
 * The Hermes Agent app on umbrelOS and the built-in answer at their container's name. Docker forgets it when they
 * stop, so there it is Hermes that's down. And nobody typed that name, so it's never shown.
 */
const isContainer = (hostname: string) => {
  const builtin = builtinConfig()
  return hostname === UMBREL_HOST || (!!builtin && hostname === new URL(builtin.url).hostname)
}

/**
 * Whether umbrelOS answered instead of its Hermes Agent app, to ask for the Umbrel login. It sends every request on to
 * its login page (umbrelOS 2: `:2000/app-auth?…`, before that `:2000/?…`) with the app's name and the very path that
 * was asked for. All of it has to be there: any other answer isn't the Umbrel's, and is never called that.
 */
export function asksUmbrelLogin(res: Response): boolean {
  const to = res.status === 302 ? res.headers.get('location') : null
  if (!to || !URL.canParse(to) || !URL.canParse(res.url)) return false
  const { port, pathname, searchParams: query } = new URL(to)
  const asked = new URL(res.url)
  return (
    port === '2000' &&
    (pathname === '/app-auth' || pathname === '/') &&
    query.get('origin') === 'host' &&
    query.get('app') === 'hermes-agent' &&
    query.get('path') === asked.pathname + asked.search
  )
}

/** Why a request to a Hermes failed: `nameNotFound` when its name couldn't be looked up. `url` as normalizeUrl left it. */
export async function whyUnreachable(error: unknown, url: string): Promise<{ error: string; nameNotFound?: true }> {
  const { hostname, port, protocol } = new URL(url)
  if (isContainer(hostname) || !(await nameLost(error, hostname))) return { error: UNREACHABLE }
  // On Hermes's own port an IP address does as well. Behind HTTPS or a proxy, only the name does.
  const next =
    protocol === 'http:' && port
      ? `or try its IP address, like ${url.replace(`//${hostname}`, '//192.168.1.20')}.`
      : 'and that the name works on the computer running Murmur.'
  // (Only the computer itself answers for its ".local" name, so one that's off can't be told from one misspelt.)
  const check = hostname.endsWith('.local') ? 'Check that it’s on and the spelling is right,' : 'Check the spelling,'
  return { error: `Murmur couldn’t find “${hostname}”. ${check} ${next}`, nameNotFound: true }
}
