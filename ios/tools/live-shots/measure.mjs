// Check the ink in a full-resolution simctl picture, independently of the layout that produced it.
// These phones all have three pixels to the point. Use the PNG reader already in the test suite.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import bundle from 'playwright-core/lib/utilsBundle'

const { PNG } = bundle
const scale = 3

// Bounding boxes are half open, so an odd number of pixels has its centre on a half pixel.
function box() {
  return { left: Infinity, right: 0, top: Infinity, bottom: 0, count: 0 }
}

function include(b, x, y) {
  b.left = Math.min(b.left, x)
  b.right = Math.max(b.right, x + 1)
  b.top = Math.min(b.top, y)
  b.bottom = Math.max(b.bottom, y + 1)
  b.count++
}

const cx = (b) => (b.left + b.right) / 2
const cy = (b) => (b.top + b.bottom) / 2

// Flood each four-connected patch once. Keep the two ends of every row so we can
// look inside the pill without admitting any of the wallpaper around the corners.
function patches(width, height, matches) {
  const mask = new Uint8Array(width * height)
  for (let i = 0; i < mask.length; i++) mask[i] = matches(i)
  const found = []
  const stack = []
  function add(i) {
    if (!mask[i]) return
    mask[i] = 0
    stack.push(i)
  }
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue
    const b = box()
    const rows = new Map()
    add(i)
    while (stack.length) {
      const p = stack.pop()
      const x = p % width
      const y = Math.floor(p / width)
      include(b, x, y)
      if (!rows.has(y)) rows.set(y, box())
      include(rows.get(y), x, y)
      if (x) add(p - 1)
      if (x + 1 < width) add(p + 1)
      add(p - width)
      add(p + width)
    }
    if (b.count >= 100) found.push({ ...b, rows })
  }
  return found.sort((a, b) => b.count - a.count)
}

function bodies(image, island, asleep) {
  const { width, data } = image
  const w = island.right - island.left
  const h = island.bottom - island.top
  const ink = new Uint8Array(w * h)
  let peak = 0
  for (const [y, row] of island.rows) {
    for (let x = row.left; x < row.right; x++) {
      const i = (y * width + x) * 4
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2]
      // The second app is green. The sleeping Buddy and moon are grey.
      if (asleep ? Math.max(r, g, b) - Math.min(r, g, b) < 45 : b >= r && b > g + 20 && Math.min(r, g) <= b * 0.65) {
        const value = Math.max(r, g, b)
        ink[(y - island.top) * w + x - island.left] = value
        peak = Math.max(peak, value)
      }
    }
  }
  if (peak < 45) return
  const body = patches(w, h, (i) => ink[i] >= peak / 2).find(
    (b) => b.right - b.left <= 160 && b.bottom - b.top <= 180 && b.bottom - b.top >= 32,
  )
  if (!body || body.count < 500) return
  return {
    left: body.left + island.left,
    right: body.right + island.left,
    top: body.top + island.top,
    bottom: body.bottom + island.top,
  }
}

// Use the ink itself to distinguish the trailing marks. A phase name alone can't tell us
// whether the previous mark has already gone away.
export function identify({ width, data }, glyph) {
  let peak = 0
  let amber = 0
  for (let y = glyph.top; y < glyph.bottom; y++) {
    for (let x = glyph.left; x < glyph.right; x++) {
      const i = (width * y + x) * 4
      peak = Math.max(peak, data[i], data[i + 1], data[i + 2])
      if (data[i] > 160 && data[i] > data[i + 2] * 1.5) amber++
    }
  }
  const w = glyph.right - glyph.left
  const h = glyph.bottom - glyph.top
  if (amber > 80 && w < 60) return 'hand'
  if (peak <= 105 && w < 60) return 'moon'
  if (w >= 60 && w > h * 1.6) return 'time'
  if (w > h * 1.05) return 'check'
  return 'mic'
}

// Compare the same surface twice, tolerating a ticking clock and a few moving pixels in the face.
// Keep the second frame. A screenshot during a crossfade or the spring into place isn't a measurement.
export function settled(first, second, surface) {
  if (first.width !== second.width || first.height !== second.height) return false
  const step = 6
  const { width, height } = first
  // Compare the card, excluding the live system clock and the home indicator.
  const start = surface === 'lock' ? Math.max(0, height - 1050) : 0
  const end = surface === 'lock' ? height - (height >= 1050 ? 140 : 0) : Math.min(height, 630)
  let changed = 0
  for (let y = start; y < end; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 4
      if (Math.abs(first.data[i] - second.data[i]) > 45 || Math.abs(first.data[i + 2] - second.data[i + 2]) > 45) changed++
    }
  }
  return changed <= (surface === 'compact' || surface === 'minimal' ? 65 : 180)
}

export function read(file) {
  return PNG.sync.read(readFileSync(file))
}

export function measure(image, surface, state) {
  const { width, height, data } = image
  const islands = patches(width, Math.floor(height * 0.4), (p) => {
    const i = p * 4
    return Math.max(data[i], data[i + 1], data[i + 2]) <= 10
  }).filter((b) => b.count >= 2000 && b.left && b.top && b.right < width)
  const asleep = ['lost', 'waiting', 'cancel', 'legacy-wait'].includes(state)
  const minimal = surface === 'minimal'
  const compact = surface === 'compact'
  for (const island of islands) {
    const w = island.right - island.left
    const h = island.bottom - island.top
    if (minimal && (w > 160 || h > 160)) continue
    if (compact && Math.max(w, h) < 180) continue
    if (surface === 'expanded' && (w < 550 || h < 180)) continue
    const buddy = bodies(image, island, asleep)
    if (!buddy) continue
    const vertical = h > w
    const elements = { buddy }
    const ink = box()
    const bands = new Map()
    for (const [y, row] of island.rows) {
      for (let x = row.left; x < row.right; x++) {
        const i = (y * width + x) * 4
        const v = Math.max(data[i], data[i + 1], data[i + 2])
        if (v < (['lost', 'telling', 'unreachable', 'due'].includes(state) ? 50 : 110)) continue
        if (!compact) {
          include(ink, x, y)
          continue
        }
        // Ignore the whole leading region, including the highlight and the speaking ring.
        if (vertical ? y < buddy.bottom + 4 : Math.abs(x - cx(buddy)) < w / 2) continue
        const axis = vertical ? y : x
        if (!bands.has(axis)) bands.set(axis, box())
        include(bands.get(axis), x, y)
      }
    }
    if (compact) {
      const muted = state.includes('muted') && state !== 'muted-ended'
      const groups = []
      let last = -Infinity
      for (const index of [...bands.keys()].sort((a, b) => a - b)) {
        if (!groups.length || ((vertical || muted) && index - last > (vertical ? 2 : 5) * scale)) groups.push(box())
        const part = bands.get(index)
        const b = groups.at(-1)
        include(b, part.left, part.top)
        include(b, part.right - 1, part.bottom - 1)
        b.count += part.count - 2
        last = index
      }
      const glyphs = groups.filter((g) => g.count >= 15)
      if (glyphs.length !== (muted ? 2 : 1)) throw new Error('Unexpected glyphs: ' + JSON.stringify(glyphs))
      if (!vertical && glyphs.length === 2 && cx(buddy) > cx(island)) glyphs.reverse()
      if (glyphs.length === 2) {
        if (identify(image, glyphs[0]) !== 'mic') throw new Error('Unexpected microphone')
        elements.mic = glyphs[0]
      }
      const symbol = ['asking', 'answer', 'open', 'long', 'legacy', 'private'].includes(state)
        ? 'hand'
        : { lost: 'moon', due: 'moon', telling: 'moon', unreachable: 'moon', done: 'check' }[state] || 'time'
      const actual = identify(image, glyphs.at(-1))
      if (actual !== symbol) throw new Error('Expected ' + symbol + ', saw ' + actual)
      elements[actual] = glyphs.at(-1)
    } else if (!minimal && ink.count) elements.content = ink
    const offsets = Object.fromEntries(
      Object.entries(elements).map(([key, b]) => [
        key,
        { dx: (cx(b) - cx(island)) / scale, dy: (cy(b) - cy(island)) / scale },
      ]),
    )
    // A horizontal compact island deliberately places its two ends on opposite sides of the camera.
    const failed = (minimal || (compact && vertical)) && Object.values(offsets).some(({ dx }) => Math.abs(dx) > 0.5)
    const top = (buddy.top - island.top) / scale
    const bottom = (island.bottom - Object.values(elements).at(-1).bottom) / scale
    return { island, elements, offsets, top, bottom, failed, vertical }
  }
  throw new Error('No ' + surface + ' island with a Buddy')
}

function crop(image, { island, elements }) {
  const x0 = island.left - 6
  const y0 = island.top - 6
  const width = (island.right + 6 - x0) * 6
  const height = (island.bottom + 6 - y0) * 6
  const out = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = ((y0 + Math.floor(y / 6)) * image.width + x0 + Math.floor(x / 6)) * 4
      out.data.writeUInt32BE(image.data.readUInt32BE(i), (y * width + x) * 4)
    }
  }
  function line(x, top, bottom, colour) {
    for (let y = top; y < bottom; y++) out.data.writeUInt32BE(colour, (y * width + x) * 4)
  }
  line(width / 2, 0, height, 0xff3030ff)
  for (let x = 0; x < width; x++) line(x, height / 2, height / 2 + 1, 0xff3030ff)
  for (const [name, b] of Object.entries(elements)) {
    const colour = name === 'buddy' ? 0x00ffffff : name === 'mic' ? 0xffc800ff : 0x00ff00ff
    const top = (b.top - y0) * 6
    const bottom = (b.bottom - y0) * 6
    line((cx(b) - x0) * 6, top, bottom, colour)
    for (let x = (b.left - x0) * 6; x < (b.right - x0) * 6; x++) {
      line(x, top, top + 1, colour)
      line(x, bottom - 1, bottom, colour)
    }
  }
  return PNG.sync.write(out)
}

// A full-width fill gives the expanded region 342 points, with a 16 point
// system inset. Wider housings reserve the rest for system use on the trailing side.
function region(island) {
  return island.left + Math.min(island.right - island.left, 374 * scale) / 2
}

// On rows of two answers (or one centred Cancel), measure both outside edges
// through the middle of the capsules. Optical tilt in a Buddy cannot move this mark.
export function rowOffset(image, island) {
  const y = island.bottom - (12 + 22) * scale
  const row = island.rows.get(y)
  if (!row) return
  const ink = box()
  for (let x = row.left; x < row.right; x++) {
    const i = 4 * (y * image.width + x)
    if (Math.max(image.data[i], image.data[i + 1], image.data[i + 2]) >= 30) include(ink, x, y)
  }
  if (ink.count < 270 * scale) return
  return (cx(ink) - region(island)) / scale
}

// Compare each lower corner to its own upper corner. A label and both
// horizontal ends can survive even when the island has cut the bottom off.
export function outlines(image, island, count) {
  const { left, right, bottom } = island
  const top = Math.max(island.top, bottom - 250)
  const width = right - left
  const parts = patches(width, bottom - top, p => {
    const x = left + p % width
    const y = top + Math.floor(p / width)
    const row = island.rows.get(y)
    if (!row || x <= row.left || x >= row.right - 1) return false
    const i = 4 * (y * image.width + x)
    return Math.max(image.data[i], image.data[i + 1], image.data[i + 2]) >= 30
  }).filter(b => b.right - b.left > 300 && b.bottom - b.top > 90)
  if (parts.length !== count) throw new Error('Missing action outline')
  return parts.map(b => {
    const height = b.bottom - b.top
    if (Math.abs(height - 44 * scale) > 2) throw new Error('Clipped action height ' + height + 'px')
    let loss = 0
    // Ignore the antialiased tips. Compare with a one-pixel tolerance in y.
    for (let dy = 4; dy < height / 2; dy++) {
      const upper = b.rows.get(b.top + dy - 1)
      const lower = b.rows.get(b.bottom - dy - 1)
      loss = Math.max(loss, lower.left - upper.left, upper.right - lower.right)
    }
    if (loss > 2) throw new Error('Clipped action corner ' + loss + 'px')
    return { height, loss, inset: (bottom - top - b.bottom) / scale }
  })
}

function allowButton({ width, height, data }) {
  return patches(width, height, (p) => {
    const i = p * 4
    return data[i] > 210 && data[i + 1] > 125 && data[i + 1] < 220 && data[i + 2] < 130
  }).find((b) => b.right - b.left >= 300 && Math.abs(b.bottom - b.top - 132) <= 10)
}

// The press films use the centred Pro only. Refuse to tap if the expected control isn't there.
export function answerPoint(image, deny) {
  const button = allowButton(image)
  if (!button || cx(button) <= image.width / 2) throw new Error('No Allow button')
  return { x: (deny ? image.width - cx(button) : cx(button)) / scale, y: cy(button) / scale }
}

function buttons(image, island, muted) {
  const { width, height, data } = image
  const y0 = island ? island.top : Math.floor(height * 0.28)
  const y1 = island ? island.bottom : height
  const x0 = island ? island.left : 0
  const right = island ? island.right : width
  const w = right - x0
  const circle = patches(w, y1 - y0, (p) => {
    const i = 4 * ((y0 + Math.floor(p / w)) * width + x0 + (p % w))
    return data[i] > 190 && data[i + 1] < 115 && data[i + 2] < 115
  }).find((b) => Math.abs(b.right - b.left - 132) <= 4 && Math.abs(b.bottom - b.top - 132) <= 4)
  if (!circle) throw new Error('No End circle')
  const x = x0 + cx(circle)
  const y = y0 + cy(circle)
  // Find the white mic (or the white circle when muted) independently of End.
  const mic = box()
  for (let row = Math.round(y) - 78; row < Math.round(y) + 78; row++) {
    for (let col = Math.round(x) - 232; col < Math.round(x) - 78; col++) {
      const i = 4 * (row * width + col)
      if (Math.min(data[i], data[i + 1], data[i + 2]) > 205) include(mic, col, row)
    }
  }
  if (mic.count < 500 || (mic.count > 8000) !== muted) throw new Error('No matching Mute circle')
  const gap = (x - cx(mic)) / scale
  if (Math.abs(gap - 52) > 1 || Math.abs(cy(mic) - y) > 4) throw new Error('Mute moved relative to End')
  // At lock the whole panel rises when it grows. Find its top seam above the controls.
  let top = island?.top
  if (!island) {
    let peak = -1
    for (let row = Math.floor(y) - 160; row < y - 69; row++) {
      let score = 0
      for (let col = Math.floor(width * 0.2); col < width * 0.8; col += 3) {
        const i = 4 * (row * width + col)
        score += Math.abs(data[i] - data[i - 4 * width]) + Math.abs(data[i + 2] - data[i + 2 - 4 * width])
      }
      if (score > peak) { peak = score; top = row }
    }
  }
  const start = island?.left ?? 0
  return { endX: (x - start) / scale, endY: (y - top) / scale, muteX: (cx(mic) - start) / scale, muteY: (cy(mic) - top) / scale }
}

const positions = new Map()
export function checkPosition(key, position) {
  const first = positions.get(key)
  if (!first) positions.set(key, position)
  return !first || Object.keys(first).every((name) => Math.abs(position[name] - first[name]) <= 1)
}

// The wallpaper, and even another phase of this same call, can be quite still.
// Read the visible sample locally. Keep only the test result, never the words.
function lettering(image, island) {
  const left = island?.left ?? 0
  const top = island?.top ?? Math.max(0, image.height - 1200)
  const width = (island?.right ?? image.width) - left
  const height = (island?.bottom ?? image.height - 110) - top
  const crop = new PNG({ width, height })
  const pixel = (p) => ((top + Math.floor(p / width)) * image.width + left + p % width) * 4
  const { data } = image
  // Both sorts of capsule need the same black lettering on white as the header.
  const light = patches(width, height, (p) => {
    const i = pixel(p)
    return data[i] >= 165 && data[i + 1] >= 130
  }).filter((b) => b.right - b.left > 165 && b.bottom - b.top > 85 && b.bottom - b.top < 142)
  for (let p = 0; p < width * height; p++) {
    const i = pixel(p)
    const y = Math.floor(p / width)
    const x = p % width
    const inside = light.some((b) => {
      const row = b.rows.get(y)
      return row && x >= row.left && x < row.right
    })
    const ink = inside ? data[i + 1] < 120 : Math.min(data[i], data[i + 1]) > 120
    crop.data.writeUInt32BE(ink ? 0x000000ff : 0xffffffff, p * 4)
  }
  const readText = (crop, mode = '11') => execFileSync(process.env.TESSERACT || 'tesseract', ['stdin', 'stdout', '--psm', mode], {
    input: PNG.sync.write(crop), stdio: ['pipe', 'pipe', 'ignore'], encoding: 'utf8', env: { ...process.env, OMP_THREAD_LIMIT: '1' },
  })
  let text = readText(crop)
  for (const b of light) {
    if (b.right - b.left > 260 || /open/i.test(text)) continue
    const button = new PNG({ width: b.right - b.left, height: b.bottom - b.top })
    PNG.bitblt(crop, button, b.left, b.top, button.width, button.height, 0, 0)
    text += ' ' + readText(button, '8')
  }
  return text
}

// Whether the system is still asking to allow Live Activities on this screen.
export function asksForLive(image) {
  return lettering(image).toLowerCase().replace(/[^a-z0-9]/g, '').includes('allowliveactivities')
}

export function expected(state, text, allow, fallback = false) {
  const words = text.toLowerCase().replace(/[^a-z0-9]/g, '')
  const has = (line) => words.includes(line)
  const asking = has('askingfirst')
  const sample = has('sampledrafts')
  const open = has('open')
  const wait = has('askingagainat')
  const cancel = has('cancel')
  const early = has('trynow')
  const telling = has('telling')
  const failed = has('couldntreach')
  // The system's own question about Live Activities can sit under a card that is otherwise right.
  if (has('allowliveactivities')) return false
  if (!['answer', 'question', 'muted-question'].includes(state) && allow) return false
  if (state !== 'waiting' && early) return false
  if (state !== 'waiting' && state !== 'cancel' && cancel) return false
  if (state !== 'telling' && state !== 'answering' && telling) return false
  if (state !== 'unreachable' && state !== 'failed-call' && failed) return false
  switch (state) {
    case 'waiting': return wait && cancel && early
    case 'cancel': return wait && cancel
    case 'legacy-wait': return wait && open
    case 'due': return has('askingagain') && !wait && !open
    case 'answer': return asking && sample && !has('january') && (fallback ? !allow && open : allow && has('dontallow'))
    case 'question':
    case 'muted-question': return sample && !has('january') && (fallback ? !allow && open : allow && has('dontallow'))
    case 'legacy': return asking && sample && open
    case 'legacy-call': return sample && open
    case 'long':
    case 'long-call': return sample && open && has('january')
    case 'open':
    case 'open-call': return has('delete214') && open
    case 'private':
    case 'private-call': return has('murmur') && asking && open && !sample
    case 'asking': return asking && open && !sample && !has('delete214') && !has('murmur')
    case 'working': return has('isworking') && !has('searching')
    case 'done': return has('isdone')
    case 'lost': return has('openmurmurtocheck')
    case 'doing': return has('searchingtheweb')
    case 'step': return has('searchingtheweb') && !asking
    case 'telling':
    case 'answering': return telling
    case 'unreachable':
    case 'failed-call': return failed && open
    case 'ended':
    case 'muted-ended': return has('callended')
    case 'hearing': return has('whattime') && !has('train')
    case 'heard': return has('whattime') && has('train')
    case 'next': return has('arrives')
    case 'phrase': return has('thetrain') && !has('arrives')
    case 'private-phrase': return has('murmur') && has('speaking') && !has('thetrain')
    default: return state.startsWith('muted') ? has('muted') : has(state)
  }
}

function controls(file, surface, state, image, island, fallback) {
  if (surface !== 'expanded' && surface !== 'lock') return true
  const allow = !!allowButton(image)
  if (!expected(state, lettering(image, island), allow, fallback)) {
    throw new Error('Missing or wrong card for ' + state)
  }
  if (island && (allow || state === 'waiting' || state === 'cancel')) {
    const edges = outlines(image, island, state === 'cancel' ? 1 : 2)
    console.log(basename(file), 'outlines', JSON.stringify(edges))
  }
  if (!basename(file).startsWith('call-') || state.endsWith('ended')) return true
  const position = buttons(image, island, state.startsWith('muted'))
  const key = file.replace('call-' + state + '-', 'call-')
  const right = island ? (region(island) + 171 * scale - island.left) / scale - position.endX - 22 : 6
  const ok = checkPosition(key, position) && Math.abs(right - 6) <= 1
  console.log(basename(file), 'pt', ...Object.entries(position).map(([k, v]) => k + '=' + v.toFixed(2)), ok ? '' : 'FAIL')
  return ok
}

export function inspect(file, surface, state, image = read(file), fallback = false) {
  if (surface === 'lock') return controls(file, surface, state, image, undefined, fallback)
  const result = measure(image, surface, state)
  const { island, offsets, top, bottom, failed, vertical } = result
  const points = Object.entries(offsets).map(
    ([name, { dx, dy }]) => name + ' dx=' + dx.toFixed(2) + ' dy=' + dy.toFixed(2),
  )
  console.log(
    basename(file),
    'pt',
    ...points,
    'top=' + top.toFixed(2),
    'bottom=' + bottom.toFixed(2),
    'island=' + [island.left, island.top, island.right, island.bottom].join(','),
    failed ? 'FAIL' : '',
  )
  if (vertical && surface === 'compact') {
    const directory = join(dirname(file), 'centres')
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, basename(file, '.png') + '-x6.png'), crop(image, result))
  }
  let balanced = true
  if (surface === 'expanded') {
    const call = basename(file).startsWith('call-')
    const inset = ((cx(result.elements.buddy) - region(island)) / scale) + 171 - (call ? 22 : 23)
    const row = rowOffset(image, island)
    console.log(basename(file), 'inset=' + inset.toFixed(2), row == null ? '' : 'row=' + row.toFixed(2))
    balanced = Math.abs(inset - 6) <= 3 && (row == null || Math.abs(row) <= 1)
    if (!balanced) console.error(file, 'FAIL expanded margin')
  }
  return controls(file, surface, state, image, island, fallback) && !failed && balanced
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fallback = process.argv.includes('--fallback')
  for (const file of process.argv.slice(2).filter(value => value !== '--fallback')) {
    const match = basename(file).match(/^(?:call|work)-(.+)-(compact|minimal|expanded|lock)-\w+-(?:light|dark)\.png$/)
    if (!match) {
      console.error(file, 'Expected a named sample')
      process.exitCode = 1
      continue
    }
    try {
      if (!inspect(file, match[2], match[1], undefined, fallback)) process.exitCode = 1
    } catch (error) {
      console.error(file, error.message)
      process.exitCode = 1
    }
  }
}
