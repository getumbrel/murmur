import type { MurmurNative } from '@/lib/native'
import { codeId, type View } from './flow'
import type { Device, Murmur, Problem, RelayState } from './relay'
import type { ShellProps } from './shell'

// Dev only: the app's relay and bridge (iPhone or Android), made up, so its page can be
// designed in a browser at /native.html?mock=…
//   none (the default: no Murmur yet) · connected (one Murmur) · several (three, one that couldn't say where it lives)
//   unreachable · unreachable-unnamed · app-too-old · murmur-too-old
//   removed (umbrel.local removed this device, and it knew no other) · removed-unnamed · removed-other (it knows studio.local too)
// &code=murmur://anywhere/… is a code opened from a link: sent at once with no Murmur chosen (none) or for one this
// device knows already, asked about first otherwise (connected, several, unreachable).
// A code answers by what's in it: one with "used" in it is a code its Murmur won't take (and so is every code with
// &codes=spent, a scanned one too), "busy" a Murmur that's had too many wrong codes, "fail" one that isn't answering,
// "slow" one that lets it in after half a minute (as when the way to it has gone quiet for a while: …?r=slow),
// anything that isn't murmur://anywhere/… isn't a code, and anything else is let in.
// &state=error is a relay that can't say where things stand (a code then waits where one is typed, for Connect).
// Straight to a screen, for screenshots:
//   &screen=welcome (a first run: Meet Murmur, then Connect my Murmur) · code · opening · scan
//   (Otherwise the playground has always met Murmur, so it starts where it always has.)
//   &screen=code&typed=murmur://anywhere/…&problem=code   a code with its complaint showing
//     (invalid · unreachable · code · busy · unknown)
// &device=iPad|Mac names another device, and phone|tablet an Android one; &bridge=old is a build of the app
// with no way into Settings, to its update, or to the camera; &store=none one that only doesn't know where it's updated.
// The camera: the bridge lets the page use it unless &camera=off. The browser's own camera is used (Chrome's
// --use-fake-device-for-media-stream with --use-file-for-fake-video-capture=code.y4m shows it a code), or
// &camera=denied (not allowed) · busy (something else has it) · none (there's no camera: nothing offers scanning).
// The production shell never loads this file (src/native-main.tsx).

const DAY = 86_400_000
const umbrel = (): Murmur => ({ id: 'a1'.repeat(32), name: 'umbrel.local', added: Date.now() - 40 * DAY })
const studio = (): Murmur => ({ id: 'b2'.repeat(32), name: 'studio.local', added: Date.now() - DAY })
const unnamed = (): Murmur => ({ id: 'c3'.repeat(32), name: null, added: Date.now() })

type Scenario = { murmurs?: Murmur[]; reach?: RelayState['reach']; removed?: Murmur }

const SCENARIOS: Record<string, () => Scenario> = {
  none: () => ({}),
  connected: () => ({ murmurs: [umbrel()] }),
  several: () => ({ murmurs: [umbrel(), studio(), unnamed()] }),
  unreachable: () => ({ murmurs: [umbrel()], reach: 'unreachable' }),
  'unreachable-unnamed': () => ({ murmurs: [unnamed()], reach: 'unreachable' }),
  'app-too-old': () => ({ murmurs: [umbrel()], reach: 'app-too-old' }),
  'murmur-too-old': () => ({ murmurs: [umbrel()], reach: 'murmur-too-old' }),
  // The relay has let go of the one that removed this device by the time its page asks: only what's left is known.
  removed: () => ({ removed: umbrel() }),
  'removed-unnamed': () => ({ removed: unnamed() }),
  'removed-other': () => ({ murmurs: [studio()], removed: umbrel() }),
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const no = (error: Problem) => json({ error }, 422)

/** Answers for the relay from here on, by what the page's address asks for; returns what the shell starts with. */
export function mock(): ShellProps {
  const params = new URLSearchParams(location.search)
  const scenario = (SCENARIOS[params.get('mock') ?? ''] ?? SCENARIOS.none)()
  const screen = params.get('screen')
  /** Every code is one its Murmur won't take (&codes=spent). */
  const spent = params.get('codes') === 'spent'
  const device = (params.get('device') ?? 'iPhone') as Device
  const android = device === 'phone' || device === 'tablet'
  let murmurs = scenario.murmurs ?? []
  let current = murmurs[0]?.id
  // Said until a Murmur is opened or added, as the relay does.
  let removed = scenario.removed ?? null

  const real = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url
    if (!url.startsWith('/__app/api/')) return real(input, init)
    const body = JSON.parse(String(init?.body ?? '{}')) as { code?: string; id?: string }
    switch (url.slice('/__app/api/'.length)) {
      case 'state':
        if (params.get('state') === 'error') return json({ error: 'unknown' }, 500)
        return json({
          app: { platform: device === 'Mac' ? 'macos' : android ? 'android' : 'ios', device, version: '1.0.0' },
          murmur: murmurs.find((m) => m.id === current) ?? null,
          murmurs,
          reach: scenario.reach ?? null,
          removed: removed && { name: removed.name },
        } satisfies RelayState)
      case 'pair': {
        const code = body.code ?? ''
        await wait(code.includes('slow') ? 30_000 : 900)
        const id = codeId(code)
        if (!id) return no('invalid')
        if (code.includes('fail')) return no('unreachable')
        if (code.includes('busy')) return no('busy')
        if (code.includes('used') || spent) return no('code')
        if (!murmurs.some((m) => m.id === id)) murmurs = [...murmurs, { id, name: 'studio.local', added: Date.now() }]
        current = id
        removed = null
        return json({ ok: true, id })
      }
      case 'open':
        await wait(500)
        if (!murmurs.some((m) => m.id === body.id)) return json({ error: 'unknown' }, 404)
        current = body.id!
        removed = null
        return json({ ok: true })
      case 'forget':
        await wait(500)
        murmurs = murmurs.filter((m) => m.id !== (body.id ?? current))
        if (!murmurs.some((m) => m.id === current)) current = murmurs[0]?.id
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
    ...(!old && params.get('store') !== 'none' && { update: () => console.debug('opens where the app is updated') }),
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
  const view: View | undefined = screen === 'opening' ? 'code' : screen === 'welcome' || screen === 'scan' || screen === 'code' ? screen : undefined
  return {
    bridge,
    initial: {
      view,
      code: params.get('typed') ?? (screen === 'opening' ? `murmur://anywhere/${'a'.repeat(69)}` : undefined),
      problem: (params.get('problem') as Problem | 'unknown' | null) ?? undefined,
      opened: screen === 'opening',
      met: screen !== 'welcome',
    },
  }
}
