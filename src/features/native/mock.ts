import type { MurmurNative } from '@/lib/native'
import type { View } from './flow'
import type { Device, Found, Problem, RelayState } from './relay'
import type { ShellProps } from './shell'

// Dev only: the app's relay and bridge (iPhone or Android), made up, so its page can be
// designed in a browser at /native.html?mock=…
//   one-umbrel (the default) · umbrel-and-other · none · denied · unreachable · connected
//   and a few more: one-other (a Murmur that isn't on an Umbrel) · one-gone (it stops
//   answering as it's opened) · unreachable-other · blocked (this device's Murmur, and the device
//   won't let the app reach it) · anywhere (this device's Murmur is one a code led to)
// &code=murmur://anywhere/… is a code opened from a link: sent at once with no Murmur chosen
// (none, one-umbrel), asked about first with one (connected, anywhere, unreachable).
// One with "used" in it is a code its Murmur won't take, and so is every code with &codes=spent (a scanned one too). &state=error is a relay that can't say
// where things stand (a code then waits in the address for Connect).
// Straight to a screen, for screenshots:
//   &screen=welcome (a first run: Meet Murmur, then Find my Murmur) · looking (it never stops) · address · opening · scan
//   (Otherwise the playground has always met Murmur, so it starts where it always has.)
//   &screen=address&typed=hermes.local&problem=hermes   an address with its complaint showing
//     (invalid · unreachable · not-murmur · hermes · local-network-denied · unknown)
// An address typed here answers by what's in it: "fail" can't be reached,
// "hermes" is a Hermes, "notmurmur" is something else, "denied" isn't allowed,
// one with a space isn't an address, and anything else is a Murmur.
// &device=iPad|Mac names another device, and phone|tablet an Android one; &bridge=old is a build of the app
// with no way into Settings (or the camera).
// The camera: the bridge lets the page use it unless &camera=off. The browser's own camera is used (Chrome's
// --use-fake-device-for-media-stream with --use-file-for-fake-video-capture=code.y4m shows it a code), or
// &camera=denied (not allowed) · busy (something else has it) · none (there's no camera: nothing offers scanning).
// The production shell never loads this file (src/native-main.tsx).

const umbrel: Found = { origin: 'http://umbrel.local:18793', host: 'umbrel.local', where: 'umbrel', signIn: true }
const studio: Found = { origin: 'http://studio.local:3000', host: 'studio.local:3000', where: 'network', signIn: false }
const coded: Found = { origin: 'http://c0dec0dec0de.anywhere:3000', host: 'c0dec0dec0de.anywhere:3000', where: 'anywhere', signIn: false }

type Scenario = { server?: Found; reach?: RelayState['reach']; found?: Found[]; denied?: boolean }

const SCENARIOS: Record<string, Scenario> = {
  'one-umbrel': { found: [umbrel] },
  'one-other': { found: [studio] },
  'one-gone': { found: [{ ...umbrel, origin: 'http://umbrel-gone.local:18793' }] },
  'umbrel-and-other': { found: [studio, umbrel] },
  none: {},
  denied: { denied: true },
  unreachable: { server: umbrel, reach: 'unreachable' },
  'unreachable-other': { server: studio, reach: 'unreachable' },
  blocked: { server: umbrel, reach: 'local-network-denied', denied: true },
  changed: { server: umbrel, reach: 'identity-changed' },
  connected: { server: umbrel, found: [umbrel, studio] },
  anywhere: { server: coded, found: [umbrel] },
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const no = (error: Problem) => json({ error }, 422)

/** Every code is one its Murmur won't take (&codes=spent). */
let spent = false

/** What an address typed into the playground turns out to be. */
function check(address: string): Found | Problem {
  if (address.startsWith('murmur://')) return address.includes('used') || spent ? 'code' : coded
  if (!address || /\s/.test(address)) return 'invalid'
  if (address.includes('fail')) return 'unreachable'
  if (address.includes('notmurmur')) return 'not-murmur'
  if (address.includes('hermes')) return 'hermes'
  if (address.includes('denied')) return 'local-network-denied'
  const host = address.replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  return { origin: /^https?:/.test(address) ? address : `http://${host}`, host, where: host.startsWith('umbrel') ? 'umbrel' : 'network', signIn: false }
}

/** Answers for the relay from here on, by what the page's address asks for; returns what the shell starts with. */
export function mock(): ShellProps {
  const params = new URLSearchParams(location.search)
  const scenario = SCENARIOS[params.get('mock') ?? ''] ?? SCENARIOS['one-umbrel']
  const screen = params.get('screen')
  spent = params.get('codes') === 'spent'
  const device = (params.get('device') ?? 'iPhone') as Device
  const android = device === 'phone' || device === 'tablet'
  let server = scenario.server ?? null

  const real = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url
    if (!url.startsWith('/__app/api/')) return real(input, init)
    const body = JSON.parse(String(init?.body ?? '{}')) as { address?: string; origin?: string }
    switch (url.slice('/__app/api/'.length)) {
      case 'state':
        if (params.get('state') === 'error') return json({ error: 'unknown' }, 500)
        return json({
          app: { platform: device === 'Mac' ? 'macos' : android ? 'android' : 'ios', device, version: '1.0.0' },
          server: server && { origin: server.origin, host: server.host, where: server.where },
          reach: scenario.reach ?? null,
        } satisfies RelayState)
      case 'find':
        // (When each look was asked for, for the playground's checks: never before Meet Murmur's mark has landed.)
        ;((window as { __finds?: number[] }).__finds ??= []).push(performance.now())
        // The permission alert the device shows over the first look is answered at a person's pace.
        await (screen === 'looking' ? new Promise(() => {}) : wait(scenario.denied ? 400 : 1800))
        return json({ found: scenario.found ?? [], denied: !!scenario.denied })
      case 'probe': {
        await wait(900)
        const answer = check(body.address ?? '')
        return typeof answer === 'string' ? no(answer) : json({ found: answer })
      }
      case 'connect':
        await wait(700)
        if (body.origin?.includes('gone')) return no('unreachable')
        return json({ ok: true })
      case 'forget':
        await wait(500)
        server = null
        return json({ ok: true })
      default:
        return json({ error: 'not found' }, 404)
    }
  }

  const old = params.get('bridge') === 'old'
  const camera = params.get('camera')
  const bridge: MurmurNative = {
    platform: android ? 'android' : 'ios',
    version: '1.0.0',
    haptic: (kind) => console.debug(`haptic: ${kind}`),
    ...(!old && { openSettings: () => console.debug('opens Settings › Murmur') }),
    ...(!old && camera !== 'off' && { camera: true as const }),
  }
  const media = navigator.mediaDevices
  if (media && (camera === 'denied' || camera === 'busy')) {
    const name = camera === 'denied' ? 'NotAllowedError' : 'NotReadableError'
    media.getUserMedia = async () => {
      await wait(camera === 'denied' ? 600 : 300)
      throw new DOMException(name, name)
    }
  }
  // (A microphone and no camera: the device says what it has, and a camera isn't among it.)
  if (media && camera === 'none') media.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: '', groupId: '', label: '', toJSON: () => ({}) }]
  if (media && camera === 'none') media.getUserMedia = async () => Promise.reject(new DOMException('NotFoundError', 'NotFoundError'))
  const view: View | undefined =
    screen === 'address' || (screen === 'opening' && params.has('typed'))
      ? 'address'
      : screen === 'welcome' || screen === 'scan'
        ? screen
        : undefined
  return {
    bridge,
    initial: {
      view,
      address: params.get('typed') ?? undefined,
      problem: (params.get('problem') as Problem | 'unknown' | null) ?? undefined,
      opened: screen === 'opening' ? (params.get('typed') ?? scenario.found?.[0]?.origin ?? umbrel.origin) : undefined,
      met: screen !== 'welcome',
    },
  }
}
