// Murmur in a browser: Chrome, on a computer or on a phone. It needs nothing of GitHub's, so it's also where to try a
// script out before sending it to a phone (run.ts).

import { chromium, type Browser as Chrome, type BrowserContextOptions, type LaunchOptions, type Page } from '@playwright/test'
import { existsSync } from 'node:fs'
import { Device, say, type Look, type Place } from './device.ts'
import { run } from './sh.ts'

/** Starts Chrome: Playwright's own if it's here, or else the computer's. CHROME says where to find any other. */
export function startChrome(options?: LaunchOptions) {
  return chromium.launch({ channel: existsSync(chromium.executablePath()) ? undefined : 'chrome', executablePath: process.env.CHROME, ...options })
}

const KINDS: Record<string, BrowserContextOptions> = {
  browser: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 },
  'browser-phone': { viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
}

export class Browser extends Device {
  protected override keyboard = false
  protected override patience = 20
  private readonly kind: BrowserContextOptions
  private readonly address: string
  private chrome!: Chrome
  private tab!: Page
  private readonly said: string[] = []

  constructor(name: string, out: string, address: string) {
    super(out)
    this.kind = { ...(KINDS[name] ?? KINDS.browser), colorScheme: 'light' }
    this.address = address
  }

  async start() {
    // On Ctrl-C it's closed with everything else (sh.ts), where Playwright would close it and leave the rest.
    this.chrome = await startChrome({ handleSIGINT: false })
    this.about = `Chrome ${this.chrome.version()}`
    await this.window()
  }

  /** Opens it in a window that has never been here. */
  private async window() {
    this.tab = await this.chrome.newPage(this.kind)
    this.tab.on('console', (line) => this.said.push(`${line.type()}: ${line.text()}`))
    this.tab.on('pageerror', (error) => this.said.push(error.stack ?? error.message))
    await this.open()
  }

  async open() {
    say('open Murmur')
    await this.tab.goto(this.address)
  }

  /** It has nothing to connect to. But a window that was open before anyone used this Murmur is at its first steps, and stays there. */
  async connect() {
    await this.tab.close()
    await this.window()
    await this.arrive()
  }

  /** Makes the window another size. */
  async resize(width: number, height: number) {
    await this.tab.setViewportSize({ width, height })
  }

  async drag(from: Place, to: Place, seconds = 0.3) {
    const [width, height] = this.size()
    if (this.kind.hasTouch && from === to && seconds < 0.4) return this.tab.touchscreen.tap(from.x * width, from.y * height)
    await this.tab.mouse.move(from.x * width, from.y * height)
    await this.tab.mouse.down()
    if (from === to) await this.tab.waitForTimeout(seconds * 1000)
    else await this.tab.mouse.move(to.x * width, to.y * height, { steps: Math.ceil(seconds * 60) })
    await this.tab.mouse.up()
  }

  override async swipe(way: 'up' | 'down' | 'left' | 'right') {
    say(`scroll ${way}`)
    const [x, y] = { up: [0, 1], down: [0, -1], left: [1, 0], right: [-1, 0] }[way] as [number, number]
    const [width, height] = this.size()
    await this.tab.mouse.move(width / 2, height / 2)
    await this.tab.mouse.wheel(x * width * 0.6, y * height * 0.6)
  }

  async stop() {
    await this.chrome.close()
  }

  protected async dress(look: Look) {
    this.kind.colorScheme = look
    await this.tab.emulateMedia({ colorScheme: look })
  }

  protected evaluate(code: string) {
    return this.tab.evaluate(code)
  }

  protected size(): [number, number] {
    const { width, height } = this.tab.viewportSize()!
    return [width, height]
  }

  protected async picture(file: string) {
    await this.tab.screenshot({ path: file })
  }

  /** The mouse is no part of a picture, nor what comes up under one that's left where it last pressed. */
  protected override async rest() {
    await this.tab.mouse.move(-1, -1)
    await super.rest()
  }

  protected async record(file: string) {
    // What Playwright films with, if it isn't here yet.
    await run('npx', ['playwright', 'install', 'ffmpeg'])
    await this.tab.screencast.start({ path: `${file}.webm`, size: this.tab.viewportSize()! })
    return () => this.tab.screencast.stop()
  }

  /** Everything a browser says is on the page. */
  protected async words() {
    return []
  }

  protected async log() {
    return this.said.join('\n')
  }
}
