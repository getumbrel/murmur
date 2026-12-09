import { describe, expect, it } from 'vitest'
import type { Screen } from './flow'
import type { Found, Problem } from './relay'
import { addressProblem, androidDevice, anywhereWords, appName, choiceWords, currentWords, forgetWords, murmurWords, openProblem, openWords, scanWords, screenWords, signInWords, switchWords, thisDevice, thisDeviceTitle, welcomeWords } from './words'

const umbrel: Found = { origin: 'http://umbrel.local:18793', host: 'umbrel.local', where: 'umbrel', signIn: true }
const studio: Found = { origin: 'http://studio.local:3000', host: 'studio.local:3000', where: 'network', signIn: false }
// One a code led to: the address is the app's own name for it, never shown.
const coded: Found = { origin: 'http://c3c3c3c3c3c3c3c3c3c3.anywhere:3000', host: 'c3c3c3c3c3c3c3c3c3c3.anywhere:3000', where: 'anywhere', signIn: false }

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
  it('looking says what’s happening, for the alert iOS shows over it', () => {
    expect(screenWords('looking', { device: 'iPhone' })).toEqual({
      title: 'Looking for your Murmur',
      body: 'Checking your Wi-Fi for your Umbrel, or wherever your Murmur lives.',
    })
  })
  it('one found is the answer; several are a question', () => {
    expect(screenWords('found', { device: 'iPad', found: [umbrel] })).toEqual({
      title: 'Found your Murmur',
      body: 'Open it to talk to your agents from this iPad.',
    })
    expect(screenWords('found', { device: 'iPhone', found: [umbrel, studio] })).toEqual({
      title: 'Which Murmur is yours?',
      body: 'This iPhone found 2 on your Wi-Fi.',
    })
  })
  it('nothing found says what to check', () => {
    expect(screenWords('nothing', { device: 'iPhone' }).body).toBe(
      'Check that it’s running and this iPhone is on the same Wi-Fi, then look again.',
    )
  })
  it('not allowed names the switch, and the Murmur it would open when there is one', () => {
    expect(screenWords('not-allowed', { device: 'iPhone' }).body).toBe(
      'To look for your Murmur, turn on Local Network for Murmur in Settings.',
    )
    expect(screenWords('not-allowed', { device: 'iPhone', server: umbrel }).body).toBe(
      'To open the Murmur on your Umbrel, turn on Local Network for Murmur in Settings.',
    )
    expect(screenWords('not-allowed', { device: 'iPhone', server: studio }).body).toBe(
      'To open your Murmur at studio.local:3000, turn on Local Network for Murmur in Settings.',
    )
  })
  it('can’t reach names where it is, and what to check there', () => {
    expect(screenWords('cant-reach', { device: 'iPhone', server: umbrel }).body).toBe(
      'umbrel.local isn’t answering. Check that your Umbrel is on and this iPhone is on the same Wi-Fi, then try again.',
    )
    expect(screenWords('cant-reach', { device: 'iPad', server: studio }).body).toBe(
      'studio.local:3000 isn’t answering. Check that Murmur is running there and this iPad is online, then try again.',
    )
  })
  it('this device’s Murmur is the device’s own, on its screen and on the row in Settings that leads there', () => {
    expect(screenWords('this-device', { device: 'iPad', server: umbrel }).title).toBe('This iPad’s Murmur')
    expect(screenWords('this-device', { server: umbrel }).title).toBe('This device’s Murmur')
    expect(thisDeviceTitle('iPhone')).toBe('This iPhone’s Murmur')
  })
  it('on Android, not allowed names Nearby devices, Android’s word for it', () => {
    for (const device of ['phone', 'tablet'] as const) {
      expect(screenWords('not-allowed', { device }).body).toBe('To look for your Murmur, allow Nearby devices for Murmur in Settings.')
      expect(screenWords('not-allowed', { device, server: umbrel }).body).toBe('To open the Murmur on your Umbrel, allow Nearby devices for Murmur in Settings.')
    }
    expect(screenWords('not-allowed', { device: 'iPad', server: umbrel }).body).toBe('To open the Murmur on your Umbrel, turn on Local Network for Murmur in Settings.')
  })
  it('on Android, every screen names the device as a phone or a tablet', () => {
    expect(screenWords('looking', { device: 'phone' }).body).toBe('Checking your Wi-Fi for your Umbrel, or wherever your Murmur lives.')
    expect(screenWords('found', { device: 'phone', found: [umbrel] }).body).toBe('Open it to talk to your agents from this phone.')
    expect(screenWords('found', { device: 'tablet', found: [umbrel, studio] }).body).toBe('This tablet found 2 on your Wi-Fi.')
    expect(screenWords('nothing', { device: 'tablet' }).body).toBe('Check that it’s running and this tablet is on the same Wi-Fi, then look again.')
    expect(screenWords('cant-reach', { device: 'phone', server: umbrel }).body).toBe(
      'umbrel.local isn’t answering. Check that your Umbrel is on and this phone is on the same Wi-Fi, then try again.',
    )
    expect(screenWords('changed', { device: 'phone', server: umbrel }).body).toBe(
      'umbrel.local answered, but not as the Umbrel this phone knows. If you reset its certificate, connect to it again.',
    )
    expect(screenWords('this-device', { device: 'tablet', server: umbrel })).toEqual({ title: 'This tablet’s Murmur', body: 'Where this tablet finds your agents.' })
    expect(currentWords('phone')).toBe('This phone opens this one now.')
    expect(forgetWords('tablet').body).toBe('This tablet will stop opening it. Your agents and chats stay where they are.')
  })
  it('a Mac may be on a cable: it’s on a network, not Wi-Fi', () => {
    expect(screenWords('looking', { device: 'Mac' }).body).toBe('Checking your network for your Umbrel, or wherever your Murmur lives.')
  })
})

describe('a Murmur, in the person’s words', () => {
  it('is “On your Umbrel” with where under it', () => {
    expect(murmurWords(umbrel)).toEqual({ title: 'On your Umbrel', detail: 'umbrel.local' })
  })
  it('is just where it is anywhere else', () => {
    expect(murmurWords(studio)).toEqual({ title: 'studio.local:3000' })
  })

  it('goes by where it is among several Umbrels, when none is “yours” yet', () => {
    const home = { host: 'umbrel-home.local', where: 'umbrel' as const }
    expect(choiceWords(umbrel, [umbrel, studio])).toEqual({ title: 'On your Umbrel', detail: 'umbrel.local' })
    expect(choiceWords(umbrel, [umbrel, home, studio])).toEqual({ title: 'umbrel.local', detail: 'An Umbrel' })
    expect(choiceWords(studio, [umbrel, home, studio])).toEqual({ title: 'studio.local:3000' })
    expect(openWords(home, [umbrel, home])).toBe('Open the Murmur on umbrel-home.local')
    expect(openWords(umbrel, [umbrel, studio])).toBe('Open the Murmur on your Umbrel')
  })
  it('says who it’ll ask to sign in to', () => {
    expect(signInWords(umbrel)).toBe('You’ll sign in to your Umbrel next.')
    expect(signInWords(studio)).toBe('You’ll sign in next.')
  })
  it('names its Open button where there are several', () => {
    expect(openWords(umbrel)).toBe('Open the Murmur on your Umbrel')
    expect(openWords(studio)).toBe('Open your Murmur at studio.local:3000')
  })
  it('says so when it’s the one in use', () => {
    expect(currentWords('iPhone')).toBe('This iPhone opens this one now.')
  })
})

describe('why an address didn’t work', () => {
  it('says what happened and what to do', () => {
    expect(addressProblem('unreachable', 'iPhone')).toBe(
      'Couldn’t reach that address. Check that Murmur is running and the address is right.',
    )
    expect(addressProblem('not-murmur', 'iPhone')).toBe(
      'That doesn’t look like Murmur. Use the address you open Murmur at in a browser.',
    )
    expect(addressProblem('invalid', 'iPhone')).toBe(
      'That doesn’t look like an address. It’s usually something like umbrel.local:18793.',
    )
  })
  it('a Hermes typed in by mistake hears what the app opens, on this device', () => {
    expect(addressProblem('hermes', 'iPad')).toBe(
      'That’s Hermes itself. Murmur for iPad opens Murmur, which talks to Hermes for you. Murmur can be installed beside your Hermes.',
    )
  })
  it('has something to say whatever went wrong', () => {
    expect(addressProblem(undefined, 'iPhone')).toBe('Something went wrong. Try again.')
  })
  it('on Android, names the app and the permission as Android does', () => {
    expect(addressProblem('hermes', 'phone')).toBe(
      'That’s Hermes itself. Murmur for Android opens Murmur, which talks to Hermes for you. Murmur can be installed beside your Hermes.',
    )
    expect(addressProblem('local-network-denied', 'tablet')).toBe(
      'Murmur isn’t allowed on your network. Allow Nearby devices for Murmur in Settings, then try again.',
    )
    expect(addressProblem('local-network-denied', 'iPhone')).toBe(
      'Murmur isn’t allowed on your network. Turn on Local Network for Murmur in Settings, then try again.',
    )
  })
})

describe('why a found Murmur didn’t open', () => {
  it('names the Umbrel when that’s where it is', () => {
    expect(openProblem('unreachable', umbrel)).toBe('It stopped answering. Check that your Umbrel is on, then try again.')
    expect(openProblem('unreachable', studio)).toBe('It stopped answering. Check that it’s running, then try again.')
  })
  it('not allowed on the network says how to allow it, on the device it’s on', () => {
    expect(openProblem('local-network-denied', umbrel, 'iPhone')).toBe(
      'Murmur isn’t allowed on your network. Turn on Local Network for Murmur in Settings, then try again.',
    )
    expect(openProblem('local-network-denied', umbrel, 'phone')).toBe(
      'Murmur isn’t allowed on your network. Allow Nearby devices for Murmur in Settings, then try again.',
    )
  })
  it('otherwise asks for another try', () => {
    expect(openProblem(undefined, umbrel)).toBe('Couldn’t open it. Try again.')
  })
})

describe('a Murmur a code led to', () => {
  it('goes by what’s true of it, never by an address it doesn’t have', () => {
    expect(murmurWords(coded)).toEqual({ title: 'Your Murmur', detail: 'Wherever you are' })
    expect(openWords(coded)).toBe('Open your Murmur')
    expect(screenWords('cant-reach', { device: 'iPhone', server: coded }).body).toBe('Check that it’s running and this iPhone is online, then try again.')
    for (const words of [...Object.values(murmurWords(coded)), openWords(coded), openProblem('unreachable', coded)]) expect(words).not.toMatch(/c3c3|anywhere:/)
  })
  it('says what a code is good for when one isn’t taken', () => {
    expect(addressProblem('code', 'iPhone')).toBe('That code didn’t work. A code works once, for ten minutes. Get a new one in Murmur’s Settings, under Anywhere.')
    expect(screenWords('address', { device: 'iPhone' }).body).toBe('The one you open Murmur at in a browser, or a code from its Settings.')
  })
})

describe('a code for another Murmur, with one chosen already', () => {
  it('asks, naming the device and the Murmur it would stop opening', () => {
    expect(screenWords('switch', { device: 'iPhone', server: umbrel })).toEqual({
      title: 'Switch to a different Murmur?',
      body: 'This code is for another Murmur. This iPhone would stop opening the Murmur on your Umbrel.',
    })
    expect(screenWords('switch', { device: 'phone', server: studio }).body).toBe(
      'This code is for another Murmur. This phone would stop opening your Murmur at studio.local:3000.',
    )
    expect(screenWords('switch', { device: 'iPad', server: coded }).body).toBe(
      'This code is for another Murmur. This iPad would stop opening your Murmur.',
    )
    expect(screenWords('switch', { device: 'tablet', server: umbrel }).body).toBe(
      'This code is for another Murmur. This tablet would stop opening the Murmur on your Umbrel.',
    )
  })
  it('names the device as the app says, and still reads with nothing to go on', () => {
    expect(screenWords('switch', { server: umbrel }).body).toBe(
      'This code is for another Murmur. This device would stop opening the Murmur on your Umbrel.',
    )
    expect(screenWords('switch', { device: 'iPhone', server: null }).body).toBe(
      'This code is for another Murmur. This iPhone would stop opening the one it opens now.',
    )
  })
  it('has keeping as the answer, and switching as the other one', () => {
    expect(switchWords).toEqual({ keep: 'Keep my Murmur', other: 'Switch to the other one' })
  })
})

describe('meeting Murmur', () => {
  it('says what Murmur is for, and the one thing to do', () => {
    expect(welcomeWords).toEqual({ line: 'Your agents, in your pocket.', action: 'Find my Murmur' })
  })
})

describe('scanning a code', () => {
  it('is offered as a code to scan', () => {
    expect(scanWords.offer).toBe('Scan a code')
  })
  it('says what to point at, and where to find it', () => {
    expect(screenWords('scan', { device: 'iPhone' })).toEqual({ title: 'Scan the code', body: 'It’s in Murmur’s Settings, under Anywhere, then Add a phone.' })
  })
  it('says what’s happening once a code is caught, in place, never the code itself', () => {
    expect(scanWords.connecting).toBe('Connecting to your Murmur…')
    expect(scanWords.joined).toBe('Connected')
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
    const screens: Screen[] = ['looking', 'found', 'nothing', 'not-allowed', 'address', 'cant-reach', 'changed', 'this-device', 'switch', 'scan', 'camera-denied', 'camera-unavailable']
    const problems: (Problem | undefined)[] = ['invalid', 'unreachable', 'not-murmur', 'hermes', 'local-network-denied', 'code', undefined]
    return [
      ...screens.flatMap((s) => [umbrel, studio, coded, null].flatMap((server) => Object.values(screenWords(s, { device: 'iPhone', found: [umbrel, studio], server })))),
      ...screens.flatMap((s) => Object.values(screenWords(s, { found: [umbrel] }))),
      ...screens.flatMap((s) => [umbrel, studio, coded, null].flatMap((server) => Object.values(screenWords(s, { device: 'phone', found: [umbrel, studio], server })))),
      ...problems.flatMap((p) => [addressProblem(p, 'tablet'), openProblem(p, umbrel, 'phone')]),
      ...problems.flatMap((p) => [addressProblem(p, 'iPhone'), openProblem(p, umbrel), openProblem(p, studio)]),
      ...Object.values(forgetWords('iPhone')),
      signInWords(umbrel),
      currentWords('iPhone'),
      anywhereWords,
      ...Object.values(murmurWords(coded)),
      ...Object.values(switchWords),
      ...Object.values(welcomeWords),
      ...Object.values(scanWords),
    ]
  }
  it('never name the machinery', () => {
    for (const words of said()) expect(words).not.toMatch(/\b(server|host|port|proxy|relay|LAN|session|token|URL)\b/i)
  })
  it('never shout', () => {
    for (const words of said()) expect(words).not.toMatch(/!/)
  })
})
