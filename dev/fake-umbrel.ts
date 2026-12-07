// A pretend umbrelOS for a real Hermes to talk to (src/features/umbrel/fake-umbrel.ts
// has what it knows and how each umbrelOS answers):
//
//   node dev/fake-umbrel.ts --era 2.1 --port 8765 [--photos <folder of 01.jpg…>] [--indexed 62]
//
// Connect an agent to http://host.docker.internal:8765/mcp with the key it
// prints (Settings › Umbrel › another Umbrel takes an address and a key).
//
// It also answers GET /murmur/umbrel/photo the way Murmur's own server does, so
// the cards' gallery has pictures with nothing else running:
//
//   MURMUR_SERVER=http://localhost:8765 npm run dev:web   →   /umbrel.html

import http from 'node:http'
import fs from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { answerFakeUmbrel, fakeAlbumCover, FAKE_TOOLS, FAKE_UMBREL_KEY, FAKE_VERSION, type Era, type FakeOptions } from '../src/features/umbrel/fake-umbrel.ts'

type Rpc = Parameters<typeof answerFakeUmbrel>[1]

// ── A picture for each photo, with nothing to download ───────────────────────

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function crc(buf: Buffer) {
  let c = 0xffffffff
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type: string, data: Buffer) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'ascii')
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, tail])
}

const painted = new Map<number, { data: string; mimeType: string }>()

/** A soft sky for photo `n`: a sun low over a horizon, each in its own colours. */
function paint(n: number) {
  const had = painted.get(n)
  if (had) return had
  const size = 256
  const hue = (n * 47) % 360
  const rgb = (h: number, s: number, l: number) => {
    const f = (k: number) => {
      const a = s * Math.min(l, 1 - l)
      const t = (k + h / 30) % 12
      return Math.round(255 * (l - a * Math.max(-1, Math.min(t - 3, 9 - t, 1))))
    }
    return [f(0), f(8), f(4)]
  }
  const raw = Buffer.alloc(size * (size * 3 + 1))
  const horizon = 0.58 + ((n * 13) % 20) / 100
  const sunX = 0.25 + ((n * 29) % 50) / 100
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0
    for (let x = 0; x < size; x++) {
      const v = y / size
      const u = x / size
      const sky = v < horizon
      const glow = Math.max(0, 1 - Math.hypot(u - sunX, (v - horizon + 0.08) * 1.4) * 2.6)
      const [r, g, b] = sky ? rgb((hue + v * 60) % 360, 0.55, 0.78 - v * 0.35 + glow * 0.2) : rgb((hue + 200) % 360, 0.35, 0.34 - (v - horizon) * 0.35 + glow * 0.12)
      raw.set([r, g, b], y * (size * 3 + 1) + 1 + x * 3)
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr.set([8, 2, 0, 0, 0], 8)
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
  const picture = { data: png.toString('base64'), mimeType: 'image/png' }
  painted.set(n, picture)
  return picture
}

/** Pictures from a folder of 01.jpg, 02.jpg, …, for photos that have one there. */
function picturesFrom(folder: string): NonNullable<FakeOptions['picture']> {
  return (n) => {
    const path = join(folder, `${String(n).padStart(2, '0')}.jpg`)
    return fs.existsSync(path) ? { data: fs.readFileSync(path).toString('base64'), mimeType: 'image/jpeg' } : paint(n)
  }
}

// ── On its own ───────────────────────────────────────────────────────────────

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const flag = (name: string) => {
    const at = process.argv.indexOf(`--${name}`)
    return at > 0 ? process.argv[at + 1] : undefined
  }
  const era = (flag('era') ?? '2.1') as Era
  const port = Number(flag('port') ?? 8765)
  const picture = flag('photos') ? picturesFrom(flag('photos')!) : paint
  const options: FakeOptions = { indexed: flag('indexed') ? Number(flag('indexed')) : undefined, picture }
  if (!FAKE_TOOLS[era]) throw new Error(`--era is 2.1, 2.0 or preview`)
  http
    .createServer((req, res) => {
      let raw = ''
      req.on('data', (c) => (raw += c))
      req.on('end', () => {
        const send = (status: number, value?: unknown) => {
          res.writeHead(status, { 'content-type': 'application/json' })
          res.end(value === undefined ? undefined : JSON.stringify(value))
        }
        const url = new URL(req.url ?? '/', 'http://localhost')
        if (url.pathname === '/murmur/umbrel/photo') {
          const album = url.searchParams.get('album')
          const n = album ? fakeAlbumCover(album) : parseInt((url.searchParams.get('id') ?? '').slice(0, 2), 16)
          if (!n) return send(404, { error: 'not_found' })
          const { data, mimeType } = picture(n)
          res.writeHead(200, { 'content-type': mimeType, 'cache-control': 'no-store' })
          return void res.end(Buffer.from(data, 'base64'))
        }
        if (url.pathname !== '/mcp') return send(404, { error: 'Not Found' })
        if (req.headers.authorization !== `Bearer ${FAKE_UMBREL_KEY}`) return send(401, { jsonrpc: '2.0', error: { code: -32001, message: 'Unauthorized' }, id: null })
        if (req.method !== 'POST') return send(405, { error: 'Method not allowed' })
        let body: Rpc | Rpc[]
        try {
          body = JSON.parse(raw) as Rpc | Rpc[]
        } catch {
          return send(400, { error: 'Bad request' })
        }
        const answers = (Array.isArray(body) ? body : [body]).map((m) => answerFakeUmbrel(era, m, options)).filter((a) => a !== null)
        if (!answers.length) return send(202)
        send(200, Array.isArray(body) ? answers : answers[0])
      })
    })
    .listen(port, () => {
      console.log(`A pretend umbrelOS ${FAKE_VERSION[era].version} at http://localhost:${port}/mcp`)
      console.log(`Key: ${FAKE_UMBREL_KEY}`)
    })
}
