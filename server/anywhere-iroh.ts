// The iroh library (@number0/iroh), as Anywhere uses it (anywhere.ts). It's
// the server's one dependency, and an optional one: a binary made per
// platform, loaded the first time it's needed. Where it can't be loaded (a
// machine it has no build for, an Intel Mac's desktop app among them),
// Anywhere says it isn't available and the rest of Murmur never notices.
//
// The library's bytes are Uint8Arrays. A Buffer is one, so Murmur's go in as
// they are, and the library's come out as Buffers over the same memory.

import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { Connection, Endpoint, Library, Stream } from './anywhere.ts'

type Iroh = typeof import('@number0/iroh')
type IrohConnection = import('@number0/iroh').Connection
type IrohStream = import('@number0/iroh').BiStream
type RelayStatus = import('@number0/iroh').RelayStatus

const READ_BYTES = 64 * 1024
const MAX_CONCURRENT_BI_STREAMS = 64n
const buffer = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const hex = (bytes: Uint8Array) => buffer(bytes).toString('hex')

function stream({ send, recv }: IrohStream): Stream {
  return {
    async read() {
      // (The library gives nothing, rather than saying so, once the other side has finished.)
      const bytes = await recv.read(READ_BYTES)
      return bytes.length ? buffer(bytes) : null
    },
    // (Not copied: the library reads them as it sends, and nothing here changes a Buffer once it's written.)
    write: (bytes) => send.writeAll(bytes),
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
  try {
    conn.setMaxConcurrentBiStreams?.(MAX_CONCURRENT_BI_STREAMS)
  } catch {
    // Ignore if closed or unsupported.
  }
  return {
    remoteId: hex(conn.remoteId().toBytes()),
    accept: () =>
      conn.acceptBi().then(
        (bi) => stream(bi),
        () => null,
      ),
    close(reason) {
      try {
        conn.close(0n, Buffer.from(reason))
      } catch {
        // Closed already.
      }
    },
  }
}

function library(iroh: Iroh): Library {
  return {
    idOf: (key) => hex(iroh.SecretKey.fromBytes(key).public().toBytes()),
    async bind({ key, alpn, relays }, serve) {
      const builder = iroh.Endpoint.builder()
      // The library's own setup is its makers' relays, and the lookup that finds an endpoint by its id. A set of
      // relays takes the place of theirs and keeps the lookup. An empty set is neither: only a caller that's told
      // where this is can find it (the tests).
      if (relays && !relays.length) builder.applyMinimal()
      else builder.applyN0()
      if (relays?.length) builder.relayMode(iroh.RelayMode.customFromUrls(relays))
      builder.secretKey(key)
      builder.alpns([Buffer.from(alpn)])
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
        watchHome(told) {
          // The library tells of every relay it means to be at home on, connected or not: home is those it's connected to.
          // (It calls back with an error first, whatever its types say, and it's never one.)
          const heard = (...said: unknown[]) => {
            const relays = (said.find(Array.isArray) as RelayStatus[] | undefined) ?? []
            told(relays.filter((relay) => relay.isConnected).map((relay) => relay.url))
          }
          const watching = endpoint.watchHomeRelay(heard as never)
          return () => void watching.stop().catch(() => {})
        },
        // Added to or taken from the relays it may use, as it runs: the endpoint and its connections stay as they are,
        // and it moves its home within seconds.
        publicRelays: () => iroh.RelayMode.defaultMode().relayMap().urls(),
        async usePublic(on) {
          for (const url of iroh.RelayMode.defaultMode().relayMap().urls()) {
            if (on) await endpoint.insertRelay({ url })
            else await endpoint.removeRelay(url)
          }
        },
      } satisfies Endpoint
    },
  }
}

/**
 * True when the library simply has no binary for this machine (e.g. a universal Mac build on Intel), not a broken binary
 * failing to load. (The library's loader keeps only the message of each place it looked, not its code.)
 */
function missingBinary(error: unknown): boolean {
  const err = error as NodeJS.ErrnoException & { cause?: unknown }
  if (err?.code === 'ERR_MODULE_NOT_FOUND' || err?.code === 'MODULE_NOT_FOUND') return true
  if (typeof err?.message === 'string' && err.message.startsWith('Cannot find native binding')) {
    let cur: unknown = err.cause
    if (!cur) return true
    while (cur && typeof cur === 'object') {
      const cause = cur as NodeJS.ErrnoException & { cause?: unknown }
      const notFound =
        cause.code === 'MODULE_NOT_FOUND' ||
        cause.code === 'ERR_MODULE_NOT_FOUND' ||
        (typeof cause.message === 'string' && /^(Cannot find module |Unsupported (architecture|OS))/.test(cause.message))
      if (!notFound) return false
      cur = cause.cause
    }
    return true
  }
  return false
}

/**
 * The library, or null where it can't be loaded. `from`: a folder that holds it, for an app that carries it beside
 * itself rather than in node_modules (the desktop app: desktop/scripts/after-pack.cjs puts it there, with the binary
 * for the machine the app is built for).
 */
export async function loadIroh(from?: string): Promise<Library | null> {
  try {
    let loaded: Iroh & { default?: Iroh }
    if (from) {
      // Required where it lies, by its own path: the binary beside it is found from there.
      loaded = createRequire(join(from, 'index.js'))('./index.js') as Iroh
    } else {
      // Named in two parts so a bundler leaves it be: the desktop app's bundle doesn't hold it (it's carried beside it).
      const name = ['@number0', 'iroh'].join('/')
      loaded = (await import(name)) as Iroh & { default?: Iroh }
    }
    return library(loaded.default ?? loaded)
  } catch (error) {
    // Not installed (or no binary for this platform/arch, e.g. universal Mac on Intel) is expected;
    // a binary present and failing to load is worth a line.
    if (!missingBinary(error)) {
      console.warn(`Murmur: Anywhere isn’t available on this machine (${(error as Error).message.split('\n')[0]}).`)
    }
    return null
  }
}
