// npm run security
//
// Is anything Murmur ships missing a published fix? It checks:
//
// - Node in the image, on every platform release.yml publishes: no newer
//   security release on its line, and the line not past its end of life (a
//   warning from 90 days before). Docker can publish a tag's architectures
//   hours apart, so one digest can hold different Nodes: each is checked.
// - Node in the built-in Hermes, the Hermes image the umbrelOS package and
//   docker-compose.yml run, the same way.
// - The npm packages that ship: the web app's dependencies, and Electron and
//   electron-updater, which the desktop apps run and bundle (Murmur's server
//   runs on Electron's own Node there). A high or critical advisory with a fix
//   fails; the same in the build tools only warns, since they don't ship.
// - Electron's major still getting fixes (the newest three do).
//
// It changes nothing; it only says what to update. CI runs it on every push to
// master and before a release publishes (.github/workflows/security.yml).
// What it can't download it can't vouch for, so that fails it too, after a
// few tries (download, below). With GITHUB_TOKEN or GH_TOKEN set, as CI sets
// it, files on GitHub come through GitHub's API (github, below).

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const root = new URL('..', import.meta.url)
const read = (path: string) => readFileSync(new URL(path, root), 'utf8')

const ci = Boolean(process.env.GITHUB_ACTIONS)
let failed = false
function fail(message: string) {
  failed = true
  console.log(ci ? `::error::${message}` : `✗ ${message}`)
}
function warn(message: string) {
  console.log(ci ? `::warning::${message}` : `! ${message}`)
}
function ok(message: string) {
  console.log(`✓ ${message}`)
}

// Servers turn a request away for a moment now and then (GitHub's raw file
// host answers CI's shared runners 429 or 503), so a 429, a 5xx or a dropped
// connection is tried again: four tries in all, after the wait the server asks
// for or 2, 4 and 8 seconds, a minute at most. Any other answer, or the same
// one on the last try, is an error naming the address and what it said.
async function download(url: string, headers: Record<string, string> = {}) {
  let waited = 0
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, { headers }).catch((error: Error) => error)
    if (response instanceof Response && response.ok) return response
    let problem: string
    let asked: number | undefined
    if (response instanceof Response) {
      await response.body?.cancel()
      problem = `${response.status} ${response.statusText}`
      if (response.status !== 429 && response.status < 500) throw new Error(`${url}: ${problem}`)
      asked = retryAfter(response)
    } else {
      const cause = response.cause as { code?: string; message?: string } | undefined
      problem = cause?.code ?? cause?.message ?? response.message
    }
    if (attempt === 4 || waited >= 60_000) throw new Error(`${url}: ${problem} (after ${attempt} tries)`)
    const wait = Math.min(asked ?? 2000 * 2 ** (attempt - 1), 60_000 - waited)
    console.log(`· ${url}: ${problem}; trying again in ${Math.ceil(wait / 1000)}s`)
    await new Promise((resolve) => setTimeout(resolve, wait))
    waited += wait
  }
}

// Retry-After, in seconds or as a date, as milliseconds from now.
function retryAfter(response: Response) {
  const value = response.headers.get('retry-after')
  if (!value) return undefined
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isNaN(ms) ? undefined : Math.max(ms, 0)
}

async function json<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
  return (await (await download(url, headers)).json()) as T
}

// A file in a public repository on GitHub. raw.githubusercontent.com limits
// requests by address, which CI's shared runners share, so with a token (CI
// passes the job's own) it comes through GitHub's API, which counts them by
// token instead.
function github(repo: string, ref: string, path: string) {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN
  if (!token) return download(`https://raw.githubusercontent.com/${repo}/${ref}/${path}`)
  return download(`https://api.github.com/repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`, {
    Accept: 'application/vnd.github.raw',
    Authorization: `Bearer ${token}`,
  })
}

const parse = (version: string) => version.replace(/^v/, '').split('.').map(Number)
function newer(a: string, b: string) {
  const [x, y] = [parse(a), parse(b)]
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]
  return false
}
const days = (date: string) => Math.ceil((Date.parse(date) - Date.now()) / 86_400_000)

// ── Node in the image ───────────────────────────────────────────────────────

type Index = { manifests: { digest: string; platform: { os: string; architecture: string } }[] }

// The Node in each platform of node@sha256:…, from the image's own NODE_VERSION.
async function nodeVersions(digest: string, platforms: string[]) {
  const { token } = await json<{ token: string }>(
    'https://auth.docker.io/token?service=registry.docker.io&scope=repository:library/node:pull',
  )
  const registry = 'https://registry-1.docker.io/v2/library/node'
  const auth = { Authorization: `Bearer ${token}` }
  const index = await json<Index>(`${registry}/manifests/${digest}`, {
    ...auth,
    Accept: 'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json',
  })
  const versions = new Map<string, string>()
  for (const platform of platforms) {
    const [os, architecture] = platform.split('/')
    const entry = index.manifests.find((m) => m.platform.os === os && m.platform.architecture === architecture)
    if (!entry) throw new Error(`node@${digest} has no ${platform} image`)
    const manifest = await json<{ config: { digest: string } }>(`${registry}/manifests/${entry.digest}`, {
      ...auth,
      Accept: 'application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json',
    })
    const config = await json<{ config: { Env: string[] } }>(`${registry}/blobs/${manifest.config.digest}`, auth)
    const version = config.config.Env.find((e) => e.startsWith('NODE_VERSION='))?.slice('NODE_VERSION='.length)
    if (!version) throw new Error(`node@${digest} (${platform}) doesn't say its Node version`)
    versions.set(platform, version)
  }
  return versions
}

type Release = { version: string; date: string; security: boolean }

// Node's releases and release schedule, fetched once for every check of a Node.
// The index marks Node's scheduled security releases; a fix shipped in a
// regular release is only named in a vulnerability post's title, so a release
// a title names counts as one too.
let nodeData: Promise<[Release[], Record<string, { end: string }>]>
const releaseData = () =>
  (nodeData ??= (async () => {
    const [releases, schedule, feed] = await Promise.all([
      json<Release[]>('https://nodejs.org/dist/index.json'),
      github('nodejs/Release', 'main', 'schedule.json').then(
        (response) => response.json() as Promise<Record<string, { end: string }>>,
      ),
      download('https://nodejs.org/en/feed/vulnerability.xml').then((response) => response.text()),
    ])
    const named = new Set<string>()
    for (const [, title] of feed.matchAll(/<title>([\s\S]*?)<\/title>/g)) {
      for (const [, version] of title.matchAll(/Node\.js v?(\d+\.\d+\.\d+)/g)) named.add(`v${version}`)
    }
    return [releases.map((r) => ({ ...r, security: r.security || named.has(r.version) })), schedule]
  })())

// Says whether `version` has every security release on its line, and how long the line has.
async function judgeNode(label: string, version: string, update: string) {
  const [releases, schedule] = await releaseData()
  const line = `v${parse(version)[0]}`
  const fixes = releases.filter((r) => r.security && r.version.startsWith(`${line}.`) && newer(r.version, version))
  const end = schedule[line]?.end
  if (fixes.length) {
    const latest = fixes[0]
    fail(`${label} is missing security fixes: Node ${latest.version.slice(1)} (${latest.date}) has them. ${update}`)
  } else if (!end) {
    warn(`${label}: Node's release schedule doesn't list ${line}.`)
  } else if (days(end) <= 0) {
    fail(
      `${label}: Node ${line.slice(1)} reached its end of life on ${end} and gets no more fixes. Move to the current LTS.`,
    )
  } else if (days(end) <= 90) {
    warn(
      `${label}: Node ${line.slice(1)} reaches its end of life on ${end}, in ${days(end)} days. Move to the current LTS before then.`,
    )
  } else {
    ok(`${label} has every security release for Node ${line.slice(1)}, which gets fixes until ${end}.`)
  }
}

async function checkNode() {
  const dockerfiles = ['Dockerfile', 'push/Dockerfile']
  const pinned: { file: string; digests: string[] }[] = []
  for (const file of dockerfiles) {
    const digests = [...read(file).matchAll(/^FROM\s.*\bnode:\S*@(sha256:[0-9a-f]{64})/gm)].map((m) => m[1])
    if (!digests.length) throw new Error(`${file} has no node image pinned by digest`)
    pinned.push({ file, digests: [...new Set(digests)] })
  }
  // The build's os/arch list, not QEMU's bare one (platforms: arm64) above it.
  const platforms = read('.github/workflows/release.yml')
    .match(/^\s*platforms:\s*(linux\/\S+)/m)?.[1]
    .split(',')
  if (!platforms) throw new Error("release.yml doesn't say which platforms it publishes")

  const cached = new Map<string, Map<string, string>>()
  const versionsFor = async (digest: string) => {
    let found = cached.get(digest)
    if (!found) {
      found = await nodeVersions(digest, platforms)
      cached.set(digest, found)
    }
    return found
  }

  for (const { file, digests } of pinned) {
    const found = new Map<string, string[]>()
    for (const digest of digests) {
      for (const [platform, version] of await versionsFor(digest)) {
        found.set(version, [...(found.get(version) ?? []), platform])
      }
    }
    for (const [version, where] of found) {
      await judgeNode(
        `Node ${version} in ${file} (${where.join(', ')})`,
        version,
        `Pin the node lines in ${file} to it.`,
      )
    }
  }
}

// ── Node in the built-in Hermes ─────────────────────────────────────────────

// The Hermes image's Node, from the source it was built from: Hermes's own pin
// (pm/lock.json at the Hermes tag the Umbrel image builds FROM), unless the
// Umbrel image moves Node itself (patch-umbrel-node.py). Read from source
// because the image doesn't say, and pulling it takes gigabytes.
async function hermesNode(tag: string) {
  const umbrel = (path: string) => github('getumbrel/hermes-agent-umbrel', tag, path).then((r) => r.text())
  const dockerfile = await umbrel('Dockerfile')
  if (/^RUN .*patch-umbrel-node\.py/m.test(dockerfile)) {
    const version = (await umbrel('patch-umbrel-node.py')).match(/^\s*"version": "(\d+\.\d+\.\d+)"/m)?.[1]
    if (!version) throw new Error(`hermes-agent-umbrel ${tag}'s patch-umbrel-node.py doesn't say which Node it runs`)
    return version
  }
  const base = dockerfile.match(/^FROM\s+nousresearch\/hermes-agent:(\S+?)@/m)?.[1]
  if (!base) throw new Error(`hermes-agent-umbrel ${tag} doesn't build FROM a tagged nousresearch/hermes-agent`)
  const lock = (await (await github('NousResearch/hermes-agent', base, 'pm/lock.json')).json()) as {
    packages: { node?: { version: string } }
  }
  const version = lock.packages.node?.version
  if (!version) throw new Error(`Hermes ${base}'s pm/lock.json pins no Node`)
  return version
}

async function checkHermesNode() {
  const files = ['umbrel/murmur/docker-compose.yml', 'docker-compose.yml']
  const tags = new Map<string, string[]>()
  for (const file of files) {
    const tag = read(file).match(/image:\s*ghcr\.io\/getumbrel\/hermes-agent-umbrel:(\S+?)@sha256:/)?.[1]
    if (!tag) throw new Error(`${file} runs no hermes-agent-umbrel image pinned by tag and digest`)
    tags.set(tag, [...(tags.get(tag) ?? []), file])
  }
  for (const [tag, where] of tags) {
    const version = await hermesNode(tag)
    await judgeNode(
      `Node ${version} in the built-in Hermes (hermes-agent-umbrel ${tag}, ${where.join(', ')})`,
      version,
      'Move the built-in Hermes to an image with it (docs/DEVELOPMENT.md, "Updating the vendored Hermes client").',
    )
  }
}

// ── npm packages ────────────────────────────────────────────────────────────

// Not dependencies of the web app, but in the desktop apps: Electron runs
// them, and desktop/scripts/build.ts bundles electron-updater into them.
const DESKTOP = ['electron', 'electron-updater']

type Lock = {
  packages: Record<string, { version?: string; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }>
}

// The lockfile paths of everything that ships, found the way Node resolves
// each dependency: the nearest node_modules up from the one asking for it.
function shippedPaths() {
  const lock = JSON.parse(read('package-lock.json')) as Lock
  const pkg = JSON.parse(read('package.json')) as {
    dependencies?: Record<string, string>
    optionalDependencies?: Record<string, string>
  }
  const resolve = (from: string, name: string) => {
    for (let dir = from; ; dir = dir.slice(0, Math.max(0, dir.lastIndexOf('/node_modules/')))) {
      const path = `${dir ? `${dir}/` : ''}node_modules/${name}`
      if (lock.packages[path]) return path
      if (!dir) return undefined
    }
  }
  const shipped = new Set<string>()
  const visit = (path: string | undefined) => {
    if (!path || shipped.has(path)) return
    shipped.add(path)
    const entry = lock.packages[path]
    for (const name of [
      ...Object.keys(entry.dependencies ?? {}),
      ...Object.keys(entry.optionalDependencies ?? {}),
    ]) {
      visit(resolve(path, name))
    }
  }
  for (const name of [
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.optionalDependencies ?? {}),
    ...DESKTOP,
  ]) {
    visit(resolve('', name))
  }
  return { shipped, lock }
}

type Advisory = { title: string; url: string; severity: string }
type Audit = {
  vulnerabilities: Record<
    string,
    {
      severity: string
      nodes: string[]
      via: (Advisory | string)[]
      fixAvailable: boolean | { name: string; version: string }
    }
  >
}

function checkPackages() {
  // npm audit exits 1 when it finds anything; its report is still on stdout.
  const run = spawnSync('npm', ['audit', '--json'], {
    cwd: root,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  })
  const audit = JSON.parse(run.stdout) as Audit & { error?: { summary: string } }
  if (audit.error) throw new Error(`npm audit: ${audit.error.summary}`)
  const { shipped, lock } = shippedPaths()

  const tools: string[] = []
  let serious = 0
  let shipping = 0
  for (const [name, vulnerability] of Object.entries(audit.vulnerabilities ?? {})) {
    const advisories = vulnerability.via.filter(
      (via): via is Advisory => typeof via === 'object' && (via.severity === 'high' || via.severity === 'critical'),
    )
    if (!advisories.length) continue
    serious++
    const ships = vulnerability.nodes.filter((path) => shipped.has(path))
    if (!ships.length) {
      tools.push(name)
      continue
    }
    const versions = [...new Set(ships.map((path) => lock.packages[path].version))].join(', ')
    const what = advisories.map((a) => `${a.title} (${a.severity}, ${a.url})`).join('; ')
    const fix = vulnerability.fixAvailable
    shipping++
    if (fix === false) {
      warn(`${name} ${versions} ships with an advisory that has no fix yet: ${what}.`)
    } else {
      const to = typeof fix === 'object' && fix.name === name ? ` to ${fix.version}` : ''
      fail(`${name} ${versions} ships with a known issue that's fixed: ${what}. Update ${name}${to}.`)
    }
  }
  if (tools.length)
    warn(
      `Build tools (they don't ship) have high or critical advisories: ${tools.join(', ')}. npm audit fix may clear them.`,
    )
  if (!serious) ok('No npm package has a high or critical advisory.')
  else if (!shipping) ok('No npm package that ships has a high or critical advisory.')
}

// ── Electron's support window ───────────────────────────────────────────────

async function checkElectron() {
  const lock = JSON.parse(read('package-lock.json')) as Lock
  const version = lock.packages['node_modules/electron']?.version
  if (!version) throw new Error('package-lock.json has no electron')
  const registry = await json<{ 'dist-tags': { latest: string }; time: Record<string, string> }>(
    'https://registry.npmjs.org/electron',
  )
  const latest = registry['dist-tags'].latest
  const [major, newest] = [parse(version)[0], parse(latest)[0]]
  if (major < newest - 2) {
    fail(
      `Electron ${major} no longer gets fixes: only the newest three majors do, and ${newest} is out. Move to Electron ${newest}.`,
    )
  } else if (major === newest - 2) {
    warn(`Electron ${major} gets fixes only until Electron ${newest + 1} comes out. Plan the move to ${newest}.`)
  } else {
    ok(`Electron ${version} is on a major that gets fixes (the newest is ${latest}).`)
  }
  // Electron's patch releases carry Chromium's and Node's fixes, mostly without
  // advisories of their own, so a newer one on this major is worth a look.
  const patches = Object.keys(registry.time)
    .filter((v) => /^\d+\.\d+\.\d+$/.test(v) && parse(v)[0] === major && newer(v, version))
    .sort((a, b) => (newer(a, b) ? -1 : 1))
  if (patches.length) {
    const age = -days(registry.time[patches.at(-1)!])
    warn(
      `Electron ${patches[0]} is out (${patches.length} newer on ${major}, the first ${age} days ago); this is on ${version}. Its release notes say what it fixes.`,
    )
  }
}

for (const check of [checkNode, checkHermesNode, checkPackages, checkElectron]) {
  try {
    await check()
  } catch (error) {
    fail(`Couldn't check: ${(error as Error).message}`)
  }
}
process.exit(failed ? 1 : 0)
