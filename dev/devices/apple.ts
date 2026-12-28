// An iPhone, an iPad or an Apple Watch: one of Xcode's simulators, with no window open. Xcode's own programs open the
// app, take the pictures (simctl) and turn the device (devicectl). Touches, keys and the Duo's hinge come from
// apple/hand.m, and what the screen says from apple/words.swift.

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { ASLEEP, SCENERY } from './apple/asleep.ts'
import { Device, match, say, type Look, type Place, type Words } from './device.ts'
import type { Home } from './home.ts'
import { run, runLogged, until } from './sh.ts'

const APP = 'com.umbrel.murmur'

/** The devices with a short name. Any other goes by its own, as Xcode calls it: "iPhone 17e", "iPad mini (A17 Pro)". */
const KINDS: Record<string, string> = {
  iphone: 'iPhone 18 Pro',
  duo: 'iPhone Duo',
  ipad: 'iPad Pro 11-inch (M5)',
  watch: 'Apple Watch Series 12 (46mm)',
}

/** The newest Xcode here. GitHub's machines have several, and only the newest knows the newest devices. */
export function useNewestXcode() {
  const version = (name: string) => name.match(/^Xcode_([\d.]+)\.app$/)?.[1]
  const [newest] = readdirSync('/Applications')
    .filter(version)
    .sort((a, b) => version(b)!.localeCompare(version(a)!, undefined, { numeric: true }))
  if (newest) process.env.DEVELOPER_DIR ??= `/Applications/${newest}/Contents/Developer`
}

const simctl = (...args: string[]) => run('xcrun', ['simctl', ...args], { seconds: 300 })

/** Builds the app, the hand and the reader into `to`. */
export async function buildApple(to: string, logs: string) {
  mkdirSync(to, { recursive: true })
  const work = mkdtempSync(join(tmpdir(), 'murmur-ios-'))
  const clang = (sdk: string, oldest: string, links: string[]) =>
    run('xcrun', ['--sdk', sdk, 'clang', '-arch', 'arm64', oldest, '-O2', '-fobjc-arc', '-framework', 'CoreGraphics', '-framework', 'Foundation', ...links, 'dev/devices/apple/hand.m', '-o', join(to, `hand-${sdk}`)])
  await Promise.all([
    clang('iphonesimulator', '-mios-simulator-version-min=17.0', ['-framework', 'IOKit']),
    // The watch has IOKit too, but Xcode doesn't let on.
    clang('watchsimulator', '-mwatchos-simulator-version-min=11.0', ['-undefined', 'dynamic_lookup']),
    run('xcrun', ['swiftc', '-O', 'dev/devices/apple/words.swift', '-o', join(to, 'words')]),
  ])
  // Signed for the simulator alone, with no account: without that there's no app group, and so no notifications.
  const signing = ['CODE_SIGN_IDENTITY=-', 'CODE_SIGNING_ALLOWED=YES', 'CODE_SIGNING_REQUIRED=NO']
  await runLogged(join(logs, 'xcodebuild.log'), 'xcodebuild', [
    ...['-project', 'ios/Murmur.xcodeproj', '-scheme', 'Murmur', '-configuration', 'Debug', '-destination', 'generic/platform=iOS Simulator'],
    ...['-derivedDataPath', work, '-skipMacroValidation', 'ARCHS=arm64', ...signing, 'COMPILER_INDEX_STORE_ENABLE=NO', 'build'],
  ])
  renameSync(join(work, 'Build/Products/Debug-iphonesimulator/Murmur.app'), join(to, 'Murmur.app'))
  rmSync(work, { recursive: true })
}

/** Runs the app's own tests, which need no device: they're of its relay, and of what notifications and the watch say. */
export async function testApple(logs: string) {
  await runLogged(join(logs, 'swift-test.log'), 'swift', ['test', '--package-path', 'ios/MurmurKit'])
}

type Runtime = { identifier: string; name: string; version: string; isAvailable: boolean; supportedDeviceTypes: { name: string; identifier: string }[] }

/**
 * Leaves most of iOS's own programs asleep in a simulator that hasn't started yet (apple/asleep.ts). The one that starts
 * all the others reads which not to from here. simctl's own way of saying so, --disabledJob, does nothing.
 */
function quiet(udid: string, asleep: string[]) {
  const folder = `/private/var/tmp/com.apple.CoreSimulator.SimDevice.${udid}`
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const names = asleep.map((name) => `<key>com.apple.${name}</key><true/>`).join('')
  writeFileSync(join(folder, 'disabled.plist'), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>${names}</dict></plist>`)
}

/** The process in the simulator that touches it (apple/hand.m). It answers each line with one. */
class Hand {
  private readonly process: ChildProcess
  private readonly waiting: ((answer: string) => void)[] = []

  constructor(udid: string, program: string) {
    this.process = spawn('xcrun', ['simctl', 'spawn', udid, program], { stdio: ['pipe', 'pipe', 'inherit'] })
    createInterface(this.process.stdout!).on('line', (line) => this.waiting.shift()?.(line))
    this.process.once('exit', () => this.waiting.splice(0).forEach((answer) => answer('it’s gone')))
  }

  async tell(...words: (string | number)[]) {
    const answer = await new Promise<string>((resolve) => {
      if (this.process.exitCode !== null) return resolve('it’s gone')
      this.waiting.push(resolve)
      this.process.stdin!.write(`${words.join(' ')}\n`)
      // The first time, a simulator that's only just started can take half a minute.
      setTimeout(() => resolve('no answer'), 90_000).unref()
    })
    if (answer !== 'ok') throw new Error(`The hand couldn’t ${words[0]}: ${answer}`)
  }

  stop() {
    this.process.stdin!.end()
  }
}

/** One of the device's screens, as devicectl tells of it. Only the Duo has two, one of them on at a time. */
type Screen = { name: string; uniqueId: string; displayId: number; active?: boolean; nativeSize: [number, number]; pointScale: number; currentOrientation: string }

export class Apple extends Device {
  /** Its own id, for Xcode's programs. */
  udid = ''
  protected readonly built: string
  private readonly kind: string
  /** iOS draws its wallpaper, widgets and Live Activities too. */
  private readonly scenery: boolean
  private hand!: Hand
  private screen!: Screen
  /** iOS knows how to draw Murmur's Live Activities. */
  private drawn?: Promise<unknown>
  /** One of them is up. */
  private up = false
  /** Where the app keeps its files, on this computer. */
  private data = ''
  protected app = APP
  protected package = 'Murmur.app'
  protected sdk = 'iphonesimulator'

  constructor(name: string, out: string, built: string, scenery = false) {
    super(out)
    this.built = built
    this.kind = KINDS[name] ?? name
    this.scenery = scenery
  }

  /** Any of simctl's own commands, for this device: `simctl('ui', 'increase_contrast', 'enabled')`. */
  simctl(command: string, ...args: string[]) {
    return simctl(command, this.udid, ...args)
  }

  /** Makes a new one, on the newest system here that runs on it. */
  async make() {
    const { runtimes } = JSON.parse(await simctl('list', 'runtimes', '-j')) as { runtimes: Runtime[] }
    const type = (runtime: Runtime) => runtime.supportedDeviceTypes.find((one) => one.name === this.kind)?.identifier
    const [newest] = runtimes
      .filter((runtime) => runtime.isAvailable && type(runtime))
      .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))
    if (!newest) throw new Error(`Xcode has no ${this.kind}`)
    this.udid = await simctl('create', this.kind, type(newest)!, newest.identifier)
    this.about = `${this.kind}, ${newest.name}`
    // The scenery has to be there from the start: woken later, iOS never gets a Live Activity up.
    quiet(this.udid, this.scenery ? ASLEEP : [...ASLEEP, ...SCENERY])
  }

  /** Starts it, with Murmur on it and open. */
  async start() {
    if (!this.udid) await this.make()
    say(`start an ${this.about}`)
    await this.simctl('boot')
    await this.hush()
    await this.simctl('bootstatus')
    say('install Murmur')
    await this.simctl('install', join(this.built, this.package))
    this.data = await this.simctl('get_app_container', this.app, 'data')
    this.hand = new Hand(this.udid, join(this.built, `hand-${this.sdk}`))
    await this.settle()
    await this.open()
    await this.lookAgain()
  }

  /**
   * Starts the one of iOS's programs that draws the screen (backboardd) again, to keep no log. On a virtual Mac, as
   * GitHub's are, it has a mistake to write down for every picture it draws, hundreds a second, and that alone took
   * more than half of the Mac.
   */
  private async hush() {
    const drawing = 'system/com.apple.backboardd'
    await this.simctl('spawn', 'launchctl', 'debug', drawing, '--environment', 'OS_ACTIVITY_MODE=disable')
    await this.simctl('spawn', 'launchctl', 'kickstart', '-k', drawing)
  }

  /** The same in every picture, whenever it was taken. */
  protected async settle() {
    await this.simctl('status_bar', 'override', ...'--time 9:41 --batteryState discharging --batteryLevel 100 --cellularBars 4 --wifiBars 3'.split(' '))
    await this.simctl('ui', 'appearance', 'light')
    await this.simctl('privacy', 'grant', 'microphone', this.app)
  }

  async open() {
    say('open Murmur')
    // Without the notifications Umbrel sends on (docs/IOS.md): those are for people's phones. And with Live Activities
    // that are only for show (live).
    const env = { ...process.env, SIMCTL_CHILD_MURMUR_PUSH: '', SIMCTL_CHILD_MURMUR_SHOTS: '1' }
    await run('xcrun', ['simctl', 'launch', '--terminate-running-process', this.udid, this.app], { seconds: 300, env })
    this.paged = this.app === APP
    if (this.paged) await until('Murmur never opened', 120, () => this.page(() => document.body.innerText))
  }

  /** Goes to the Home Screen, with Murmur still open behind it. */
  async leave() {
    say('leave Murmur')
    const live = this.up && this.paged && this.kind.startsWith('iPhone')
    let least = live ? await this.black() : 0
    await this.simctl('launch', 'com.apple.springboard')
    this.paged = false
    await sleep(1500)
    if (!this.scenery) return
    // The wallpaper can take a while to be there, and so can a Live Activity in the Dynamic Island, which grows for it.
    await until('The Home Screen never had it all', 90, async () => {
      const black = await this.black()
      least = Math.min(least, black)
      return black < 0.5 && (!live || black > least * 1.1)
    }).catch(say)
  }

  /** Locks it, and lights up its Lock Screen. */
  async lock() {
    say('lock it')
    await this.hand.tell('press', 'lock')
    await sleep(1500)
    await this.hand.tell('press', 'home')
    this.paged = false
    await sleep(2500)
    if (this.scenery) await until('The Lock Screen never had its wallpaper', 90, async () => (await this.black()) < 0.5).catch(say)
  }

  /**
   * Puts up a Live Activity, or changes the one that's up, with no agent at work: `live({ sample: 'work', title: 'Plan the
   * Lisbon trip' })`. What Murmur takes is in DebugLive (ios/Murmur/Working.swift), with one of each kind in
   * ios/tools/live-shots/samples.mjs. Once it's been left, iOS lets it go on for half a minute, and it has to be within that.
   */
  async live(what: object) {
    if (!this.scenery) throw new Error('There are no Live Activities unless the script asks for the scenery (docs/DEVICES.md)')
    // Until iOS knows how an app draws its own, what's put up stays empty for good. That's a while after it was installed.
    const known = 'process == "chronod" AND eventMessage CONTAINS "murmur.live" AND eventMessage CONTAINS "query returned"'
    await (this.drawn ??= until('iOS never got to know Murmur’s Live Activities', 240, async () => (await this.simctl('spawn', 'log', 'show', '--last', '20m', '--style', 'compact', '--predicate', known)).includes('2 activities'), 3000))
    const [asked, said] = ['live.json', 'live.out'].map((name) => join(this.data, 'tmp', name)) as [string, string]
    rmSync(said, { force: true })
    writeFileSync(asked, JSON.stringify(what))
    await this.hand.tell('post', `${APP}.debug.live`)
    const answer = await until('Murmur never put it up', 60, () => existsSync(said) && readFileSync(said, 'utf8'))
    if (!/^(update|end|work|second|call|clear)\b/.test(answer)) throw new Error(`Murmur couldn’t put it up: ${answer}`)
    this.up = !/^(end|clear)/.test(answer)
    say(`Live Activity: ${answer}`)
  }

  async connect(home: Home) {
    say('connect to Murmur')
    await this.page((code) => void (location.href = `/__app/?code=${encodeURIComponent(code)}`), await home.code())
    await this.arrive()
  }

  async drag(from: Place, to: Place, seconds = 0.3) {
    const [a, b] = [this.native(from), this.native(to)]
    if (from === to) await this.hand.tell('touch', this.screen.uniqueId, a.x, a.y, seconds)
    else await this.hand.tell('drag', this.screen.uniqueId, a.x, a.y, b.x, b.y, seconds)
  }

  /** Presses keys, as a keyboard would, for a field that isn't on the page. */
  async keys(text: string) {
    await this.hand.tell('keys', text)
  }

  /** Turns it. An iPhone's Murmur stays upright, but an iPad's and a Duo's turn with it. */
  async turn(way: 'portrait' | 'landscapeLeft' | 'landscapeRight' | 'portraitUpsideDown') {
    say(`turn it: ${way}`)
    // Xcode doesn't turn a Duo, and only a Duo listens to the hand.
    if (this.kind === KINDS.duo) await this.hand.tell('turn', way)
    else await run('xcrun', ['devicectl', 'device', 'orientation', 'set', way, '-d', this.udid, '-q'])
    await sleep(1500)
    await this.lookAgain()
  }

  /** Opens a Duo that far: 0 is closed, 180 is flat. */
  async fold(degrees: number) {
    say(`open it to ${degrees}°`)
    await this.hand.tell('hinge', degrees, 0.8)
    await sleep(2500)
    await this.lookAgain()
  }

  /** The size of everyone's words, as iOS names them: extra-small … large … accessibility-extra-extra-extra-large. */
  async textSize(size: string) {
    await this.simctl('ui', 'content_size', size)
    await sleep(1000)
  }

  async stop() {
    this.hand?.stop()
    await this.simctl('shutdown').catch(() => {})
    await this.simctl('delete')
  }

  protected async dress(look: Look) {
    await this.simctl('ui', 'appearance', look)
  }

  protected async picture(file: string, type = 'png') {
    // With the corners black, or the Dynamic Island would be missing, and what's in it.
    await this.simctl('io', 'screenshot', `--type=${type}`, '--mask=black', `--display=${this.screen.displayId}`, file)
  }

  /** How much of the screen is black, from 0 to 1. That's its corners and the Dynamic Island, and hardly anything else. */
  private async black() {
    const file = join(tmpdir(), `${this.udid}.bmp`)
    await this.picture(file, 'bmp')
    const picture = readFileSync(file)
    const [start, width, height] = [picture.readUInt32LE(10), picture.readInt32LE(18), Math.abs(picture.readInt32LE(22))]
    let black = 0
    // Three bytes a dot, and each line filled up to a multiple of four.
    for (let line = start; line < picture.length; line += Math.ceil((width * 3) / 4) * 4)
      for (let dot = line; dot < line + width * 3; dot += 3) if (!picture[dot] && !picture[dot + 1] && !picture[dot + 2]) black++
    return black / width / height
  }

  protected async record(file: string) {
    const film = spawn('xcrun', ['simctl', 'io', this.udid, 'recordVideo', `--display=${this.screen.displayId}`, '--codec=h264', '--force', `${file}.mp4`], { stdio: ['ignore', 'pipe', 'pipe'] })
    const said = new Promise<void>((resolve) => film.stderr.on('data', (chunk) => String(chunk).includes('Recording started') && resolve()))
    const over = new Promise<void>((resolve) => film.once('exit', () => resolve()))
    await Promise.race([said, over, sleep(20_000)])
    return async () => {
      film.kill('SIGINT')
      await Promise.race([over, sleep(60_000)])
    }
  }

  protected async words() {
    const file = join(tmpdir(), `${this.udid}.png`)
    await this.picture(file)
    return wordsIn(file, join(this.built, 'words'))
  }

  protected async log() {
    return run('xcrun', ['simctl', 'spawn', this.udid, 'log', 'show', '--last', '15m', '--style', 'compact', '--predicate', 'process BEGINSWITH "Murmur"'], { seconds: 60 })
  }

  /**
   * The app's page is asked through two hooks a debug build has (DebugEval in ios/Murmur/WebScreen.swift): one for the
   * person's Murmur, and one for the app's own page, which is on top of it when it's there.
   */
  protected async evaluate(code: string) {
    const folder = join(this.data, 'tmp')
    const [murmur, own] = [join(folder, 'eval.out'), join(folder, 'eval-own.out')]
    const ask = async (ofMurmur: string, ofOwn: string) => {
      for (const file of [murmur, own]) rmSync(file, { force: true })
      writeFileSync(join(folder, 'eval.js'), ofMurmur)
      writeFileSync(join(folder, 'eval-own.js'), ofOwn)
      await this.hand.tell('post', `${APP}.debug.eval.own`)
      await this.hand.tell('post', `${APP}.debug.eval`)
      return until('No page answers', 5, async () => {
        if (existsSync(murmur) && !existsSync(own)) await sleep(100)
        return existsSync(own) ? readFileSync(own, 'utf8') : existsSync(murmur) && readFileSync(murmur, 'utf8')
      }, 20)
    }
    // Murmur's page can't be waited for: a promise's answer is left on the window, to be asked for again.
    const now = `(() => {
      const tell = (said) => (window.__told = JSON.stringify(said))
      try {
        const value = ${code}
        if (!(value instanceof Promise)) return JSON.stringify({ value })
        window.__told = 'wait'
        value.then((value) => tell({ value }), (error) => tell({ error: String(error) }))
        return 'wait'
      } catch (error) {
        return JSON.stringify({ error: String(error) })
      }
    })()`
    const later = `try { return JSON.stringify({ value: await ${code} }) } catch (error) { return JSON.stringify({ error: String(error) }) }`
    let said = await ask(now, later)
    if (said === 'wait') said = await until('The page never answered', 60, async () => (said = await ask('window.__told', 'return "wait"')) !== 'wait' && said)
    const { value, error } = JSON.parse(said) as { value?: unknown; error?: string }
    if (error) throw new Error(error)
    return value
  }

  protected size(): [number, number] {
    const [width, height] = this.screen.nativeSize.map((side) => side / this.screen.pointScale) as [number, number]
    return this.screen.currentOrientation === 'rot90' || this.screen.currentOrientation === 'rot270' ? [height, width] : [width, height]
  }

  /** The same place on the screen as it's built, which is how it takes touches however it's held. */
  private native({ x, y }: Place): Place {
    return { rot90: { x: y, y: 1 - x }, rot180: { x: 1 - x, y: 1 - y }, rot270: { x: 1 - y, y: x } }[this.screen.currentOrientation] ?? { x, y }
  }

  /** Which screen is on, and which way up. */
  private async lookAgain() {
    const file = join(tmpdir(), `${this.udid}.json`)
    this.screen = await until('It has no screen', 240, async () => {
      // On a Mac that has only just started, the first one may never come back.
      await run('xcrun', ['devicectl', 'device', 'info', 'displays', '-d', this.udid, '-q', '-j', file], { seconds: 40 })
      const { displays } = (JSON.parse(readFileSync(file, 'utf8')) as { result: { displays: Screen[] } }).result
      return displays.find((one) => one.active) ?? displays[0]
    }, 2000)
  }
}

type Word = { text: string; x: number; y: number; width: number; height: number }

/** What a picture says, and where (apple/words.swift). */
export async function wordsIn(file: string, reader: string): Promise<Words[]> {
  const { width, height, lines } = JSON.parse(await run(reader, [file])) as { width: number; height: number; lines: Word[][] }
  return lines.flatMap(phrases).map(({ text, x, y }) => ({ text, x: x / width, y: y / height }))
}

/** A line as the phrases a person sees, by their middles. Two buttons side by side are read as one line, with a wide gap. */
function phrases(line: Word[]): Words[] {
  const groups: Word[][] = []
  for (const word of line) {
    const last = groups.at(-1)?.at(-1)
    if (last && word.x - (last.x + last.width) < word.height) groups.at(-1)!.push(word)
    else groups.push([word])
  }
  return groups.map((group) => {
    const [first, last] = [group[0]!, group.at(-1)!]
    return { text: group.map((word) => word.text).join(' '), x: (first.x + last.x + last.width) / 2, y: first.y + first.height / 2 }
  })
}

/** An Apple Watch, with the iPhone it belongs to. Its app is no page: what it says is read from the screen. */
export class Watch extends Apple {
  readonly phone: Apple
  protected override paged = false
  protected override app = `${APP}.watch`
  protected override package = 'Murmur.app/Watch/MurmurWatch.app'
  protected override sdk = 'watchsimulator'

  constructor(name: string, out: string, built: string) {
    super(name, out, built)
    this.phone = new Apple('iphone', join(out, 'phone'), built)
  }

  /** Paired before either is started. And one starts at a time: together they'd take longer than one after the other. */
  override async start() {
    await this.phone.make()
    await this.make()
    await this.simctl('pair', this.phone.udid)
    await this.phone.start()
    await super.start()
  }

  /** The iPhone connects, and the watch follows it. */
  override async connect(home: Home) {
    await this.phone.connect(home)
    // The two have only just been paired, and what was on before that can take minutes to hear of it: the programs that
    // carry their messages, and Murmur. So all of it starts afresh.
    const afresh = async (one: Apple) => {
      for (const name of ['identityservicesd', 'wcd']) await one.simctl('spawn', 'launchctl', 'kickstart', '-k', `system/com.apple.${name}`)
    }
    await Promise.all([this.phone, this].map(afresh))
    await this.phone.open()
    await this.open()
    // Most often that's within a minute, and now and then it still takes three.
    await until('The watch never reached its iPhone', 360, async () => {
      const said = await this.words()
      const again = match('Try again', said)
      if (again) await this.drag(again, again, 0.08)
      // With nothing but the time on it, it's still asking.
      return !again && said.length > 1
    }, 3000)
  }

  protected override looks: Look[] = ['dark']
  protected override async settle() {}
  protected override async dress() {}

  /** What went wrong may well be on the iPhone. */
  override async failed() {
    await super.failed()
    await this.phone.failed()
  }

  override async stop() {
    await super.stop()
    await this.phone.stop()
  }
}
