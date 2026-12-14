import { describe, expect, it } from 'vitest'
import type { Screen } from './flow'
import type { Murmur, Problem } from './relay'
import { APP_POLICY_LINKS } from '@shared/native-app'
import { addAnotherWords, agreeSentence, agreeWords, androidDevice, anotherWords, appName, codeProblem, forgetWords, murmurWords, openProblem, removedWords, scanWords, screenWords, standingWords, thisDevice, thisDeviceTitle, updateWords, welcomeWords, whereWords } from './words'

const NOW = new Date(2026, 11, 9, 12).getTime()
const umbrel: Murmur = { id: 'a1'.repeat(32), name: 'umbrel.local', added: NOW - 40 * 86_400_000 }
const studio: Murmur = { id: 'b2'.repeat(32), name: 'studio.local', added: NOW - 86_400_000 }
// One that couldn't say where its person opens it.
const unnamed: Murmur = { id: 'c3'.repeat(32), name: null, added: NOW }

describe('the device', () => {
  it('is named from what the app says, never assumed', () => {
    expect(thisDevice('iPhone')).toBe('this iPhone')
    expect(thisDevice('iPad')).toBe('this iPad')
    expect(thisDevice(undefined)).toBe('this device')
  })
  it('on Android is what it is: a phone or a tablet', () => {
    expect(thisDevice('phone')).toBe('this phone')
    expect(thisDevice('tablet')).toBe('this tablet')
    expect(thisDeviceTitle('phone')).toBe('This phone’s Murmur')
    expect(thisDeviceTitle('tablet')).toBe('This tablet’s Murmur')
  })
  it('on Android, can be told from the web view before the app says: a tablet’s doesn’t say Mobile', () => {
    expect(androidDevice('Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 wv')).toBe('phone')
    expect(androidDevice('Mozilla/5.0 (Linux; Android 16; Pixel Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Safari/537.36 wv')).toBe('tablet')
  })
  it('names the app as people know it: Murmur for Android, never for a phone', () => {
    expect(appName('iPhone')).toBe('Murmur for iPhone')
    expect(appName('Mac')).toBe('Murmur for Mac')
    expect(appName('phone')).toBe('Murmur for Android')
    expect(appName('tablet')).toBe('Murmur for Android')
    expect(appName(undefined)).toBe('Murmur for this device')
  })
})

describe('each screen’s words', () => {
  it('connecting says what the code is for; the picture under it says where it is', () => {
    expect(screenWords('connect', { device: 'iPhone' })).toEqual({
      title: 'Connect to your Murmur',
      body: 'Your Murmur shows a code that lets this iPhone in. Here’s where to find it.',
    })
    expect(whereWords.trail).toEqual(['Settings', 'Devices', 'Add a device'])
  })
  it('typing the code says where to copy it', () => {
    expect(screenWords('code', { device: 'iPhone' })).toEqual({
      title: 'Enter the code',
      body: 'Copy it in Murmur’s Settings, under Devices, then Add a device, and paste it here.',
    })
  })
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
    expect(screenWords('removed', { device: 'phone', removed: unnamed })).toEqual({
      title: 'This phone was removed',
      body: 'To open your Murmur here again, add this phone with a new code.',
    })
    // Whoever removed it: never "you", nobody blamed, nothing assumed about where Murmur runs.
    for (const removed of [umbrel, unnamed, null]) {
      const { title, body } = screenWords('removed', { device: 'iPad', removed, murmur: studio, known: 2 })
      expect(`${title} ${body}`).not.toMatch(/\b(you|someone|error|failed|sorry|forgot)\b/i)
      if (removed !== umbrel) expect(`${title} ${body}`).not.toMatch(/umbrel/i)
      expect(body.match(/[.?!](\s|$)/g)).toHaveLength(1)
    }
    expect(removedWords.again('iPhone')).toBe('Add this iPhone again')
    expect(removedWords.again('tablet')).toBe('Add this tablet again')
    expect(removedWords.carryOn(studio)).toBe('Open studio.local')
    expect(removedWords.carryOn(unnamed)).toBe('Open your other Murmur')
  })
  it('never asks for the same Wi-Fi: a Murmur is reached wherever the device is', () => {
    for (const murmur of [umbrel, unnamed]) expect(screenWords('cant-reach', { device: 'iPhone', murmur }).body).not.toMatch(/Wi-Fi|network/i)
  })
  it('grown apart, says which of the two to update', () => {
    expect(screenWords('update-app', { device: 'iPhone' })).toEqual({
      title: 'Update Murmur on this iPhone',
      body: 'Your Murmur is newer than this app. Update the app to open it again.',
    })
    expect(screenWords('update-app', { device: 'tablet' }).title).toBe('Update Murmur on this tablet')
    expect(screenWords('update-murmur', { device: 'iPhone' })).toEqual({
      title: 'Your Murmur needs an update',
      body: 'This app is newer than your Murmur. Update Murmur where it runs, then try again.',
    })
  })
  it('names the way to the update by where the device’s apps come from, when it knows', () => {
    expect(updateWords('iPhone')).toBe('Open the App Store')
    expect(updateWords('iPad')).toBe('Open the App Store')
    expect(updateWords('phone')).toBe('Update')
    expect(updateWords(undefined)).toBe('Update')
  })
  it('this device’s Murmur is the device’s own, on its screen and on the row in Settings that leads there', () => {
    expect(screenWords('this-device', { device: 'iPad', murmur: umbrel }).title).toBe('This iPad’s Murmur')
    expect(screenWords('this-device', { murmur: umbrel }).title).toBe('This device’s Murmur')
    expect(thisDeviceTitle('iPhone')).toBe('This iPhone’s Murmur')
  })
  it('and says so when it has several', () => {
    expect(screenWords('this-device', { device: 'iPhone', murmur: umbrel, known: 2 }).title).toBe('This iPhone’s Murmurs')
    expect(thisDeviceTitle('phone', 3)).toBe('This phone’s Murmurs')
  })
  it('on Android, every screen names the device as a phone or a tablet', () => {
    expect(screenWords('connect', { device: 'phone' }).body).toBe('Your Murmur shows a code that lets this phone in. Here’s where to find it.')
    expect(screenWords('cant-reach', { device: 'phone', murmur: umbrel }).body).toBe(
      'umbrel.local isn’t answering. Check that Murmur is running there and this phone is online, then try again.',
    )
    expect(screenWords('this-device', { device: 'tablet', murmur: umbrel })).toEqual({ title: 'This tablet’s Murmur', body: 'Where this tablet finds your agents.' })
    expect(forgetWords('tablet').body).toBe('This tablet will stop opening it. Your agents and chats stay where they are.')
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
  it('never goes by the id the app knows it by', () => {
    for (const m of [umbrel, studio, unnamed]) for (const words of Object.values(murmurWords(m, 3, NOW))) expect(words).not.toMatch(/a1a1|b2b2|c3c3/)
  })
  it('one more is added quietly', () => {
    expect(addAnotherWords).toBe('Add another Murmur')
  })
})

describe('why a code didn’t work', () => {
  it('says what happened and what to do', () => {
    expect(codeProblem('invalid', 'iPhone')).toBe('That isn’t a Murmur code. Copy the whole code from Murmur’s Settings, under Devices.')
    expect(codeProblem('device', 'iPhone')).toContain('connection on this iPhone')
    expect(codeProblem('unreachable', 'iPhone')).toBe('Couldn’t reach your Murmur. Check that it’s running and this iPhone is online, then try again.')
    expect(codeProblem('unreachable', 'phone')).toContain('this phone is online')
    expect(codeProblem('code', 'iPhone')).toBe('That code didn’t work. A code works once, for ten minutes. Get a new one in Murmur’s Settings, under Devices.')
  })
  it('says to wait when its Murmur has had too many wrong ones, since this one may be good', () => {
    expect(codeProblem('busy', 'iPhone')).toBe('Your Murmur has had too many wrong codes. Wait a minute, then try again.')
  })
  it('has something to say whatever went wrong', () => {
    expect(codeProblem(undefined, 'iPhone')).toBe('Something went wrong. Try again.')
    expect(openProblem).toBe('Couldn’t open it. Try again.')
  })
})

describe('a code for a Murmur this device doesn’t know, with one of its own', () => {
  it('asks, says only to go on with a code they asked for, and that theirs is kept', () => {
    expect(screenWords('another', { device: 'iPhone', murmur: umbrel })).toEqual({
      title: 'Open a different Murmur?',
      body: 'This code is for a Murmur this iPhone hasn’t opened before. Go on only if you asked for the code yourself. Yours stays on this iPhone too.',
    })
    expect(screenWords('another', { device: 'tablet' }).body).toContain('this tablet hasn’t opened before')
    expect(screenWords('another', {}).body).toContain('this device')
  })
  it('has keeping as the answer, and the other one as the other', () => {
    expect(anotherWords).toEqual({ keep: 'Keep my Murmur', other: 'Open the other one' })
  })
})

describe('meeting Murmur', () => {
  it('says what Murmur is for, and the one thing to do', () => {
    expect(welcomeWords).toEqual({ line: 'Your agents, in your pocket.', action: 'Connect my Murmur' })
  })
  it('says quietly under the button what going on agrees to, with nothing to tick', () => {
    expect(agreeSentence).toBe('By continuing, you agree to Murmur’s terms and privacy policy.')
    expect(agreeWords.terms).toBe('terms')
    expect(agreeWords.privacy).toBe('privacy policy')
    expect(agreeSentence).not.toMatch(/\b(tick|check|accept|I agree)\b/i)
  })
  it('links the terms and the privacy policy to their own pages, over https', () => {
    expect(APP_POLICY_LINKS).toEqual({ terms: 'https://umbrel.com/legal/murmur/tos', privacy: 'https://umbrel.com/legal/murmur/privacy' })
  })
})

describe('scanning a code', () => {
  it('is offered as a code to scan', () => {
    expect(scanWords.offer).toBe('Scan the code')
  })
  it('says what to point at, and where to find it', () => {
    expect(screenWords('scan', { device: 'iPhone' })).toEqual({ title: 'Scan the code', body: 'It’s in Murmur’s Settings, under Devices, then Add a device.' })
  })
  it('says what’s happening once a code is caught, in place, never the code itself', () => {
    expect(scanWords.connecting).toBe('Connecting to your Murmur…')
    expect(scanWords.joined).toBe('Connected')
  })
  it('says, once its Murmur has been a while answering, that it’s still connecting and how long that can take', () => {
    expect(scanWords.still).toBe('Still connecting to your Murmur. This can take up to a minute.')
    // (Over the camera's window it already says it's connecting: under it, only how long.)
    expect(scanWords.stillScan).toBe('This can take up to a minute.')
    expect(scanWords.still).toContain(scanWords.stillScan)
  })
  it('says quietly when a code isn’t Murmur’s', () => {
    expect(scanWords.notOurs).toBe('That isn’t a Murmur code.')
  })
  it('says how to let Murmur use the camera, and that the code can be typed instead', () => {
    expect(screenWords('camera-denied', { device: 'iPhone' })).toEqual({
      title: 'Murmur can’t use the camera',
      body: 'To scan a code, allow the camera for Murmur in Settings. Or type the code instead.',
    })
    expect(scanWords.type).toBe('Enter the code')
  })
  it('names the device, as the app does, when something else has the camera', () => {
    expect(screenWords('camera-unavailable', { device: 'iPhone' }).body).toBe('Something else on this iPhone may be using it. Try again, or type the code instead.')
    expect(screenWords('camera-unavailable', { device: 'phone' }).body).toContain('on this phone')
    expect(screenWords('camera-unavailable', { device: 'iPad' }).title).toBe('The camera isn’t available')
  })
  it('never calls it a QR code, a scan of a QR, or a permission', () => {
    const all = [...Object.values(scanWords), ...(['scan', 'camera-denied', 'camera-unavailable'] as const).flatMap((s) => Object.values(screenWords(s, { device: 'phone' })))]
    for (const words of all) expect(words).not.toMatch(/\b(QR|permission|pair|pairing)\b/i)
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
    for (const words of said()) expect(words).not.toMatch(/\b(server|host|port|proxy|relay|LAN|session|token|URL|QR|pair|pairing|iroh|key)\b/i)
  })
  it('never ask for the same Wi-Fi, or for the device to be let onto the network', () => {
    for (const words of said()) expect(words).not.toMatch(/Wi-Fi|Local Network|Nearby devices/i)
  })
  it('never shout', () => {
    for (const words of said()) expect(words).not.toMatch(/!/)
  })
})

describe('how the Murmur this device opens stands, on its row', () => {
  it('says so only when the page is standing in for it', () => {
    expect(standingWords('unreachable')).toBe('Isn’t answering')
    expect(standingWords('app-too-old')).toBe('Needs a newer app')
    expect(standingWords('murmur-too-old')).toBe('Needs an update')
    expect(standingWords(null)).toBeUndefined()
  })
  it('the picture of the trail is said as the trail goes', () => {
    for (const step of whereWords.trail) expect(whereWords.said).toContain(step)
  })
})
