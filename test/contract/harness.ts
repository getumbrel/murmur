// The real thing the suite runs against: a Hermes container set up the way
// Murmur ships its built-in one, and Murmur's own server signed in to it.

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { appendFileSync, chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { MIN_HERMES_VERSION } from '../../server/hermes.ts'
import { chatModelOf } from '../../shared/chat-wire.ts'
import { MODELS } from './fake-model.ts'

const run = promisify(execFile)
const root = fileURLToPath(new URL('../..', import.meta.url))

export const HERMES_USERNAME = 'murmur'
export const HERMES_PASSWORD = 'contract-test-password'

/**
 * Umbrel's Hermes image (getumbrel/hermes-agent-umbrel, or a local build of it),
 * rather than Hermes's own: it adds local voices and the ChatGPT voice (the
 * murmur-voice plugin), and Piper and Whisper for them to stand on.
 */
export const isUmbrelImage = (image: string) => /hermes-agent-umbrel/.test(image)

/**
 * The Hermes Murmur ships (the umbrelOS package's), unless HERMES_IMAGE names another: an image, `minimum` for
 * the oldest Murmur supports, or `stock` for Hermes's own build of the version Murmur ships.
 */
function hermesImage({ pinned = false } = {}) {
  const requested = !pinned && process.env.HERMES_IMAGE
  if (requested === 'minimum') return `nousresearch/hermes-agent:v${MIN_HERMES_VERSION}`
  if (requested && requested !== 'stock') return requested
  const compose = readFileSync(`${root}/umbrel/murmur/docker-compose.yml`, 'utf8')
  const image = compose.match(/^ {2}hermes:\n(?: {4}.*\n)*? {4}image: *(\S+)/m)?.[1]
  if (!image) throw new Error('No hermes image in umbrel/murmur/docker-compose.yml')
  if (requested !== 'stock') return image
  // Umbrel's builds are numbered after it: v1.1.1-2.
  const version = image.match(/:(v\d+\.\d+\.\d+)/)?.[1]
  if (!version) throw new Error(`No version of Hermes in ${image}`)
  return `nousresearch/hermes-agent:${version}`
}

/** Ports already given out. One stays free until it's used, so two Hermes starting at once could get the same. */
const given = new Set<number>()

export async function freePort(): Promise<number> {
  const port = await new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })
  if (given.has(port)) return freePort()
  given.add(port)
  return port
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function until<T>(what: string, timeoutMs: number, check: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let last: unknown
  while (Date.now() < deadline) {
    try {
      const value = await check()
      if (value !== undefined) return value
    } catch (error) {
      last = error
    }
    await sleep(500)
  }
  throw new Error(`Timed out waiting for ${what}${last ? ` (${String(last)})` : ''}`)
}

/**
 * The murmur-mail plugin to put into the Hermes under test, for an image that
 * doesn't bundle it (Hermes's own releases, in the nightly run) or to try a
 * working copy without building an image. MURMUR_MAIL_PLUGIN is the plugin's
 * folder (umbrel-context/plugins/murmur-mail in getumbrel/hermes-agent-umbrel),
 * or `pinned` for the one in the Umbrel image Murmur pins. `add` puts nothing in:
 * the email tests have Murmur add it from GitHub, as it does for a Hermes of
 * someone's own (addMailPlugin). Unset: the image's own.
 */
export const MAIL_PLUGIN = process.env.MURMUR_MAIL_PLUGIN?.trim() || ''

async function mailPlugin(name: string): Promise<{ dir: string; done: () => void } | null> {
  if (!MAIL_PLUGIN || MAIL_PLUGIN === 'add') return null
  if (MAIL_PLUGIN !== 'pinned') return { dir: resolve(MAIL_PLUGIN), done: () => {} }
  const pinned = hermesImage({ pinned: true })
  const dir = mkdtempSync(join(tmpdir(), 'murmur-mail-plugin-'))
  // The folder becomes the plugin's in Hermes, which must read it: it skips a plugin it can't, and then
  // installs nothing on demand either (such as ElevenLabs's SDK).
  chmodSync(dir, 0o755)
  const holder = `${name}-plugin`
  try {
    await run('docker', ['rm', '-fv', holder]).catch(() => {})
    await run('docker', ['create', '--name', holder, pinned], { maxBuffer: 1 << 20 })
    await run('docker', ['cp', `${holder}:/opt/hermes/plugins/murmur-mail/.`, dir])
  } catch (error) {
    rmSync(dir, { recursive: true, force: true })
    throw new Error(`No murmur-mail plugin in the pinned Hermes image (${pinned}) to test with: ${String(error)}`)
  } finally {
    await run('docker', ['rm', '-fv', holder]).catch(() => {})
  }
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) }
}

/**
 * Where the Hermes under test runs its chats: in its messaging gateway, which is its own choice, or with
 * HERMES_SESSIONS=legacy in its dashboard, as Hermes Cloud's do. Murmur works with either (shared/chat-wire.ts).
 */
const SESSIONS = process.env.HERMES_SESSIONS?.trim() || ''

type Settings = Record<string, object>

/**
 * The settings a new Hermes starts with, which it reads once, as it starts: its main agent's, and
 * `everyAgent`'s, which go before each agent's own.
 */
async function configure(name: string, { mainAgent, everyAgent }: { mainAgent: Settings; everyAgent: Settings }) {
  const dir = mkdtempSync(join(tmpdir(), 'murmur-hermes-config-'))
  const config = join(dir, 'config.yaml')
  try {
    await run('docker', ['cp', `${name}:/opt/hermes/cli-config.yaml.example`, config])
    // YAML takes JSON.
    for (const [key, value] of Object.entries(mainAgent)) appendFileSync(config, `\n${key}: ${JSON.stringify(value)}\n`)
    await run('docker', ['cp', config, `${name}:/opt/data/config.yaml`])
    // Where Hermes has an administrator settle something for all of them.
    writeFileSync(config, JSON.stringify(everyAgent))
    await run('docker', ['cp', config, `${name}:/etc/hermes/config.yaml`])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export type HermesContainer = { name: string; image: string; url: string; webapp: string; version: string; logs: () => Promise<string>; stop: () => Promise<void> }

/**
 * A fresh Hermes with no saved data: the dashboard behind a username and
 * password, and the messaging gateway running (routines need it), like the
 * built-in Hermes in umbrel/murmur/docker-compose.yml. The gateway serves
 * Hermes's Webapp too, behind the same sign-in, as people's own may.
 */
export async function startHermes(image = hermesImage(), name = `murmur-contract-${process.pid}`): Promise<HermesContainer> {
  const [port, webappPort] = [await freePort(), await freePort()]
  await run('docker', ['rm', '-fv', name]).catch(() => {})
  const plugin = await mailPlugin(name)
  await run('docker', [
    'create', '--name', name,
    '-p', `127.0.0.1:${port}:9119`,
    '-p', `127.0.0.1:${webappPort}:9120`,
    // So Hermes can reach the fake model on this machine.
    '--add-host', 'host.docker.internal:host-gateway',
    '-e', 'HERMES_UID=1000', '-e', 'HERMES_GID=1000',
    '-e', 'HERMES_DASHBOARD=1',
    '-e', `HERMES_DASHBOARD_BASIC_AUTH_USERNAME=${HERMES_USERNAME}`,
    '-e', `HERMES_DASHBOARD_BASIC_AUTH_PASSWORD=${HERMES_PASSWORD}`,
    '-e', 'HERMES_DASHBOARD_BASIC_AUTH_SECRET=contract-test-session-secret',
    '-e', 'HERMES_GATEWAY_BOOTSTRAP_STATE=running',
    '-e', 'HERMES_UMBREL_CONTEXT=0',
    // Hermes fetches its default plugins from GitHub as it starts and as each agent is
    // made (up to two minutes an agent): offline, the suite tests Murmur rather than the network.
    '-e', 'HERMES_DISABLE_LAZY_INSTALLS=1',
    image, 'gateway', 'run',
  ], { maxBuffer: 1 << 20 })
  if (plugin) {
    // Where Umbrel's image puts it: among Hermes's bundled plugins.
    await run('docker', ['cp', `${plugin.dir}/.`, `${name}:/opt/hermes/plugins/murmur-mail`])
    plugin.done()
  }
  await configure(name, {
    mainAgent: {
      // Browsers open it somewhere else, through a proxy, say: Murmur signs in at the address it's given all the same.
      webapp: { enabled: true, host: '0.0.0.0', port: 9120, public_url: 'https://hermes.example.com' },
      ...(SESSIONS && { dashboard: { sessions: SESSIONS } }),
    },
    // Every ten messages or so, Hermes looks back on a chat for what to remember, until the next message stops it. When
    // it was just ending, that stop stays behind and ends a later step, in any test's chat (`thread-interrupts` in
    // docs/hermes/workarounds.md). No test needs it to look back.
    everyAgent: { auxiliary: { background_review: { enabled: false } } },
  })
  await run('docker', ['start', name])

  const url = `http://127.0.0.1:${port}`
  const webapp = `http://127.0.0.1:${webappPort}`
  // Hermes logs to both streams.
  const logs = () =>
    run('docker', ['logs', '--tail', '500', name], { maxBuffer: 16 << 20 }).then(
      ({ stdout, stderr }) => stdout + stderr,
      (error: Error) => `Couldn’t read the logs: ${error.message}`,
    )
  // With the data Hermes kept, which its image gives a volume of its own.
  const stop = async () => void (await run('docker', ['rm', '-fv', name]).catch(() => {}))
  try {
    const version = await until('Hermes to start', 180_000, async () => {
      const status = (await (await fetch(`${url}/api/status`)).json()) as { version?: string; gateway_running?: boolean }
      return status.gateway_running && (await fetch(`${webapp}/api/status`)).ok ? status.version : undefined
    })
    return { name, image, url, webapp, version: version ?? 'unknown', logs, stop }
  } catch (error) {
    console.error(await logs())
    await stop()
    throw error
  }
}

export type MurmurServer = { url: string; output: () => string; stop: () => Promise<void> }

/** Murmur's server, pinned to that Hermes and signed in with its password, from a fresh data folder. `from` is the checkout it's in. */
export async function startMurmur(hermesUrl: string, dataDir: string, env: NodeJS.ProcessEnv = {}, from = root): Promise<MurmurServer> {
  const port = await freePort()
  let output = ''
  const child: ChildProcess = spawn(process.execPath, ['server/index.ts'], {
    cwd: from,
    env: {
      PATH: process.env.PATH,
      PORT: String(port),
      DATA_DIR: dataDir,
      HERMES_URL: hermesUrl,
      HERMES_USERNAME,
      HERMES_PASSWORD,
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout!.on('data', (chunk) => (output += chunk))
  child.stderr!.on('data', (chunk) => (output += chunk))
  const url = `http://127.0.0.1:${port}`
  const stop = () =>
    new Promise<void>((resolve) => {
      if (child.exitCode !== null) return resolve()
      child.once('exit', () => resolve())
      child.kill()
    })
  try {
    await until('Murmur to start', 20_000, async () => ((await fetch(`${url}/healthz`)).ok ? true : undefined))
  } catch (error) {
    console.error(output)
    await stop()
    throw error
  }
  return { url, output: () => output, stop }
}

/** Connects the scripted model as the main agent's, as onboarding's connectLocal does (src/state/models.ts). */
export async function connectModel(murmur: string, baseUrl: string) {
  const res = await fetch(`${murmur}/hermes/api/providers/custom-endpoints`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: '', name: 'Fake model', base_url: baseUrl, model: MODELS[0], models: MODELS, make_default: true }),
  })
  if (!res.ok) throw new Error(`Couldn’t connect the fake model: ${res.status} ${await res.text()}`)
}

/** What a connection says first (shared/chat-wire.ts): where the chats are, or nothing if it's closed before it says (undefined). */
async function firstWord(murmur: string): Promise<'legacy' | 'gateway' | undefined> {
  const ws = new WebSocket(`${murmur.replace(/^http/, 'ws')}/hermes/api/ws`)
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve('legacy'), 65_000)
      ws.addEventListener('error', () => reject(new Error('Couldn’t reach Hermes’s socket')))
      ws.addEventListener('close', () => {
        clearTimeout(timer)
        resolve(undefined)
      })
      ws.addEventListener('message', (m) => {
        const frame = JSON.parse(String(m.data)) as { method?: string; params?: { type?: string; payload?: unknown } }
        if (frame.method !== 'event' || frame.params?.type !== 'gateway.ready') return
        clearTimeout(timer)
        resolve(chatModelOf(frame.params.payload))
      })
    })
  } finally {
    ws.close()
  }
}

/**
 * Where the Hermes under test keeps its chats. The dashboard hands each
 * connection to its gateway once it can reach it, holding it till then, and
 * closes it if it can't (one that can't run a gateway at all, or is set to,
 * keeps the chats itself). So ask until a connection is handed over, or the
 * dashboard says where they are.
 */
export async function kindOf(murmur: string): Promise<'legacy' | 'gateway'> {
  const end = Date.now() + 180_000
  for (;;) {
    const kind = await firstWord(murmur).catch(() => undefined)
    if (kind === 'gateway' || (kind === 'legacy' && !(await handsOver(murmur)))) return kind
    if (Date.now() > end) return kind ?? 'legacy'
    await sleep(2000)
  }
}

/** The dashboard is to hand its chats to its gateway, and hasn't fallen back to keeping them itself. */
async function handsOver(murmur: string): Promise<boolean> {
  const status = (await (await fetch(`${murmur}/hermes/api/status`)).json().catch(() => ({}))) as {
    session_relay?: { mode?: string; state?: string } | null
  }
  return status.session_relay?.mode === 'gateway' && status.session_relay.state !== 'local'
}
