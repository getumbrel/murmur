// What a script can do with a device. It's the same for all of them: an iPhone, an iPad, an Apple Watch, an Android
// phone, the Mac app, or a browser on umbrelOS. How each is done is in the device's own file.

import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Home } from './home.ts'
import { atRest, read, whereIs, write, writing, type Box } from './page.ts'
import { until } from './sh.ts'

/** A script gets a device with Murmur just installed, and a Murmur for it to connect to. */
export type Script = {
  (run: { device: Device; home: Home }): Promise<void>
  /** It's about what iOS draws around an app: the wallpaper, widgets, Live Activities. An iPhone with those takes longer to start. */
  scenery?: boolean
}

/** Somewhere on the screen, in parts of it from its top left: 0.5, 0.5 is the middle. */
export type Place = { x: number; y: number }

/** Words on the screen, and the middle of where they are. */
export type Words = Place & { text: string }

export type Look = 'light' | 'dark'

/** What a device runs on, by its name. The workflow picks its machine the same way. Any name it doesn't know is one of Xcode's. */
export function platformOf(name: string) {
  if (name === 'ios-tests' || name === 'android-tests') return 'tests'
  return (['android', 'browser', 'mac', 'umbrelos'] as const).find((one) => name.startsWith(one)) ?? 'apple'
}

const started = Date.now()
const speaker = new AsyncLocalStorage<string>()

/** Does something, with this in front of all that's said meanwhile: who says it, when several go on at once. */
export const as = <Answer>(speaking: string, doing: () => Answer) => speaker.run(speaking, doing)

/** Says what's happening, and how far into the run it is. */
export function say(what: string) {
  const seconds = Math.round((Date.now() - started) / 1000)
  console.log(`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}  ${speaker.getStore() ?? ''}${what}`)
}

export abstract class Device {
  /** What it is, for the results: "iPhone 18 Pro, iOS 27.2". */
  about = ''
  /** Where its pictures, recordings and logs go. */
  readonly out: string
  /** What's on the screen is a page that can be asked (page.ts). A watch has none, and there's none once Murmur is left. */
  protected paged = true
  /** It has a keyboard that comes up on the screen when there's something to write. */
  protected keyboard = true
  /** How many seconds a tap or a look waits for what it's after to be there. A simulator on a slow machine takes its time. */
  protected patience = 45
  /** How it can look. A watch is always dark. */
  protected looks: Look[] = ['light', 'dark']
  private count = 0
  private filming = false
  private wears: Look = 'light'

  constructor(out: string) {
    this.out = out
    mkdirSync(out, { recursive: true })
  }

  // ── What each device does its own way ─────────────────────────────────────

  /** Connects it to this Murmur the way a person does, and goes on to Home. A Murmur nobody has used yet stops at its first step. */
  abstract connect(home: Home): Promise<void>
  /** A finger from one place to another, or resting on one. */
  abstract drag(from: Place, to: Place, seconds?: number): Promise<void>
  /** Opens the app, afresh if it was open. */
  abstract open(): Promise<void>
  /** Lets go of the device. */
  abstract stop(): Promise<void>

  protected abstract dress(look: Look): Promise<void>
  /** Runs an expression in the page on screen. */
  protected abstract evaluate(code: string): Promise<unknown>
  /** The screen as it's held, in the page's pixels. */
  protected abstract size(): [width: number, height: number]
  /** Where on it the page begins. */
  protected corner: [x: number, y: number] = [0, 0]
  protected abstract picture(file: string): Promise<void>
  /** Starts filming, and answers how to stop. The file's ending is its own. */
  protected abstract record(file: string): Promise<() => Promise<void>>
  /** What the screen says, the system's own questions included. */
  protected abstract words(): Promise<Words[]>
  /** Whatever the app and the system logged. */
  protected abstract log(): Promise<string>

  // ── What a script does with it ────────────────────────────────────────────

  /** Presses what says these words, once it's there: a button, a field or any text, on the page or the system's. Or a place. */
  async tap(what: string | Place, { hold = 0.08, seconds = this.patience } = {}) {
    const place = typeof what === 'string' ? await this.find(what, seconds, true) : what
    say(`${hold > 0.4 ? 'hold' : 'tap'} ${typeof what === 'string' ? `“${what}”` : `${what.x}, ${what.y}`}`)
    await this.drag(place, place, hold)
  }

  /** Waits until these words are there to be read. */
  async sees(words: string, seconds = this.patience) {
    await this.find(words, seconds)
    say(`sees “${words}”`)
  }

  /** Waits until these words aren't there any more. */
  async gone(words: string, seconds = this.patience) {
    await until(`“${words}” is still there`, seconds, async () => !(this.paged ? await this.page(whereIs, words, false) : match(words, await this.words())))
    say(`“${words}” is gone`)
  }

  /** Types into the field that's being written in. */
  async type(text: string) {
    await until('There’s no field to type in', 10, () => this.page(writing))
    await this.rest()
    say(`type “${text}”`)
    await this.page(write, text)
  }

  /** A swipe across the middle: up goes on down the page. */
  async swipe(way: 'up' | 'down' | 'left' | 'right', seconds = 0.25) {
    say(`swipe ${way}`)
    const [x, y] = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[way] as [number, number]
    await this.drag({ x: 0.5 - x * 0.3, y: 0.5 - y * 0.25 }, { x: 0.5 + x * 0.3, y: 0.5 + y * 0.25 }, seconds)
  }

  /** Runs a function in the page and answers what it returns. It's sent there as its source, so it can use only what it's given. */
  async page<Given extends unknown[], Answer>(ask: (...given: Given) => Answer, ...given: Given): Promise<Awaited<Answer>> {
    return (await this.evaluate(`(${ask})(...${JSON.stringify(given)})`)) as Awaited<Answer>
  }

  /** Light or dark, from now on. */
  async look(look: Look) {
    if (look === this.wears) return
    await this.dress(look)
    this.wears = look
    // Unless Murmur has a look of its own, chosen under Appearance.
    if (this.paged) await until(`It never turned ${look}`, 30, () => this.page((dark) => Boolean(document.documentElement.dataset.theme) || matchMedia('(prefers-color-scheme: dark)').matches === dark, look === 'dark'))
    await sleep(700)
  }

  /** Takes a picture in light and in dark, once everything has come to rest. */
  async shot(name: string, looks = this.looks) {
    const file = this.next(name)
    const wore = this.wears
    for (const look of looks) {
      await this.look(look)
      await this.rest()
      await this.picture(`${file}-${look}.png`)
    }
    await this.look(wore)
    say(`shot ${name}`)
  }

  /** Films what happens in the meantime. */
  async film(name: string, doing: () => Promise<unknown>) {
    const stop = await this.record(this.next(name))
    this.filming = true
    try {
      await doing()
      await this.rest()
    } finally {
      await stop()
      this.filming = false
    }
    say(`film ${name}`)
  }

  /** Keeps what there is to see when something went wrong. */
  async failed() {
    await this.picture(join(this.out, 'failed.png')).catch(say)
    writeFileSync(join(this.out, 'failed.txt'), await this.page(read).catch(String))
    writeFileSync(join(this.out, 'app.log'), await this.log().catch(String))
  }

  // ── How ───────────────────────────────────────────────────────────────────

  /** Waits for the person's Murmur to be on screen, and goes past the hello it has for a device that's new to it. */
  protected async arrive() {
    // Until then it's the app's own page. Murmur draws nothing before it knows where to begin: with the hello, with the
    // first steps when nobody has used it yet, or at Home when it was too slow for the hello.
    const there = () => !location.pathname.startsWith('/__app') && document.querySelector('#root')?.textContent && location.pathname
    if ((await until('Murmur never opened', 90, () => this.page(there))) === '/welcome/here') {
      await this.tap('Start chatting')
      await until('Murmur never went on to Home', 30, () => this.page(() => !location.pathname.startsWith('/welcome/')))
    }
    // On a slow machine it can be there well before its agents and chats are.
    await until('Murmur never reached its Hermes', 180, () => this.page(() => !document.querySelector('.skeleton, [data-connection-notice=showing]')))
    await this.rest()
  }

  private next(name: string) {
    return join(this.out, `${String(++this.count).padStart(2, '0')}-${name}`)
  }

  /** Lets what's moving arrive, and what a tap set off begin. */
  protected async rest() {
    await sleep(600)
    if (!this.paged) return
    // A keyboard takes its time to come up, and then moves everything above it.
    if (this.keyboard && (await this.page(writing).catch(() => false))) await until('No keyboard', 6, async () => (await this.page(() => visualViewport!.height)) < this.size()[1] * 0.85).catch(() => {})
    // And what has only just opened is still getting its words: it's done when it has some, and nothing new between two looks.
    let before: unknown
    await until('It never comes to rest', 8, async () => before === (before = await this.page(atRest)) && before, 500).catch(() => {})
  }

  /** Where these words are: on the page once they've stopped moving, or else anywhere on the screen. */
  private async find(words: string, seconds: number, reach = false): Promise<Place> {
    let before: Box | undefined
    let looks = 0
    return until(`Nothing says “${words}”`, seconds, async () => {
      const box = this.paged ? await this.page(whereIs, words, reach).catch(() => undefined) : undefined
      const still = box && before && Math.hypot(box.x - before.x, box.y - before.y) < 1
      before = box
      if (still) return { x: (this.corner[0] + box.x) / this.size()[0], y: (this.corner[1] + box.y) / this.size()[1] }
      // Reading the screen itself takes longer, so the page gets a second or so first. A picture would hold up a film.
      if (!this.paged || (!box && !this.filming && ++looks % 5 === 0)) return match(words, await this.words())
    })
  }
}

/** The words that say it best: just that, before a part of some longer ones. */
export function match(wanted: string, all: Words[]): Place | undefined {
  // Letters the machine reading them mistakes for one another count as the same.
  const tidy = (text: string) => text.toLowerCase().replace(/[il1|]/g, 'l').replace(/[o0]/g, 'o').replace(/[^\p{L}\p{N}]+/gu, '')
  const says = tidy(wanted)
  return all.find(({ text }) => tidy(text) === says) ?? all.find(({ text }) => tidy(text).includes(says))
}
