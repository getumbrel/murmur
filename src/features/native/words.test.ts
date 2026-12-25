import { describe, expect, it } from 'vitest'
import type { Screen } from './flow'
import type { Murmur, Problem } from './relay'
import { addAnotherWords, agreeWords, androidDevice, anotherWords, codeProblem, forgetWords, murmurWords, openProblem, removedWords, scanWords, screenWords, standingWords, thisDevice, thisDeviceTitle, updateWords, welcomeWords, whereWords } from './words'

const NOW = new Date(2026, 11, 9, 12).getTime()
const umbrel: Murmur = { id: 'a1'.repeat(32), name: 'umbrel.local', added: NOW - 40 * 86_400_000 }
const studio: Murmur = { id: 'b2'.repeat(32), name: 'studio.local', added: NOW - 86_400_000 }
// One that couldn't say where its person opens it.
const unnamed: Murmur = { id: 'c3'.repeat(32), name: null, added: NOW }
/** The fine print under Meet Murmur's button, as it reads. */
const agreeSentence = `${agreeWords.before} ${agreeWords.terms} ${agreeWords.and} ${agreeWords.privacy}${agreeWords.after}`

describe('the device', () => {
  it('is named from what the app says, never assumed', () => {
    expect(thisDevice('iPhone')).toBe('this iPhone')
    expect(thisDevice('tablet')).toBe('this tablet')
    expect(thisDevice(undefined)).toBe('this device')
    for (const device of ['iPad', 'phone', undefined] as const) {
      for (const screen of ['connect', 'cant-reach', 'removed', 'update-app', 'this-device', 'camera-unavailable', 'another'] as const) {
        const { title, body } = screenWords(screen, { device, murmur: umbrel, removed: umbrel })
        expect(`${title} ${body}`).toMatch(new RegExp(thisDevice(device), 'i'))
      }
      expect(forgetWords(device).body).toMatch(new RegExp(thisDevice(device), 'i'))
      expect(codeProblem('unreachable', device)).toContain(thisDevice(device))
    }
  })
  it('on Android, can be told from the web view before the app says: a tablet’s doesn’t say Mobile', () => {
    expect(androidDevice('Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 wv')).toBe('phone')
    expect(androidDevice('Mozilla/5.0 (Linux; Android 16; Pixel Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Safari/537.36 wv')).toBe('tablet')
  })
  it('gets its update from where its apps come from, when it knows', () => {
    expect(updateWords('iPhone')).toBe('Open the App Store')
    expect(updateWords('iPad')).toBe('Open the App Store')
    expect(updateWords('phone')).toBe('Update')
    expect(updateWords(undefined)).toBe('Update')
  })
})

describe('each screen’s words', () => {
  it('can’t reach names where it lives when it knows, and what to check either way', () => {
    expect(screenWords('cant-reach', { device: 'iPhone', murmur: umbrel }).body).toBe(
      'umbrel.local isn’t answering. Check that Murmur is running there and this iPhone is online, then try again.',
    )
    expect(screenWords('cant-reach', { device: 'iPad', murmur: unnamed }).body).toBe('Check that it’s running and this iPad is online, then try again.')
  })
  it('removed says what happened to this device, from which Murmur when it knows, and the way back, in one sentence', () => {
    expect(screenWords('removed', { device: 'iPhone', removed: umbrel })).toEqual({
      title: 'This iPhone was removed',
      body: 'To open umbrel.local here again, add this iPhone with a new code.',
    })
    // Whoever removed it: never "you", nobody blamed, nothing assumed about where Murmur runs.
    for (const removed of [umbrel, unnamed, null]) {
      const { title, body } = screenWords('removed', { device: 'iPad', removed, murmur: studio, known: 2 })
      expect(`${title} ${body}`).not.toMatch(/\b(you|someone|error|failed|sorry|forgot)\b/i)
      expect(body).toContain(removed?.name ?? 'your Murmur')
      if (removed !== umbrel) expect(`${title} ${body}`).not.toMatch(/umbrel/i)
      expect(body.match(/[.?!](\s|$)/g)).toHaveLength(1)
    }
    expect(removedWords.carryOn(studio)).toBe('Open studio.local')
    expect(removedWords.carryOn(unnamed)).toBe('Open your other Murmur')
  })
  it('this device’s Murmur is the device’s own, and says so when it has several', () => {
    expect(screenWords('this-device', { device: 'iPad', murmur: umbrel }).title).toBe('This iPad’s Murmur')
    expect(screenWords('this-device', { device: 'phone', murmur: umbrel, known: 2 }).title).toBe('This phone’s Murmurs')
    expect(thisDeviceTitle('phone', 2)).toBe('This phone’s Murmurs')
  })
  it('the picture of the trail is said as the trail goes', () => {
    for (const step of whereWords.trail) expect(whereWords.said).toContain(step)
  })
})

describe('a Murmur, in the person’s words', () => {
  it('the only one is “Your Murmur”, with where it lives under it', () => {
    expect(murmurWords(umbrel)).toEqual({ title: 'Your Murmur', detail: 'umbrel.local' })
    expect(murmurWords(unnamed)).toEqual({ title: 'Your Murmur', detail: undefined })
  })
  it('among several, goes by where it lives, with when it was added', () => {
    expect(murmurWords(umbrel, 3, NOW)).toEqual({ title: 'umbrel.local', detail: expect.stringMatching(/^Added (30 Oct|Oct 30)$/) })
    expect(murmurWords(studio, 3, NOW)).toEqual({ title: 'studio.local', detail: 'Added yesterday' })
    expect(murmurWords(unnamed, 3, NOW)).toEqual({ title: 'Murmur', detail: 'Added today' })
  })
  it('says how it stands only when the page is standing in for it', () => {
    expect(standingWords('unreachable')).toBe('Isn’t answering')
    expect(standingWords('app-too-old')).toBe('Needs a newer app')
    expect(standingWords('murmur-too-old')).toBe('Needs an update')
    expect(standingWords(null)).toBeUndefined()
  })
})

describe('Murmur’s words', () => {
  const said = (): string[] => {
    const screens: Screen[] = ['connect', 'code', 'cant-reach', 'removed', 'update-app', 'update-murmur', 'this-device', 'another', 'scan', 'camera-denied', 'camera-unavailable']
    const problems: (Problem | undefined)[] = ['invalid', 'device', 'unreachable', 'code', 'busy', undefined]
    const devices = ['iPhone', 'phone', 'tablet', undefined] as const
    return [
      ...screens.flatMap((s) => devices.flatMap((device) => [umbrel, unnamed, null].flatMap((murmur) => Object.values(screenWords(s, { device, murmur, known: 2, removed: murmur }))))),
      ...devices.map((device) => removedWords.again(device)),
      ...[umbrel, unnamed].map((m) => removedWords.carryOn(m)),
      ...problems.flatMap((p) => devices.map((device) => codeProblem(p, device))),
      ...devices.flatMap((device) => [...Object.values(forgetWords(device)), updateWords(device)]),
      ...[umbrel, unnamed].flatMap((m) => [1, 3].flatMap((known) => Object.values(murmurWords(m, known, NOW)).filter((w): w is string => !!w))),
      openProblem,
      addAnotherWords,
      ...whereWords.trail,
      whereWords.said,
      ...(['unreachable', 'app-too-old', 'murmur-too-old'] as const).map((r) => standingWords(r)!),
      whereWords.none,
      whereWords.get,
      ...Object.values(anotherWords),
      ...Object.values(welcomeWords),
      agreeSentence,
      ...Object.values(scanWords),
    ]
  }
  it('never name the machinery', () => {
    for (const words of said()) expect(words).not.toMatch(/\b(server|host|port|proxy|relay|LAN|session|token|URL|QR|pair|pairing|iroh|key|permission)\b/i)
  })
  it('never ask for the same Wi-Fi, or for the device to be let onto the network', () => {
    for (const words of said()) expect(words).not.toMatch(/Wi-Fi|Local Network|Nearby devices/i)
  })
  it('never shout', () => {
    for (const words of said()) expect(words).not.toMatch(/!/)
  })
})
