// electron-builder's afterPack hook: puts the library Settings › Devices runs on
// (@number0/iroh, docs/ANYWHERE.md) beside the app's bundle, with the binary
// for the machine the app is built FOR, which needn't be the one building it
// (a Mac builds Windows and Linux apps too):
//
//   <resources>/app.asar.unpacked/iroh/index.js        the library's loader, the same everywhere
//   <resources>/app.asar.unpacked/iroh/iroh.<…>.node   the binary, which it looks for beside itself
//
// Outside app.asar, since a binary can't be loaded from inside one. It runs
// before signing, so a signed build signs the binary with the app (macOS signs
// every binary in the bundle; Windows signs the .node files there, by
// `win.signExts` in package.json).
//
// The loader and each binary are the versions package-lock.json pins. One
// installed in node_modules is used as it is; any other is fetched from where
// the lockfile says and checked against its hash there, then kept in
// node_modules/.cache/murmur-desktop. A build for a machine the library has
// no binary for (an Intel Mac) carries nothing, and the app has no Devices.
// A build that should carry it and can't get it stops.

const { execFileSync } = require('node:child_process')
const { createHash, randomBytes } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const root = path.resolve(__dirname, '../..')
const cache = path.join(root, 'node_modules/.cache/murmur-desktop')

/** electron-builder's Arch, by number. */
const ARCH = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64', 4: 'universal' }

/** The library's binary package for each machine an app can be built for. Where there's none, the app has no Devices. */
const BINARIES = {
  'darwin-arm64': 'iroh-darwin-arm64',
  // A Mac app for both kinds of Mac: Apple silicon's only, which an Intel Mac doesn't load (the library's Intel binary is best-effort).
  'darwin-universal': 'iroh-darwin-arm64',
  'win32-x64': 'iroh-win32-x64-msvc',
  'win32-arm64': 'iroh-win32-arm64-msvc',
  'linux-x64': 'iroh-linux-x64-gnu',
  'linux-arm64': 'iroh-linux-arm64-gnu',
  'linux-armv7l': 'iroh-linux-arm-gnueabihf',
}

const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'))

/** A package as the lockfile pins it. */
function pinned(name) {
  const entry = lock.packages[`node_modules/@number0/${name}`]
  if (!entry?.version || !entry.resolved || !entry.integrity?.startsWith('sha512-')) {
    throw new Error(`package-lock.json doesn't pin @number0/${name}`)
  }
  return entry
}

/** The pinned package's tarball, fetched once and checked against the lockfile's hash. */
async function tarball(name) {
  const { version, resolved, integrity } = pinned(name)
  const file = path.join(cache, `${name}-${version}.tgz`)
  const matches = (bytes) => `sha512-${createHash('sha512').update(bytes).digest('base64')}` === integrity
  if (fs.existsSync(file) && matches(fs.readFileSync(file))) return file
  const res = await fetch(resolved, { signal: AbortSignal.timeout(30_000) })
  if (!res.ok) throw new Error(`Couldn’t fetch ${resolved}: ${res.status}`)
  const bytes = Buffer.from(await res.arrayBuffer())
  if (!matches(bytes)) throw new Error(`${resolved} isn’t what package-lock.json says it is`)
  fs.mkdirSync(cache, { recursive: true })
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    fs.writeFileSync(tmp, bytes)
    fs.renameSync(tmp, file)
  } catch (error) {
    try {
      fs.unlinkSync(tmp)
    } catch {}
    throw error
  }
  return file
}

/** Windows ships bsdtar in System32; prefer it over any GNU tar in PATH that misparses drive letters. */
function tarCommand() {
  if (process.platform === 'win32') {
    const systemTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
    if (fs.existsSync(systemTar)) return systemTar
  }
  return 'tar'
}

/** One file of a pinned package: from node_modules when that's the pinned version, else from its tarball. */
async function packageFile(name, file, to) {
  const installed = path.join(root, 'node_modules/@number0', name)
  try {
    const { version } = JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8'))
    if (version === pinned(name).version && fs.existsSync(path.join(installed, file))) {
      return fs.copyFileSync(path.join(installed, file), to)
    }
  } catch {
    // Not installed here (another platform's binary): from the tarball.
  }
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'murmur-iroh-'))
  try {
    const tgz = await tarball(name)
    const member = `package/${file.replace(/\\/g, '/')}`
    // Stream via stdin with cwd=out so no Windows drive-letter path is ever passed to tar as -f or -C.
    execFileSync(tarCommand(), ['-xzf', '-', '-C', '.', member], { cwd: out, input: fs.readFileSync(tgz) })
    fs.copyFileSync(path.join(out, 'package', file), to)
  } finally {
    fs.rmSync(out, { recursive: true, force: true })
  }
}

module.exports = async (context) => {
  const platform = context.electronPlatformName
  const arch = ARCH[context.arch]
  // A universal Mac app is two apps made one: each half is left alone, and the one they become gets the library.
  if (platform === 'darwin' && /-(x64|arm64)-temp$/.test(context.appOutDir)) return
  const binary = BINARIES[`${platform}-${arch}`]
  const where = path.join(context.packager.getResourcesDir(context.appOutDir), 'app.asar.unpacked', 'iroh')
  fs.rmSync(where, { recursive: true, force: true })
  if (!binary) {
    console.log(`  • no Devices in this build: the library has no binary for ${platform}-${arch}`)
    return
  }
  fs.mkdirSync(where, { recursive: true })
  await packageFile('iroh', 'index.js', path.join(where, 'index.js'))
  // So the loader is read as CommonJS, whatever is around it.
  fs.writeFileSync(path.join(where, 'package.json'), JSON.stringify({ name: '@number0/iroh', version: pinned('iroh').version, type: 'commonjs', main: 'index.js' }, null, 2) + '\n')
  const node = `iroh.${binary.slice('iroh-'.length)}.node`
  await packageFile(binary, node, path.join(where, node))
  console.log(`  • Devices: ${binary} ${pinned(binary).version} → ${path.relative(context.appOutDir, path.join(where, node))}`)
}
