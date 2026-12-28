// The Mac app as it's packaged, only not signed as Umbrel's, on a Mac with its screen on. Its page is asked and pressed
// over DevTools. The pictures are of the screen, so what macOS draws of the window is in them too.

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { wordsIn } from './apple.ts'
import { Pages } from './cdp.ts'
import { Device, say, type Look, type Place } from './device.ts'
import type { Home } from './home.ts'
import { run, runLogged, until } from './sh.ts'

const APP = 'desktop/release/mac-arm64/Murmur.app/Contents/MacOS/Murmur'

/** Packages the app, from Murmur's built pages, and builds the mouse and the reader into `to`. */
export async function buildDesktop(to: string, logs: string) {
  mkdirSync(to, { recursive: true })
  const swift = (name: string) => run('xcrun', ['swiftc', '-O', `dev/devices/apple/${name}.swift`, '-o', join(to, name)])
  await Promise.all([
    ...['screen', 'mouse', 'words'].map(swift),
    (async () => {
      const log = join(logs, 'desktop.log')
      await runLogged(log, 'node', ['desktop/scripts/build.ts'])
      await runLogged(log, 'node', ['desktop/scripts/dist.ts', '--dir'])
    })(),
  ])
}

export class Mac extends Device {
  protected override keyboard = false
  private readonly built: string
  private readonly logs: string
  private readonly data = mkdtempSync(join(tmpdir(), 'murmur-mac-'))
  private app?: ChildProcess
  private pages?: Pages
  /** Where the window is on the screen. */
  private window: [x: number, y: number, width: number, height: number] = [0, 0, 1200, 800]

  constructor(out: string, logs: string, built: string) {
    super(out)
    this.logs = logs
    this.built = built
  }

  async start() {
    await run(join(this.built, 'screen'), [])
    this.about = `macOS ${await run('sw_vers', ['-productVersion'])}`
    await this.dress('light')
    await this.open()
  }

  async open() {
    say('open Murmur')
    await this.quit()
    const log = openSync(join(this.logs, 'app.log'), 'a')
    // Port 0: it picks one, and says which in its data folder, where the last one may still be.
    const said = join(this.data, 'DevToolsActivePort')
    rmSync(said, { force: true })
    this.app = spawn(APP, ['--remote-debugging-port=0', '--use-mock-keychain'], { env: { ...process.env, MURMUR_USER_DATA: this.data }, stdio: ['ignore', log, log] })
    const port = await until('Murmur never opened a window', 60, () => existsSync(said) && readFileSync(said, 'utf8').split('\n')[0])
    this.pages = new Pages(port)
    await until('Murmur never opened its page', 60, () => this.page(() => document.querySelector('#root')?.textContent))
    this.window = await this.page(() => [screenX, screenY, outerWidth, outerHeight])
  }

  /** Quits the app, as ⌘Q does. */
  async quit() {
    if (!this.app || this.app.exitCode !== null) return
    this.app.kill()
    await until('Murmur never quit', 20, () => this.app!.exitCode !== null || this.app!.signalCode !== null)
  }

  /** The desktop app connects to a Hermes itself, at its address. */
  async connect({ hermes }: Home) {
    if (!hermes) throw new Error('This Murmur’s Hermes can’t be reached from here')
    say('connect to Hermes')
    await this.tap('Get started')
    // macOS asks whether it may look for a Hermes at home.
    await this.tap('Allow', { seconds: 20 }).catch(() => {})
    await this.tap('Hermes address')
    await this.type(hermes.url)
    await this.tap('Connect')
    await this.tap('Username')
    await this.type(hermes.username)
    await this.tap('Password')
    await this.type(hermes.password)
    const here = await this.page(() => location.pathname)
    await this.tap('Connect')
    await until('Hermes never let it in', 60, () => this.page((here) => location.pathname !== here, here))
    await this.arrive()
  }

  async drag(from: Place, to: Place, seconds = 0.3) {
    const at = ({ x, y }: Place) => [this.window[0] + x * this.window[2], this.window[1] + y * this.window[3]]
    await run(join(this.built, 'mouse'), [...at(from), ...at(to), seconds].map(String))
  }

  override async swipe(way: 'up' | 'down' | 'left' | 'right') {
    const [x, y] = { up: [0, 1], down: [0, -1], left: [1, 0], right: [-1, 0] }[way] as [number, number]
    const [width, height] = this.size()
    await (await this.current()).send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: width / 2, y: height / 2, deltaX: x * width * 0.6, deltaY: y * height * 0.6 })
  }

  async stop() {
    await this.quit()
  }

  protected async dress(look: Look) {
    await run('osascript', ['-e', `tell application "System Events" to tell appearance preferences to set dark mode to ${look === 'dark'}`])
  }

  protected size(): [number, number] {
    return [this.window[2], this.window[3]]
  }

  protected async picture(file: string) {
    this.window = await this.page(() => [screenX, screenY, outerWidth, outerHeight])
    await run('screencapture', ['-x', '-R', this.window.join(','), file])
  }

  /** The mouse is no part of a picture, nor what comes up under one that's left where it last pressed. */
  protected override async rest() {
    await run(join(this.built, 'mouse'), ['0', '0'])
    await super.rest()
  }

  protected async record(file: string) {
    this.window = await this.page(() => [screenX, screenY, outerWidth, outerHeight])
    const film = spawn('screencapture', ['-v', '-x', '-R', this.window.join(','), `${file}.mov`], { stdio: 'ignore' })
    const over = new Promise<void>((resolve) => film.once('exit', () => resolve()))
    await sleep(1500)
    return async () => {
      film.kill('SIGINT')
      await Promise.race([over, sleep(20_000)])
    }
  }

  protected async words() {
    const file = join(tmpdir(), 'murmur-window.png')
    await this.picture(file)
    return wordsIn(file, join(this.built, 'words'))
  }

  protected async log() {
    return readFileSync(join(this.logs, 'app.log'), 'utf8')
  }

  private current() {
    return this.pages!.current((all) => all.find((one) => one.url.startsWith('http://127.0.0.1:')))
  }

  protected async evaluate(code: string) {
    return (await this.current()).evaluate(code)
  }
}
