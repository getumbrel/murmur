// Murmur's notification forwarder: how a note from someone's own Murmur reaches
// Murmur's iPhone and Android apps while they're closed. Apple and Google only
// take notifications for an app from its developer, so this is the one small
// piece Umbrel runs for everyone: Murmur's server sends it each note as to any
// push service, already encrypted for one device, and it hands that on to Apple
// or Google (forwarder.ts, apns.ts, fcm.ts). It sees a device's token and
// ciphertext, writes nothing down, and can read nothing: only a Live Activity's one
// word (working, asking, done), which iOS reads itself. See push/README.md.
//
// Settings, from the environment only:
//   PORT                     where it listens (8080)
//   HOST                     the one address it listens on (every address when unset); 127.0.0.1 behind a proxy on the same machine
//   PUBLIC_ORIGIN            the https address Murmur reaches it at (default: each request's Host)
//   APNS_KEY | APNS_KEY_FILE Apple's .p8 key, as its text or the file it's in
//   APNS_KEY_ID              that key's id
//   APNS_TEAM_ID             the developer team's id
//   APNS_TOPIC               the app's bundle id (com.umbrel.murmur)
//   APNS_HOST                Apple's address, if not api.push.apple.com
//   APNS_OTHER_HOST          Apple's other address, for builds the first doesn't know (a build from Xcode's tokens are
//                            the development service's): api.sandbox.push.apple.com unless given; "none" for neither
//   MURMUR_PUSH_SIMULATOR    a simulator's UDID: notes go to it through `xcrun simctl push` instead of to Apple
//   FCM_KEY | FCM_KEY_FILE   Google's service account key (JSON), as its text or the file it's in
//   FCM_HOST                 Google's address, if not fcm.googleapis.com
//
// Under systemd, a key can come as a credential instead (LoadCredential=apns:… and LoadCredential=fcm:…): the files
// `apns` and `fcm` in $CREDENTIALS_DIRECTORY, read when the variables above don't say otherwise. Either service may be
// left out; at least one must be there.

import http from 'node:http'
import { readFileSync } from 'node:fs'
import { createApns, createSimulator } from './apns.ts'
import { createFcm } from './fcm.ts'
import { createForwarder } from './forwarder.ts'

const env = (name: string) => process.env[name]?.trim() || undefined

function fail(message: string): never {
  console.error(`Murmur push: ${message}`)
  process.exit(1)
}

const rawPort = env('PORT')
const port = rawPort === undefined ? 8080 : Number(rawPort)
if ((rawPort !== undefined && !/^\d+$/.test(rawPort)) || !Number.isInteger(port) || port < 1 || port > 65535) {
  fail(`PORT must be a whole number from 1 to 65535 (${rawPort}).`)
}
const topic = env('APNS_TOPIC') ?? 'com.umbrel.murmur'
const simulator = env('MURMUR_PUSH_SIMULATOR')
/** A key: as text, else from the file named, else from systemd's credential of that name, else nothing. */
function secret(text: string, file: string, credential: string) {
  if (env(text)) return env(text)
  const named = env(file) ?? (env('CREDENTIALS_DIRECTORY') && `${env('CREDENTIALS_DIRECTORY')}/${credential}`)
  if (!named) return undefined
  try {
    return readFileSync(named, 'utf8').trim() || undefined
  } catch (error) {
    // (A file named outright must be there; a credential is there only if the unit loads it.)
    if (env(file)) fail(`couldn’t read ${file} (${(error as NodeJS.ErrnoException).code ?? 'unreadable'}).`)
    return undefined
  }
}
const key = secret('APNS_KEY', 'APNS_KEY_FILE', 'apns')
const fcmKey = secret('FCM_KEY', 'FCM_KEY_FILE', 'fcm')
const publicOrigin = env('PUBLIC_ORIGIN')
let origin: string | undefined
if (publicOrigin) {
  let parsed: URL
  try {
    parsed = new URL(publicOrigin)
  } catch {
    fail(`PUBLIC_ORIGIN isn’t an address (${publicOrigin}).`)
  }
  if (parsed.protocol !== 'https:') fail(`PUBLIC_ORIGIN must be an https address (${publicOrigin}).`)
  origin = parsed.origin
}

// One or the other: a simulator stands in for Apple, never beside it.
if (simulator && key) fail('Set APNS_KEY or MURMUR_PUSH_SIMULATOR, not both.')
let apple: string | undefined
let to: ReturnType<typeof createApns> | undefined
if (simulator) to = createSimulator({ udid: simulator, topic })
else if (key || !fcmKey) {
  const [keyId, teamId] = [env('APNS_KEY_ID'), env('APNS_TEAM_ID')]
  if (!key || !keyId || !teamId) fail('Set APNS_KEY (or APNS_KEY_FILE), APNS_KEY_ID and APNS_TEAM_ID, or MURMUR_PUSH_SIMULATOR to use a simulator, or FCM_KEY (or FCM_KEY_FILE) for Android alone.')
  // A whole address is a stand-in's, for trying it out.
  const host = env('APNS_HOST') ?? 'api.push.apple.com'
  apple = host.includes('://') ? host : `https://${host}`
  // (A stand-in has no other; Apple's own has its development service, unless told not to.)
  const otherHost = env('APNS_OTHER_HOST') ?? (env('APNS_HOST') ? 'none' : 'api.sandbox.push.apple.com')
  const other = otherHost === 'none' ? undefined : otherHost.includes('://') ? otherHost : `https://${otherHost}`
  try {
    to = createApns({ origin: apple, ...(other && { other }), key, keyId, teamId, topic })
  } catch (error) {
    fail((error as Error).message)
  }
}

let google: ReturnType<typeof createFcm> | undefined
if (fcmKey) {
  const host = env('FCM_HOST')
  try {
    google = createFcm({ key: fcmKey, ...(host && { origin: host.includes('://') ? host : `https://${host}` }) })
  } catch (error) {
    fail((error as Error).message)
  }
}

const forwarder = createForwarder({ deliver: to?.send, update: to?.update, fcm: google?.send, origin })
const server = http.createServer((req, res) => {
  forwarder.handle(req, res).catch(() => {
    if (!res.headersSent) res.writeHead(500).end()
  })
})
server.headersTimeout = 10_000
server.requestTimeout = 15_000
server.keepAliveTimeout = 65_000
const ways = [
  to && (simulator ? `the simulator ${simulator}, for ${topic}` : `Apple at ${new URL(apple!).host}, for ${topic}`),
  google && `Google, for the Firebase project ${google.project}`,
].filter(Boolean)
// Behind a proxy on the same machine, HOST=127.0.0.1 leaves nothing for anyone else to reach, whatever the firewall says.
const host = env('HOST')
server.once('error', (error) => fail(`couldn’t listen on ${host ?? 'every address'}, port ${port} (${(error as NodeJS.ErrnoException).code ?? error.message}).`))
server.listen(port, host, () => console.log(`Murmur push listening on ${host ? (host.includes(':') ? `[${host}]` : host) : ''}:${port} → ${ways.join(', and ')}`))

let stopping = false
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) return
    stopping = true
    forwarder.stop()
    to?.close()
    google?.close()
    server.close(() => process.exit(0))
    server.closeIdleConnections()
    setTimeout(() => process.exit(0), 5_000).unref()
  })
}
