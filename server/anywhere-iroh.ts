// The iroh library (@number0/iroh), as Anywhere uses it (anywhere.ts). It's
// the server's one dependency, and an optional one: a binary made per
// platform, loaded the first time it's needed. Where it can't be loaded (the
// desktop app doesn't carry it; a machine it has no build for), Anywhere says
// it isn't available and the rest of Murmur never notices.
//
// The library's bytes are plain arrays of numbers. They become Buffers here,
// and nowhere else.

import type { Connection, Endpoint, Library, Stream } from './anywhere.ts'

type Iroh = typeof import('@number0/iroh')
type IrohConnection = import('@number0/iroh').Connection
type IrohStream = import('@number0/iroh').BiStream

const READ_BYTES = 64 * 1024
const hex = (bytes: number[]) => Buffer.from(bytes).toString('hex')
const bytesOf = (text: string) => Array.from(Buffer.from(text))

function stream({ send, recv }: IrohStream): Stream {
  return {
    async read() {
      // (The library gives nothing, rather than saying so, once the other side has finished.)
      const bytes = await recv.read(READ_BYTES)
      return bytes.length ? Buffer.from(bytes) : null
    },
    write: (bytes) => send.writeAll(Array.from(bytes)),
    finish: () => send.finish(),
    left: () =>
      send.stopped().then(
        () => {},
        () => {},
      ),
    // Each waits its turn behind a read or a write still under way; one that never ends goes with the connection.
    stop: () => void recv.stop(0n).catch(() => {}),
    reset() {
      void send.reset(1n).catch(() => {})
      void recv.stop(1n).catch(() => {})
    },
  }
}

function connection(conn: IrohConnection): Connection {
  return {
    remoteId: hex(conn.remoteId().toBytes()),
    accept: () =>
      conn.acceptBi().then(
        (bi) => stream(bi),
        () => null,
      ),
    close(reason) {
      try {
        conn.close(0n, bytesOf(reason))
      } catch {
        // Closed already.
      }
    },
  }
}

function library(iroh: Iroh): Library {
  return {
    idOf: (key) => hex(iroh.SecretKey.fromBytes(Array.from(key)).public().toBytes()),
    async bind({ key, alpn, relays }, serve) {
      const builder = iroh.Endpoint.builder()
      // The library's own setup is its makers' relays, and the lookup that finds an endpoint by its id. A set of
      // relays takes the place of theirs and keeps the lookup. An empty set is neither: only a caller that's told
      // where this is can find it (the tests).
      if (relays && !relays.length) builder.applyMinimal()
      else builder.applyN0()
      if (relays?.length) builder.relayMode(iroh.RelayMode.customFromUrls(relays))
      builder.secretKey(Array.from(key))
      builder.alpns([bytesOf(alpn)])
      const endpoint = await builder.bind()
      void (async () => {
        for (;;) {
          const incoming = await endpoint.acceptNext().catch(() => null)
          if (!incoming) break
          // Each handshake on its own, so a slow one holds nobody up. One that fails was nobody.
          incoming
            .accept()
            .then((accepting) => accepting.connect())
            .then(
              (conn) => serve(connection(conn)),
              () => {},
            )
        }
      })()
      return {
        relay: () => endpoint.addr().relayUrl(),
        // (With no relays there's none to wait for.)
        ready: () => (relays && !relays.length ? Promise.resolve() : endpoint.online()),
        addresses: () => endpoint.boundSockets(),
        close: () => endpoint.close(),
      } satisfies Endpoint
    },
  }
}

/** The library, or null where it can't be loaded. */
export async function loadIroh(): Promise<Library | null> {
  try {
    // Named in two parts so a bundler leaves it be: the desktop app's bundle has no library to find.
    const name = ['@number0', 'iroh'].join('/')
    const loaded = (await import(name)) as Iroh & { default?: Iroh }
    return library(loaded.default ?? loaded)
  } catch (error) {
    // Not installed is expected somewhere; installed and not loading is worth a line.
    if ((error as NodeJS.ErrnoException).code !== 'ERR_MODULE_NOT_FOUND') {
      console.warn(`Murmur: Anywhere isn’t available on this machine (${(error as Error).message.split('\n')[0]}).`)
    }
    return null
  }
}
