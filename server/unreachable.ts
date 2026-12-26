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

/** Why a request to a Hermes failed: `nameNotFound` when its name couldn't be looked up. `url` as normalizeUrl left it. */
export async function whyUnreachable(error: unknown, url: string): Promise<{ error: string; nameNotFound?: true }> {
  const { hostname, port, protocol } = new URL(url)
  if (isContainer(hostname) || !(await nameLost(error, hostname))) return { error: UNREACHABLE }
  // On Hermes's own port an IP address does as well. Behind HTTPS or a proxy, only the name does.
  const next =
    protocol === 'http:' && port
      ? `or try its IP address, like ${url.replace(`//${hostname}`, '//192.168.1.20')}.`
      : 'and that the name works on the computer running Murmur.'
  return { error: `Murmur couldn’t find “${hostname}”. Check the spelling, ${next}`, nameNotFound: true }
}
