// A phone for just these pictures. Remember its number as well as its name so a namesake is never driven or removed.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'

export function sim(...args) {
  return execFileSync('xcrun', ['simctl', ...args], {
    encoding: 'utf8',
    env: { ...process.env, SIMCTL_CHILD_MURMUR_SHOTS: '1' },
  }).trim()
}

export function loadAverage(uptime) {
  const load = Number(uptime.match(/load averages?:\s*([\d.]+)/)?.[1])
  if (!Number.isFinite(load)) throw new Error('Could not read the one-minute load')
  return load
}

export async function ready(step, limit = 400) {
  let waited = false
  for (;;) {
    const uptime = execFileSync('uptime', { encoding: 'utf8' }).trim()
    console.log(step, uptime)
    if (loadAverage(uptime) <= limit) return waited
    waited = true
    console.log('Waiting five minutes')
    await wait(300000)
  }
}

// A new 16e can accept a request minutes before it can draw a card. Look only for the
// system's registration of Murmur's two layouts, never at the contents of an activity.
export async function waitForCards(udid, control = sim) {
  const filter =
    'process == "chronod" AND category == "descriptor" AND eventMessage CONTAINS "com.umbrel.murmur.live" ' +
    'AND eventMessage CONTAINS "query returned"'
  const until = Date.now() + 360000
  do {
    const log = control('spawn', udid, 'log', 'show', '--last', '15m', '--style', 'compact', '--predicate', filter)
    if (log.includes('2 activities')) return
    await wait(10000)
  } while (Date.now() < until)
  throw new Error('Simulator did not report both Murmur activities. Check the build and the iOS runtime.')
}

const duo = 'CE41037D-A0EC-452C-808E-A26EB4CE6FB0'

export function phone(name, kind, directory, control = sim) {
  if (!/^di-[a-z0-9-]+$/.test(name)) throw new Error('Use a name like di-kit-pro')
  const file = directory + '/' + name + '.udid'
  function find() {
    const devices = Object.values(JSON.parse(control('list', 'devices', '-j')).devices).flat()
    const matches = devices.filter((d) => d.name === name)
    if (!matches.length) return
    if (matches.some((device) => device.udid === duo)) throw new Error('Never drive the original Duo')
    if (matches.length !== 1 || !existsSync(file) || matches[0].udid !== readFileSync(file, 'utf8').trim()) {
      throw new Error('Another simulator has that name')
    }
    return matches[0]
  }

  function create() {
    const existing = find()
    if (existing) {
      if (existing.state !== 'Shutdown') throw new Error(name + ' is in use')
      return existing.udid
    }
    const type = kind === 'pro' ? 'iPhone-17-Pro' : 'iPhone-16e'
    const udid =
      kind === 'duo'
        ? control('clone', duo, name)
        : control(
            'create',
            name,
            'com.apple.CoreSimulator.SimDeviceType.' + type,
            'com.apple.CoreSimulator.SimRuntime.iOS-27-2',
          )
    writeFileSync(file, udid)
    return udid
  }

  function stop(remove) {
    const device = find()
    if (!device) return
    if (device.state !== 'Shutdown') control('shutdown', device.udid)
    if (remove) {
      control('delete', device.udid)
      unlinkSync(file)
    }
  }

  return { create, stop }
}

// Both built-in displays can report power on at once. Identify them by their native size,
// even when the inner screen is turned on its side.
export function duoDisplay(side, enumeration) {
  const screens = enumeration.split('Port:').filter((port) => port.includes('Display class: 0'))
  const width = side === 'folded' ? 1398 : 2007
  const screen = screens.find((port) => port.includes('Default width: ' + width))
  const uuid = screen?.match(/UUID: ([A-F0-9-]+)/i)?.[1]
  if (!uuid) throw new Error('Cannot find the ' + side + ' display')
  return uuid
}
