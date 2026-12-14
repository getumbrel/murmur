// Check the parts of a shoot that don't need a device.
import { createDecipheriv } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { helperNeeded, input } from './input.mjs'
import { duoDisplay, loadAverage, phone, waitForCards } from './phone.mjs'
import { states, update } from './samples.mjs'

test('read just the first load on a Mac and stop if the format changes', () => {
  assert.equal(loadAverage(' 2:29 up 62 days, 5 users, load averages: 400.01 19.30 16.10'), 400.01)
  assert.equal(loadAverage('load averages: 400.00 498.00 501.00'), 400)
  assert.throws(() => loadAverage('no reading'))
})

test('reject an ordinary device name before looking for a phone', () => {
  for (const name of ['booted', 'iPhone 18 Pro', 'di-../other']) assert.throws(() => phone(name, 'pro', '.'))
})

test('the 16e checks for both layouts on its own simulator', async () => {
  await waitForCards('ours', (...args) => {
    assert.deepEqual(args.slice(0, 4), ['spawn', 'ours', 'log', 'show'])
    assert.match(args.at(-1), /com\.umbrel\.murmur\.live/)
    return 'query returned 0 widget descriptors, 0 controls, 2 activities'
  })
})

test('only shut down and remove the copy we made, even if another phone has its name', (t) => {
  const folder = mkdtempSync(tmpdir() + '/di-kit-')
  t.after(() => rmSync(folder, { recursive: true }))
  const name = 'di-kit-copy'
  const devices = []
  const changes = []
  const copy = phone(name, 'duo', folder, (...args) => {
    if (args[0] === 'list') return JSON.stringify({ devices: { iOS: devices } })
    if (args[0] === 'clone') return 'ours'
    changes.push(args)
  })
  assert.equal(copy.create(), 'ours')
  devices.push({ name, udid: 'another', state: 'Booted' })
  assert.throws(() => copy.stop(true))
  devices.push({ name, udid: 'ours', state: 'Booted' })
  assert.throws(() => copy.stop(true))
  devices.shift()
  assert.throws(() => copy.create())
  copy.stop(true)
  assert.deepEqual(changes, [
    ['shutdown', 'ours'],
    ['delete', 'ours'],
  ])
})

test('work carries one word, lost touch is a real stale date and done stays up for its picture', () => {
  for (const state of ['working', 'asking', 'done', 'lost']) {
    const {
      payload: { aps },
    } = update(state, 'Hermes')
    assert.equal(aps.event, 'update')
    assert.deepEqual(aps['content-state'], { state: state === 'lost' ? 'working' : state })
    assert.equal(aps['stale-date'] < Date.now() / 1000, state === 'lost')
  }
  assert.throws(() => update('other'))
})

test('a call has a local sample for each pose and for mute', () => {
  for (const state of ['connecting', 'listening', 'thinking', 'speaking', 'muted', 'ended'])
    assert.deepEqual(update(state, 'Hermes'), { sample: 'call', state, name: 'Hermes' })
})

test('the microphone can be checked over every call pose', () => {
  for (const state of ['connecting', 'thinking', 'speaking', 'ended']) {
    assert.deepEqual(update('muted-' + state, 'Hermes'), { sample: 'call', state, muted: true, name: 'Hermes' })
  }
})

test('the Duo can report both displays on', () => {
  const ports = [2007, 1398]
    .map((width) => 'Port:\nUUID: A-' + width + '\nDisplay class: 0\nPower state: On\nDefault width: ' + width)
    .join('\n')
  assert.equal(duoDisplay('folded', ports), 'A-1398')
  assert.equal(duoDisplay('unfolded', ports), 'A-2007')
  assert.throws(() => duoDisplay('folded', ''))
})

test('without a helper for touches, a gesture stops with one sentence naming the setting', async () => {
  const io = input('ours', '')
  await assert.rejects(io.send('tap', { x: 1, y: 1 }), (error) => {
    assert.equal(error.message, helperNeeded('Touching, pressing a button or folding the phone'))
    assert.match(error.message, /MURMUR_SIM_INPUT/)
    return true
  })
  io.close()
})

import { measure } from './measure.mjs'

test('measure the Buddy inside the glow and every glyph, in points, on the original pixels', () => {
  const width = 300
  const height = 800
  const data = Buffer.alloc(width * height * 4, 255)
  function paint(x, y, w, h, colour) {
    for (let row = y; row < y + h; row++) {
      for (let col = x; col < x + w; col++) data.writeUInt32BE(colour, (width * row + col) * 4)
    }
  }
  const image = { width, height, data }
  paint(95, 20, 110, 240, 0x000000ff)
  paint(108, 45, 78, 82, 0x201c60ff)
  paint(126, 60, 48, 56, 0x7060ffff)
  paint(136, 150, 25, 30, 0xddddffff)
  paint(117, 192, 66, 28, 0xddddffff)
  const result = measure(image, 'compact', 'muted')
  assert.equal(result.failed, false)
  assert.equal(result.offsets.buddy.dx, 0)
  assert.equal(result.offsets.mic.dx, -0.5)
  assert.equal(result.top, result.bottom)
  paint(111, 192, 6, 28, 0xddddffff)
  assert.equal(measure(image, 'compact', 'muted').failed, true)
  paint(95, 131, 110, 129, 0xffffffff)
  assert.equal(measure(image, 'minimal', 'listening').failed, false)
  paint(120, 60, 6, 56, 0x7060ffff)
  assert.equal(measure(image, 'minimal', 'listening').failed, true)
  data.fill(255)
  assert.throws(() => measure(image, 'minimal', 'listening'))
})

test('the whole command, a request to open, and both ways to wait', () => {
  const content = (state) => update(state).payload.aps['content-state']
  const detail = (state) => {
    const offer = content(state)
    const bytes = Buffer.from(offer.sealed, 'base64url')
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(Array.from({ length: 32 }, (_, i) => i)), bytes.subarray(0, 12))
    decipher.setAAD(Buffer.from('murmur-live-1 ' + offer.state))
    decipher.setAuthTag(bytes.subarray(-16))
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]))
  }
  assert.deepEqual(detail('answer').ask, update('question').ask)
  assert.equal(content('answer').q, update('question').q)
  assert.notEqual(content('answer').q, content('long').q)
  assert.deepEqual(detail('long').ask.answers, ['once', 'deny'])
  assert.equal(detail('long').ask.words.length, 90)
  assert.ok(detail('long').ask.words.split(' ').every((word) => word.length <= 40))
  assert.equal(detail('open').ask.answers, undefined)
  assert.equal(detail('waiting').wait.now, undefined)
  assert.equal(detail('waiting').wait.id.length, 22)
  assert.equal(detail('cancel').wait.now, false)
  assert.equal(content('cancel').state, 'waiting')
  assert.ok(content('cancel').until > Date.now() / 1000)
  assert.equal(content('legacy').rev, undefined)
  assert.equal(detail('legacy-wait').wait.id, undefined)
})

import { expected, outlines, checkPosition, identify, rowOffset, settled } from './measure.mjs'

test('an old amber hand is not a dim moon, and a changing frame is not a still', () => {
  const image = (color) => ({ width: 360, height: 720, data: Buffer.alloc(360 * 720 * 4, Buffer.from(color)) })
  const hand = image([255, 170, 25, 255])
  const moon = image([95, 95, 95, 255])
  const box = { left: 10, top: 10, right: 50, bottom: 59 }
  assert.equal(identify(hand, box), 'hand')
  assert.equal(identify(moon, box), 'moon')
  assert.equal(settled(hand, moon, 'expanded'), false)
  assert.equal(settled(hand, hand, 'lock'), true)
})


test('a moved button fails even when the other one stayed in place', () => {
  const home = { endX: 340, endY: 40, muteX: 288, muteY: 40 }
  assert.ok(checkPosition('lock', home))
  for (const key of Object.keys(home)) {
    assert.equal(checkPosition('lock', { ...home, [key]: home[key] + 2 }), false)
  }
  assert.ok(checkPosition('expanded', { ...home, muteY: 37 }))
})


test('an answer row is measured in the filled region even in a wider housing', () => {
  const width = 419 * 3
  const image = { width, data: Buffer.alloc(width * 4) }
  const island = { left: 0, right: width, bottom: 102, rows: new Map([[0, { left: 0, right: width }]]) }
  image.data.fill(50, 26 * 3 * 4, (374 - 26) * 3 * 4)
  assert.equal(rowOffset(image, island), 0)
  image.data.fill(0, 26 * 3 * 4, 30 * 3 * 4)
  assert.equal(rowOffset(image, island), 2)
})

test('a still wallpaper or the preceding call step cannot stand in for a card', () => {
  assert.equal(expected('legacy-wait', '11:23'), false)
  assert.equal(expected('step', 'Hermes 3:21 Thinking'), false)
  assert.equal(expected('failed-call', 'Hermes 3:21 Searching the web'), false)
  assert.equal(expected('step', 'Hermes 3:21 Searching the web'), true)
  assert.equal(expected('hearing', 'Hermes What time does the train leave'), false)
  assert.equal(expected('heard', 'Hermes What time'), false)
  assert.equal(expected('private-phrase', 'Murmur Speaking The train'), false)
})

test('a card with the system still asking about Live Activities under it is not kept', () => {
  const card = 'Hermes is working Plan the Lisbon trip 2:30 '
  assert.equal(expected('working', card), true)
  assert.equal(expected('working', card + 'Allow Live Activities from Murmur? Don’t Allow Allow'), false)
})

test('each kind of wait has its own visible actions', () => {
  const line = 'Asking again at 9:41 AM Hermes Plan the Lisbon trip '
  for (const [state, label] of [['waiting', 'Cancel Try now'], ['cancel', 'Cancel'], ['legacy-wait', 'Open']]) {
    assert.equal(expected(state, line), false)
    assert.equal(expected(state, line + label), true)
    assert.equal(expected('due', line + label), false)
  }
  assert.equal(expected('waiting', line + 'Try now'), false)
  assert.equal(expected('waiting', line + 'Cancel'), false)
  assert.equal(expected('cancel', line + 'Cancel Try now'), false)
  assert.equal(expected('legacy-wait', line + 'Cancel'), false)
  assert.equal(expected('due', 'Asking again Hermes Plan the Lisbon trip'), true)
})

test('both 44-point outlines must be present all the way round', () => {
  const width = 1080, height = 220
  const image = { width, data: Buffer.alloc(width * height * 4) }
  const rows = new Map(Array.from({ length: height }, (_, y) => [y, { left: 0, right: width }]))
  const island = { left: 0, right: width, top: 0, bottom: height, rows }
  for (let y = 20; y < 152; y++) {
    const inset = Math.round(66 - Math.sqrt(66 ** 2 - (y - 85.5) ** 2))
    for (const x of [30, 555]) image.data.fill(50, 4 * (width * y + x + inset), 4 * (width * y + x + 495 - inset))
  }
  assert.equal(outlines(image, island, 2).length, 2)
  image.data.fill(0, 4 * (width * 136 + 30), 4 * (width * 136 + 90))
  assert.throws(() => outlines(image, island, 2), /corner/)
  image.data.fill(0, 4 * width * 125)
  assert.throws(() => outlines(image, island, 2), /height/)
})

test('an older plain question is not proof of an actionable one', () => {
  const line = 'Hermes is asking first rm -r ./sample-drafts '
  assert.equal(expected('answer', line + 'Open', false), false)
  assert.equal(expected('answer', line + 'Open', false, true), true)
  assert.equal(expected('answer', line + 'Don’t allow Allow', true), true)
  assert.equal(expected('answer', line + 'Don’t allow Allow', true, true), false)
})
