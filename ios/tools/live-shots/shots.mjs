// Take the same pictures of a call and an agent at work on each phone. Run on the Mac with the simulators.
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { helperNeeded, input } from './input.mjs'
import { duoDisplay, phone, ready, sim, waitForCards } from './phone.mjs'
import { app, samples, states, update } from './samples.mjs'
import { answerPoint, asksForLive, inspect, read, settled } from './measure.mjs'
import { record } from './record.mjs'

const options = Object.fromEntries(
  ['app', 'out', 'size', 'appearance', 'posture', 'states', 'surfaces', 'name', 'title'].map((key) => [
    key,
    { type: 'string' },
  ]),
)
const {
  positionals: [name, kind],
  values,
} = parseArgs({
  allowPositionals: true,
  options: { ...options, fallback: { type: 'boolean' }, granted: { type: 'boolean' }, resume: { type: 'boolean' }, presses: { type: 'boolean' }, movie: { type: 'string', multiple: true }, remove: { type: 'boolean' }, keep: { type: 'boolean' } },
})
if (!['pro', 'duo', 'plain'].includes(kind)) throw new Error('Use di-yourname-phone and pro, duo or plain')
const directory = resolve(values.out || 'shots')
mkdirSync(directory, { recursive: true })
const device = phone(name, kind, directory)
if (values.remove) {
  device.stop(true)
  process.exit(0)
}

// Every picture needs Home and Lock pressed, so say so before making a phone rather than halfway through.
if (!process.env.MURMUR_SIM_INPUT) {
  console.error(helperNeeded('Taking the pictures'))
  process.exit(1)
}

const build = resolve(values.app || 'Derived/Build/Products/Debug-iphonesimulator/Murmur.app')
if (!existsSync(build)) throw new Error('Build Murmur first or pass --app path/to/Murmur.app')

function choose(value, all) {
  if (!value) return all
  const list = value.split(',')
  for (const item of list) if (!all.includes(item)) throw new Error('Unknown option ' + item)
  return list
}
const appearances = choose(values.appearance, ['light', 'dark'])
const postures = kind === 'duo' ? choose(values.posture, ['folded', 'unfolded']) : [kind]
const wanted = choose(values.states, Object.values(states).flat())
const surfaces = choose(
  values.surfaces ?? (values.movie || values.presses ? 'lock' : undefined),
  kind === 'plain' ? ['lock'] : ['compact', 'expanded', 'lock', 'minimal'],
)
const pressScenes = ['page', 'cold', 'failure', 'slow', 'call']
if (values.presses && (kind !== 'pro' || !surfaces.every((s) => ['lock', 'expanded'].includes(s))))
  throw new Error('Use --presses on pro with --surfaces lock or expanded')
const movies = (values.movie ?? (values.presses ? [] : undefined))?.map((item) => choose(item, Object.values(states).flat()))
for (const movie of movies ?? []) {
  if (movie.length < 2 || !Object.values(states).some((list) => movie.every((state) => list.includes(state)))) {
    throw new Error('Choose at least two states of one activity for --movie')
  }
}

const fresh = !existsSync(resolve(directory, name + '.udid'))
await ready('create')
const udid = device.create()
const io = input(udid)
const button = (name) => io.send('button', { name })
const launch = () => sim('launch', udid, app)
let tell
let display = []
let label
let appearance
let posture

const show = (state) => tell(update(state, values.name))

async function start(moment, state, reuse = false, scene) {
  launch()
  await wait(650)
  if (!reuse) {
    try {
      await tell({ sample: 'clear' })
    } catch (error) {
      // SpringBoard can restore the app without the sample environment after the
      // first launch, especially on a display change. Only retry the initial clear.
      if (error.message !== 'not an update') throw error
      sim('launch', '--terminate-running-process', udid, app)
      await wait(3000)
      await tell({ sample: 'clear' })
    }
  }
  if (moment === 'work') await tell({ sample: 'work', name: values.name, title: values.title, hidden: state === 'private' })
  if (scene) await tell({ ...update(state, values.name), play: scene, after: update('step').doing })
  else await show(state)
  await wait(400)
  await button('HOME')
  await wait(2750)
}

async function fold(side) {
  // A freshly booted Duo can miss the first hinge event. Setting an absolute angle is safe to repeat.
  const hinge = { degrees: side === 'folded' ? 0 : 180, durationMs: 650, last: true }
  try {
    await io.send('hingeMove', hinge)
  } catch (error) {
    if (!error.message.includes('Timed out waiting for hinge event')) throw error
    await wait(10000)
    await io.send('hingeMove', hinge)
  }
  await wait(3050)
  display = ['--display=' + duoDisplay(side, sim('io', udid, 'enumerate'))]
  console.log(side, display)
}

function path(state, surface) {
  return resolve(directory, [label, state, surface, posture, appearance].join('-'))
}

function verified(state, surface) {
  const file = path(state, surface) + '.png'
  if (!values.resume || !existsSync(file)) return false
  try {
    return inspect(file, surface, state, undefined, values.fallback)
  } catch {
    return false
  }
}

async function shot(state, surface) {
  const file = path(state, surface) + '.png'
  console.log(file)
  for (let attempt = 0; ; attempt++) {
    sim('io', udid, 'screenshot', '--mask=black', ...display, file)
    let frame = read(file)
    for (let retry = 0; ; retry++) {
      await wait(180)
      sim('io', udid, 'screenshot', '--mask=black', ...display, file)
      const last = frame
      frame = read(file)
      if (settled(last, frame, surface)) break
      if (retry === (surface === 'lock' ? 10 : 5)) {
        console.error('No settled frame for ' + file)
        return false
      }
    }
    try {
      return inspect(file, surface, state, frame, values.fallback)
    } catch (error) {
      if (!attempt) {
        // SpringBoard draws the housing first when a new activity arrives.
        if (surface === 'expanded') {
          await button('HOME')
          await wait(1800)
          await expand()
        } else await wait(1600)
        continue
      }
      console.error(file, error.message)
      return false
    }
  }
}

async function expand(duration = 850) {
  const [x, y] = posture === 'folded' ? [417, 90] : posture === 'unfolded' ? [902, 60] : [156, 33]
  await io.send('touchPath', {
    points: [
      { x, y, dtMs: 0 },
      { x, y, dtMs: duration },
    ],
  })
  await wait(750)
}

async function lock() {
  await button('LOCK')
  await wait(1100)
  await button('HOME')
  await wait(kind === 'plain' ? 5200 : 1300)
}

async function unlock() {
  await button('HOME')
  await wait(900)
}

// Two activities of one app share a single place. Install a second copy under its own bundle id
// on this simulator only, so the second Buddy really gets its own island.
const peer = app + '.shots'
async function companion() {
  const temp = mkdtempSync(directory + '/peer-')
  try {
    const copy = temp + '/Atlas.app'
    cpSync(build, copy, { recursive: true })
    for (const item of [copy, ...readdirSync(copy + '/PlugIns').map((name) => copy + '/PlugIns/' + name)]) {
      const plist = item + '/Info.plist'
      const id = execFileSync('plutil', ['-extract', 'CFBundleIdentifier', 'raw', plist], { encoding: 'utf8' }).trim()
      execFileSync('plutil', ['-replace', 'CFBundleIdentifier', '-string', id.replace(app, peer), plist])
    }
    sim('install', udid, copy)
    sim('launch', '--terminate-running-process', udid, peer)
    await wait(1400)
    await samples(udid, peer)({ sample: 'second' })
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

async function capture(list, surface) {
  // On a busy Mac the app can exhaust its few seconds in the background. Give it a
  // fresh start before the next picture rather than accepting a stale frame.
  let started = 0
  for (const state of list) {
    if (state === 'private') {
      if (started && surface === 'lock') await unlock()
      started = 0
    }
    let again = Date.now() - started > (surface === 'lock' ? 12000 : 18500)
    if (!again) {
      try {
        await show(state)
        await wait(surface === 'expanded' ? 1050 : 1350)
      } catch (error) {
        if (error.message !== 'No answer from DebugLive') throw error
        again = true
      }
    }
    if (again) {
      if (started && surface === 'lock') await unlock()
      await start(label, state, !!started)
      started = Date.now()
      if (surface === 'lock') await lock()
      // After a display change or installing the second copy, iOS draws the bubbles before the Buddies.
      if (state === list[0] && surface !== 'lock') await wait(surface === 'minimal' ? 7000 : 4500)
    }
    if (surface === 'expanded') await expand()
    if (!(await shot(state, surface))) {
      // An activity requested before the extension registered can stay empty even after
      // later updates. Give the next attempt a new identity.
      if (surface === 'lock') await unlock()
      if (surface === 'expanded') await button('HOME')
      await start(label, state)
      started = Date.now()
      if (surface === 'lock') await lock()
      else await wait(3800)
      if (surface === 'expanded') await expand()
      if (!(await shot(state, surface))) process.exitCode = 1
    }
    if (surface === 'expanded') {
      await button('HOME')
      await wait(550)
    }
  }
  if (surface === 'lock') await unlock()
}

async function film(surface, movie, scene) {
  const file = path(scene ? 'press-' + scene : movie.join('-'), surface)
  for (;;) {
    if (values.resume && existsSync(file + '.png') && existsSync(file + '.mov')) return
    await ready('movie setup')
    await start(label, movie[0], false, scene)
    if (surface !== 'lock') await wait(surface === 'minimal' ? 7000 : 3200)
    if (surface === 'expanded' && scene) await expand()
    if (surface === 'lock') {
      await lock()
      // The Lock Screen can take another beat to install the first panel after a cold launch.
      await wait(1800)
    }
    const crop = surface === 'lock' ? (kind === 'pro' ? 'iw:980:0:ih-980' : 'iw:ih:0:0') : posture === 'unfolded' ? '1280:720:iw-1280:0' : 'iw:680:0:0'
    const play = async () => {
      for (const state of movie.slice(1)) {
        await show(state)
        if (movie.length > 2) await wait(1250)
      }
    }
    let change = play
    if (surface === 'expanded' && !scene) {
      // Record the hold itself. Releasing before the change gives the system time
      // to collapse the island while the recorder is starting up.
      change = async () => {
        const held = expand(Math.max(6200, 2400 + movie.length * 1550))
        await Promise.all([held, wait(900).then(play)])
      }
    }
    if (scene) {
      if (scene === 'cold') {
        sim('terminate', udid, app)
        await wait(500)
      }
      const picture = file + '-before.png'
      sim('io', udid, 'screenshot', '--mask=black', ...display, picture)
      const point = answerPoint(read(picture), scene === 'cold' || scene === 'call')
      change = async () => {
        console.log('Press', new Date().toISOString())
        await io.send('touchPath', { points: [{ ...point, dtMs: 0 }, { ...point, dtMs: 150 }] })
        console.log('Release', new Date().toISOString())
      }
    }
    const taken = await record(udid, display, file, change, crop, !!scene)
    if (surface === 'lock') await unlock()
    // Waiting for a quieter Mac may have used up the app's time in the background.
    if (taken) return
  }
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(1))
process.on('exit', () => {
  io.close()
  device.stop(!values.keep)
})

await ready('boot')
sim('bootstatus', udid, '-b')
await ready('install')
sim('ui', udid, 'content_size', 'large')
sim('install', udid, build)
// iOS can relaunch an updated app without the sample flag. Start once with our own environment.
sim('launch', '--terminate-running-process', udid, app)
tell = samples(udid)
await wait(2500)
if (kind !== 'duo') {
  await start('work', 'working')
  await waitForCards(udid)
}
if (surfaces.includes('lock') && (fresh || !values.granted)) {
  // The first two cards ask about Live Activities. Answer on the disposable phone, at the usual text size.
  if (kind === 'duo') await fold('folded')
  await ready('permissions')
  const [x, y] = kind === 'pro' ? [289, 710] : kind === 'duo' ? [280, 572] : [285, 680]
  for (let i = 0; i < 2; i++) {
    await start('work', 'working')
    await lock()
    // On a new phone the system question can arrive a few seconds after the first card,
    // and later still on a busy Mac. Look for it rather than tapping blind.
    const picture = resolve(directory, name + '-question.png')
    for (let look = 0; look < 6; look++) {
      await wait(look ? 2000 : 3200)
      sim('io', udid, 'screenshot', '--mask=black', ...display, picture)
      if (!asksForLive(read(picture))) {
        if (look) break
        continue
      }
      await io.send('touchPath', { points: [{ x, y, dtMs: 0 }, { x, y, dtMs: 165 }] })
    }
    rmSync(picture, { force: true })
    await unlock()
  }
}
if (values.size) sim('ui', udid, 'content_size', values.size)
for (posture of postures) {
  if (kind === 'duo') await fold(posture)
  for (appearance of appearances) {
    sim('ui', udid, 'appearance', appearance)
    for (const surface of surfaces) {
      await ready(surface)
      const pair = surface === 'minimal'
      if (pair) await companion()
      for (label of Object.keys(states)) {
        if (movies) {
          if (values.presses) {
            for (const scene of pressScenes) {
              if ((scene === 'call') === (label === 'call')) await film(surface, [label === 'call' ? 'question' : 'answer'], scene)
            }
          }
          for (const movie of movies) if (states[label].includes(movie[0])) await film(surface, movie)
        } else {
          const list = states[label].filter(
            (state) => wanted.includes(state) && !verified(state, surface),
          )
          if (list.length) await capture(list, surface)
        }
      }
      if (pair) sim('uninstall', udid, peer)
    }
  }
}
io.close()
