// Runs a script on a device with a Murmur of its own, and leaves what comes of it in test-results/devices, under the
// device's name. On GitHub's machines it's one device's part of a run (.github/workflows/devices.yml). Here it's for
// Chrome: a script tried out before it's sent off, or a change next to what was there before it.
//
//   node dev/devices/run.ts browser-phone --script check.ts
//   node dev/devices/run.ts browser browser-phone --script check.ts --before      without the change too, side by side

import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { as, platformOf, say, type Device } from './device.ts'
import { build, startHome, type Home } from './home.ts'
import { load } from './script.ts'
import { atEnd, end, ended, keep, run, runLogged } from './sh.ts'

const { values: asked, positionals: devices } = parseArgs({
  allowPositionals: true,
  options: { script: { type: 'string' }, before: { type: 'boolean' } },
})
const results = resolve('test-results/devices')
const built = join(process.env.RUNNER_TEMP ?? resolve('test-results'), 'built')

/** What to do with a device: the script that was sent along, one that's here, or the tour. */
function script() {
  const event = process.env.GITHUB_EVENT_PATH
  const sent = event && (JSON.parse(readFileSync(event, 'utf8')) as { inputs?: { script?: string } }).inputs?.script
  return load(sent ? gunzipSync(Buffer.from(sent, 'base64')) : readFileSync(asked.script ?? 'dev/devices/tour.ts'))
}

/** Murmur's code with its pages built, wherever that is. */
type Murmur = (logs: string) => Promise<string>

/** Only the first time, for all the devices. */
function once(murmur: Murmur): Murmur {
  let done: Promise<string> | undefined
  return (logs) => (done ??= murmur(logs))
}

/** Murmur as it was at `commit`, in a folder of its own. */
async function checkOut(commit: string, logs: string) {
  const checkout = mkdtempSync(join(tmpdir(), 'murmur-before-'))
  atEnd(() => rmSync(checkout, { recursive: true, force: true }))
  await run('bash', ['-c', 'git archive "$0" | tar -xf - -C "$1"', commit, checkout])
  const [here, there] = ['.', checkout].map((folder) => readFileSync(join(folder, 'package-lock.json'), 'utf8'))
  if (here === there) symlinkSync(resolve('node_modules'), join(checkout, 'node_modules'))
  else await runLogged(join(logs, 'packages.log'), 'npm', ['ci'], { cwd: checkout, env: { ...process.env, ELECTRON_SKIP_BINARY_DOWNLOAD: '1' } })
  return checkout
}

/** Builds a phone's app, unless the workflow kept one of exactly these files. It keeps what's in `built`, so that's never half done. */
async function buildApp(build: (to: string, logs: string) => Promise<void>, logs: string) {
  if (process.env.GITHUB_ACTIONS && existsSync(built)) return
  say('build the app')
  const now = `${built}-now`
  for (const old of [built, now]) rmSync(old, { recursive: true, force: true })
  await build(now, logs)
  renameSync(now, built)
  keep('app')
}

/** The device with Murmur just installed and open, and a Murmur for it. */
async function start(name: string, out: string, logs: string, murmur: Murmur): Promise<{ device: Device; home: Home | Promise<Home> }> {
  const platform = platformOf(name)
  if (platform === 'umbrelos') {
    const { OnUmbrelOS, startUmbrelOS } = await import('./umbrelos.ts')
    const { home, about } = await startUmbrelOS(logs, name.split('-')[1])
    const device = new OnUmbrelOS(out)
    await device.start()
    device.about = `${about}, ${device.about}`
    return { device, home }
  }
  say('build Murmur, and start its Hermes')
  const checkout = murmur(logs)
  const home = startHome(logs, checkout)
  home.then(() => say('Murmur is up')).catch(() => {})
  if (platform === 'browser') {
    const { Browser } = await import('./browser.ts')
    const device = new Browser(name, out, (await home).url)
    await device.start()
    return { device, home }
  }
  // The Mac app takes its pages from there.
  await checkout
  if (platform === 'mac') {
    const { buildDesktop, Mac } = await import('./desktop.ts')
    say('package the app')
    await buildDesktop(built, logs)
    const device = new Mac(out, logs, built)
    await device.start()
    return { device, home }
  }
  // A phone's app is built before the phone starts, not beside it: each would make the other take many times longer.
  if (platform === 'android') {
    const { Android, buildAndroid, getEmulator } = await import('./android.ts')
    await Promise.all([getEmulator(name, logs), buildApp(buildAndroid, logs)])
    const device = new Android(name, out, logs, built)
    await device.start()
    return { device, home }
  }
  const { Apple, buildApple, useNewestXcode, Watch } = await import('./apple.ts')
  useNewestXcode()
  await buildApp(buildApple, logs)
  const device = /watch/i.test(name) ? new Watch(name, out, built) : new Apple(name, out, built, doing.scenery)
  await device.start()
  return { device, home }
}

/** The apps' own tests, which need what builds an app but no device. */
async function test(name: string, logs: string) {
  say('run the tests')
  if (name === 'android-tests') return (await import('./android.ts')).testAndroid(logs)
  const { testApple, useNewestXcode } = await import('./apple.ts')
  useNewestXcode()
  await testApple(logs)
}

/** Goes through the script on one device, keeps what comes of it in `out`, and answers whether it got to the end. */
async function go(name: string, out: string, murmur: Murmur) {
  const logs = join(out, 'logs')
  rmSync(out, { recursive: true, force: true })
  mkdirSync(logs, { recursive: true })
  let error: Error | undefined
  let device: Device | undefined
  try {
    if (platformOf(name) === 'tests') await test(name, logs)
    else {
      const ready = await start(name, out, logs, murmur)
      device = ready.device
      atEnd(() => ready.device.stop())
      await doing({ device, home: await ready.home })
    }
  } catch (caught) {
    if (ended()) return false
    error = caught as Error
    say(`it went wrong: ${error.stack}`)
    await device?.failed()
  }
  writeFileSync(join(out, 'results.json'), JSON.stringify({ device: name, about: device?.about, ok: !error, error: error?.message }, null, 2))
  say(`${error ? 'failed' : 'done'}: ${relative('.', out)}`)
  return !error
}

if (!devices.length || ((devices.length > 1 || asked.before) && devices.some((name) => platformOf(name) !== 'browser'))) {
  console.error('Which devices? browser and browser-phone can go at once, and before too. Any other goes by itself, or with ask.ts (docs/DEVICES.md)')
  process.exit(2)
}
const doing = await script()
// Where this left master is what there was before it.
const base = asked.before && (await run('git', ['merge-base', 'HEAD', 'origin/master']))
if (base) say(`before is ${await run('git', ['log', '-1', '--format=%h, “%s”', base])}`)

/** Goes through it on all of them at once. */
function all(murmur: Murmur, when = '') {
  const alone = devices.length === 1 && !base
  return Promise.all(devices.map((name) => as(alone ? '' : `${name}${when}: `, () => go(name, join(results, name + when), murmur))))
}

const before = base && all(once(async (logs) => build(await checkOut(base, logs), logs)), ' before')
const went = await all(once((logs) => build('.', logs)))
// What was there before may well stop halfway, when this is about something new. But with nothing after it, it isn't worth the wait.
const both = before && went.some(Boolean) && (await before)
await end()
if (both) {
  const { compare } = await import('./compare.ts')
  say('before and after, side by side:')
  for (const name of devices) for (const file of await compare(join(results, `${name} before`), join(results, name))) console.log(`      ${relative('.', file)}`)
}
process.exit(went.every(Boolean) ? 0 : 1)
