// Murmur's notification forwarder: how a note from someone's own Murmur reaches
// Murmur's iPhone app while it's closed. Apple only takes notifications for an
// app from its developer, so this is the one small piece Umbrel runs for
// everyone: Murmur's server sends it each note as to any push service, already
// encrypted for one device, and it hands that on to Apple (forwarder.ts,
// apns.ts). It sees a device's Apple token and ciphertext, keeps nothing, and
// can read nothing: only a Live Activity's one word (working, asking, done),
// which iOS reads itself. See push/README.md.
//
// Settings, from the environment only:
//   PORT                     where it listens (8080)
//   PUBLIC_ORIGIN            the https address Murmur reaches it at (default: each request's Host)
//   APNS_KEY | APNS_KEY_FILE Apple's .p8 key, as its text or the file it's in
//   APNS_KEY_ID              that key's id
//   APNS_TEAM_ID             the developer team's id
//   APNS_TOPIC               the app's bundle id (com.umbrel.murmur)
//   APNS_HOST                api.push.apple.com, or api.sandbox.push.apple.com for development builds
//   MURMUR_PUSH_SIMULATOR    a simulator's UDID: notes go to it through `xcrun simctl push` instead of to Apple

import http from 'node:http'
import { readFileSync } from 'node:fs'
import { createApns, createSimulator } from './apns.ts'
import { createForwarder } from './forwarder.ts'

const env = (name: string) => process.env[name]?.trim() || undefined

function fail(message: string): never {
  console.error(`Murmur push: ${message}`)
  process.exit(1)
}

const port = Number(env('PORT') ?? 8080)
const topic = env('APNS_TOPIC') ?? 'com.umbrel.murmur'
const simulator = env('MURMUR_PUSH_SIMULATOR')
const keyFile = env('APNS_KEY_FILE')
const key = env('APNS_KEY') ?? (keyFile && readFileSync(keyFile, 'utf8'))
const publicOrigin = env('PUBLIC_ORIGIN')
if (publicOrigin && !URL.canParse(publicOrigin)) fail(`PUBLIC_ORIGIN isn’t an address (${publicOrigin}).`)

// One or the other: a simulator stands in for Apple, never beside it.
if (simulator && key) fail('Set APNS_KEY or MURMUR_PUSH_SIMULATOR, not both.')
let apple: string | undefined
let to: ReturnType<typeof createApns>
if (simulator) to = createSimulator({ udid: simulator, topic })
else {
  const [keyId, teamId] = [env('APNS_KEY_ID'), env('APNS_TEAM_ID')]
  if (!key || !keyId || !teamId) fail('Set APNS_KEY (or APNS_KEY_FILE), APNS_KEY_ID and APNS_TEAM_ID, or MURMUR_PUSH_SIMULATOR to use a simulator.')
  // A whole address is a stand-in's, for trying it out.
  const host = env('APNS_HOST') ?? 'api.push.apple.com'
  apple = host.includes('://') ? host : `https://${host}`
  to = createApns({ origin: apple, key, keyId, teamId, topic })
}

const forwarder = createForwarder({ deliver: to.send, update: to.update, origin: publicOrigin && new URL(publicOrigin).origin })
const server = http.createServer((req, res) => {
  forwarder.handle(req, res).catch(() => {
    if (!res.headersSent) res.writeHead(500).end()
  })
})
server.listen(port, () =>
  console.log(`Murmur push listening on :${port} → ${simulator ? `the simulator ${simulator}` : `Apple at ${new URL(apple!).host}`}, for ${topic}`),
)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    forwarder.stop()
    to.close()
    server.close(() => process.exit(0))
  })
}
