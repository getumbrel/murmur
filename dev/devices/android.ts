// An Android phone, tablet or foldable: Google's emulator, with no window open. adb opens the app, touches the screen,
// takes the pictures and films. The app's page is asked over DevTools, which a debug build turns on.

import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Pages } from './cdp.ts'
import { Device, say, type Look, type Place, type Words } from './device.ts'
import type { Home } from './home.ts'
import { run, runLogged, until } from './sh.ts'

const APP = 'com.umbrel.murmur'
const NEWEST = '37.0'
/** The older ones, by what Google's SDK calls them: `android-15` is a Pixel 9 that still has Android 15. */
const OLDER: Record<string, string> = { 14: '34', 15: '35', 16: '36' }
const KINDS: Record<string, { type: string; name: string }> = {
  android: { type: 'pixel_9', name: 'Pixel 9' },
  'android-fold': { type: 'pixel_9_pro_fold', name: 'Pixel 9 Pro Fold' },
  'android-tablet': { type: 'pixel_tablet', name: 'Pixel Tablet' },
}

const sdk = process.env.ANDROID_HOME ?? join(homedir(), 'Library/Android/sdk')
const tool = (name: string) => [`cmdline-tools/latest/bin/${name}`, `platform-tools/${name}`, `emulator/${name}`].map((path) => join(sdk, path)).find(existsSync) ?? name
const env = { ...process.env, JAVA_HOME: process.env.JAVA_HOME_21_X64 ?? process.env.JAVA_HOME, ANDROID_AVD_HOME: join(homedir(), '.android/avd') }

/** Any of adb's own commands. */
export const adb = (...args: string[]) => run(tool('adb'), args)

/** Builds the app into `to`. */
export async function buildAndroid(to: string, logs: string) {
  mkdirSync(to, { recursive: true })
  await runLogged(join(logs, 'gradle.log'), './gradlew', ['--no-daemon', ':app:assembleDebug'], { cwd: 'android', env })
  cpSync('android/app/build/outputs/apk/debug/app-debug.apk', join(to, 'Murmur.apk'))
}

/** Runs the app's own tests, its relay's, and Android's checks of its code. */
export async function testAndroid(logs: string) {
  await runLogged(join(logs, 'gradle.log'), './gradlew', ['--no-daemon', '--continue', ':relay:test', ':app:testDebugUnitTest', ':app:lintDebug'], { cwd: 'android', env })
}

const olderOf = (name: string) => OLDER[name.replace('android-', '')]
const systemOf = (name: string) => `system-images;android-${olderOf(name) ?? NEWEST};google_apis;x86_64`

/** Gets the emulator and a device's system, which GitHub's machines don't have. */
export async function getEmulator(name: string, logs: string) {
  // Anyone may use the processor's own virtual machines, or the emulator would be ten times slower.
  if (process.env.GITHUB_ACTIONS) await run('sudo', ['chmod', '666', '/dev/kvm'])
  await runLogged(join(logs, 'sdkmanager.log'), 'bash', ['-c', `yes | "${tool('sdkmanager')}" emulator platform-tools "${systemOf(name)}"`], { env })
}

export class Android extends Device {
  private readonly built: string
  private readonly logs: string
  private readonly kind: { type: string; name: string }
  private readonly system: string
  private readonly older: boolean
  private pages?: Pages
  /** The whole screen, in its own pixels, and how many of those make one of the page's. */
  private pixels: [number, number] = [0, 0]
  private density = 1

  constructor(name: string, out: string, logs: string, built: string) {
    super(out)
    this.logs = logs
    this.built = built
    this.system = systemOf(name)
    this.older = !!olderOf(name)
    this.kind = KINDS[this.older ? 'android' : name] ?? { type: name.replace(/^android-/, '').replaceAll('-', '_'), name }
  }

  /** Any command on the phone itself. */
  shell(command: string) {
    return adb('shell', command)
  }

  async start() {
    say(`start a ${this.kind.name}`)
    mkdirSync(env.ANDROID_AVD_HOME, { recursive: true })
    await run('bash', ['-c', `echo no | "${tool('avdmanager')}" create avd --force -n murmur -k "${this.system}" -d "${this.kind.type}"`], { env })
    const log = openSync(join(this.logs, 'emulator.log'), 'w')
    // By itself it takes two of the processor's cores. With all four of GitHub's it's ready about half a minute sooner.
    // Drawn the newest one's way, an older one stops for good as Murmur opens.
    const drawn = this.older ? 'swangle_indirect' : 'swiftshader_indirect'
    const options = `-no-window -no-audio -no-boot-anim -no-snapshot -no-metrics -gpu ${drawn} -memory 4096 -cores 4`.split(' ')
    spawn(tool('emulator'), ['-avd', 'murmur', ...options], { env, stdio: ['ignore', log, log], detached: true }).unref()
    await until('The phone never started', 300, async () => (await this.shell('getprop sys.boot_completed')) === '1', 1000)
    this.about = `${this.kind.name}, Android ${await this.shell('getprop ro.build.version.release')}`
    // Some fall asleep while they're still starting, and then all there is to see is black.
    await this.shell('svc power stayon true; wm dismiss-keyguard')
    // Its own parts can be slow to answer while it's still starting, and it would say so over the app. It heeds
    // this the next time anything about the screen changes, so its look does, there and back.
    await this.shell('settings put global hide_error_dialogs 1; cmd uimode night yes; cmd uimode night no')
    await this.lookAgain()
    say('install Murmur')
    // With every question the system would ask already answered. A script that's about one can take it back (pm revoke).
    await adb('install', '-r', '-g', join(this.built, 'Murmur.apk'))
    await this.open()
    await this.tidy()
  }

  /** The same in every picture, whenever it was taken. */
  private async tidy() {
    const bar = (what: string) => `am broadcast -p com.android.systemui -a com.android.systemui.demo -e command ${what}`
    const told = ['enter', 'clock -e hhmm 0941', 'battery -e level 100 -e plugged false', 'network -e wifi show -e level 4 -e fully true', 'network -e mobile hide', 'notifications -e visible false'].map(bar).join('; ')
    await this.shell('settings put global sysui_demo_allowed 1')
    // Once its own clock and icons are there: told sooner, it can show the Wi-Fi twice.
    await until('The bar at the top never came', 30, () => this.bar()).catch(say)
    // It goes over to these bit by bit, and what it's told meanwhile can be lost on it. So it's told twice at least, and until it has them all.
    for (let times = 0; times < 6; times++) {
      // Now and then the Wi-Fi stays away however often it's told, and is there once the bar has started over.
      if (times === 3) await this.shell(`${bar('exit')}; cmd uimode night yes; cmd uimode night no`)
      await this.shell(told)
      await sleep(1000)
      if (times % 3 && (await this.bar().catch(() => {})) === 'as told') return
    }
    say('The bar at the top never showed what it was told')
  }

  /** What the clock and the icons at the top are, the phone's own or as it was told, once they're all there: dark on a light page, or light on a dark one. */
  private async bar() {
    const file = join(tmpdir(), 'bar')
    const [, width, height] = (await this.shell('dumpsys window displays')).match(/type=statusBars frame=\[0,0\]\[(\d+),(\d+)\]/)!.map(Number) as [number, number, number]
    // Only the top of the screen: four bytes a pixel, after sixteen about the whole of it.
    await this.shell(`screencap | head -c ${16 + width * height * 4} > /sdcard/bar`)
    await adb('pull', '/sdcard/bar', file)
    const pixels = readFileSync(file).subarray(16)
    const reds = pixels.filter((_, at) => at % 4 === 0)
    const light = reds.filter((red) => red > 128).length > reds.length / 2
    // An older one's are smaller, and grey on a light page.
    const icons = this.older ? { ink: 130, both: 24, more: 36 } : { ink: 180, both: 40, more: 56 }
    const there = new Set<number>()
    let green = false
    reds.forEach((red, at) => {
      if ((light ? 255 - red : red) > icons.ink) there.add(at % width)
      green ||= pixels[at * 4 + 1]! - red > 60
    })
    // The clock is on the left. On the right is the battery, 26 wide, and with the Wi-Fi beside it that's 48.
    const right = [...there].filter((x) => x > width / 2)
    const wide = (Math.max(...right) - Math.min(...right)) / this.density
    if (there.size === right.length || !(wide > icons.both)) return
    // Its own battery is green, for it's always charging, and beside its own Wi-Fi is a phone's signal.
    return green || wide > icons.more ? 'its own' : 'as told'
  }

  async open() {
    say('open Murmur')
    await this.shell(`am start -S -W -n ${APP}/.MainActivity`)
    await this.reach()
    this.paged = true
    await until('Murmur never opened', 60, () => this.page(() => document.body.innerText))
  }

  /** Goes to the home screen, with Murmur still open behind it. */
  async leave() {
    say('leave Murmur')
    await this.shell('input keyevent HOME')
    this.paged = false
    await until('Murmur never left the screen', 30, async () => !/mCurrentFocus=.*com\.umbrel\.murmur/.test(await this.shell('dumpsys window displays')))
    await this.still()
  }

  /** Waits until nothing moves on the screen. */
  private async still() {
    let before: string | undefined
    await until('It never stops moving', 15, async () => before === (before = await this.shell('screencap | md5sum')), 500).catch(say)
  }

  async connect(home: Home) {
    say('connect to Murmur')
    const open = `am start -a android.intent.action.VIEW -d '${await home.code()}' -n ${APP}/.MainActivity`
    // What went wrong would name the whole command, and the code isn't for anyone else to read.
    await this.shell(open).catch(() => Promise.reject(new Error('Murmur didn’t open with a code')))
    await this.arrive()
  }

  async drag(from: Place, to: Place, seconds = 0.3) {
    const at = ({ x, y }: Place) => `${Math.round(x * this.pixels[0])} ${Math.round(y * this.pixels[1])}`
    if (from === to && seconds < 0.4) await this.shell(`input tap ${at(from)}`)
    else await this.shell(`input swipe ${at(from)} ${at(to)} ${Math.round(seconds * 1000)}`)
  }

  /** Turns it, for a tablet or an open foldable: a phone's Murmur stays upright. */
  async turn(way: 'portrait' | 'landscape') {
    say(`turn it: ${way}`)
    await this.shell(`settings put system accelerometer_rotation 0; settings put system user_rotation ${way === 'portrait' ? 0 : 1}`)
    await sleep(1500)
    await this.lookAgain()
  }

  /** How large everyone's words are: 1 is the usual. */
  async textSize(scale: number) {
    await this.shell(`settings put system font_scale ${scale}`)
    await sleep(1000)
  }

  async stop() {
    await adb('emu', 'kill')
  }

  protected async dress(look: Look) {
    await this.shell(`cmd uimode night ${look === 'dark' ? 'yes' : 'no'}`)
    if (this.paged) return
    await sleep(3000)
    await this.still()
  }

  protected size(): [number, number] {
    return this.pixels.map((side) => side / this.density) as [number, number]
  }

  protected async picture(file: string) {
    // The clock and the icons at the top turn after the app does. When the phone has only just started, that can take twenty seconds.
    if (this.paged) await until('The bar at the top never turned with the app', 30, () => this.bar()).catch(say)
    await this.shell('screencap -p /sdcard/picture.png')
    await adb('pull', '/sdcard/picture.png', file)
  }

  protected async record(file: string) {
    // Half as wide and half as high: with all of the screen it can't keep up, and loses the end when it's stopped.
    const size = this.pixels.map((side) => Math.floor(side / 4) * 2).join('x')
    const film = run(tool('adb'), ['shell', `screenrecord --size ${size} --bit-rate 8000000 --time-limit 0 /sdcard/film.mp4`], { seconds: 0 }).catch(say)
    await sleep(1000)
    return async () => {
      // It's still a little behind the screen. When nothing moves any more, the film stops growing once it's there.
      let before = 0
      await until('Something still moves', 6, async () => before === (before = Number(await this.shell('stat -c %s /sdcard/film.mp4'))), 1500).catch(() => {})
      await this.shell('pkill -INT screenrecord')
      await film
      await sleep(1000)
      await adb('pull', '/sdcard/film.mp4', `${file}.mp4`)
    }
  }

  protected async words(): Promise<Words[]> {
    const screen = await this.shell('uiautomator dump /sdcard/screen.xml > /dev/null && cat /sdcard/screen.xml')
    return [...screen.matchAll(/<node [^>]*>/g)].flatMap(([node]) => {
      const given = (name: string) => node.match(new RegExp(` ${name}="([^"]*)"`))?.[1]?.replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replaceAll('&amp;', '&')
      const [left, top, right, bottom] = given('bounds')!.match(/\d+/g)!.map(Number) as [number, number, number, number]
      const text = given('text') || given('content-desc')
      return text ? [{ text, x: (left + right) / 2 / this.pixels[0], y: (top + bottom) / 2 / this.pixels[1] }] : []
    })
  }

  protected async log() {
    return this.shell('logcat -d -b main,system,crash -t 3000')
  }

  protected async evaluate(code: string) {
    type View = { attached?: boolean; screenX?: number; screenY?: number }
    const viewOf = (one: { description?: string }) => JSON.parse(one.description || '{}') as View
    const page = await this.pages!.current((all) => {
      // The app's own page is on top of the person's Murmur when it's there.
      const [top] = all.filter((one) => viewOf(one).attached).sort((a, b) => Number(b.url.includes('/__app/')) - Number(a.url.includes('/__app/')))
      // An older web view starts below the bar at the top (docs/ANDROID.md).
      const { screenX = 0, screenY = 0 } = top ? viewOf(top) : {}
      this.corner = [screenX / this.density, screenY / this.density]
      return top
    })
    return page.evaluate(code)
  }

  /** The app's DevTools, which has a new address each time it's opened. */
  private async reach() {
    const pid = await until('Murmur isn’t open', 30, () => this.shell(`pidof ${APP}`))
    await adb('forward', '--remove-all')
    this.pages = new Pages(await adb('forward', 'tcp:0', `localabstract:webview_devtools_remote_${pid}`))
  }

  /** How big the screen is, and which way up. */
  private async lookAgain() {
    const [, width, height] = (await this.shell('dumpsys window displays')).match(/ cur=(\d+)x(\d+)/) ?? []
    this.pixels = [Number(width), Number(height)]
    this.density = Number((await this.shell('wm density')).match(/\d+(?!.*\d)/)![0]) / 160
  }
}
