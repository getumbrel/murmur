// The other programs a run needs: Xcode's, Android's, Docker. And how what a run starts goes again with it.

import { execFile, spawn, type ExecFileOptions, type SpawnOptions } from 'node:child_process'
import { once } from 'node:events'
import { appendFileSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const undoing: (() => unknown)[] = []
let ending: Promise<void> | undefined

/** Keeps how to undo something for when the run is over, or cut short. */
export function atEnd(undo: () => unknown) {
  undoing.push(undo)
}

/** Undoes it all, the last thing first. What won't stop shouldn't hang the run. */
export function end() {
  return (ending ??= (async () => {
    for (let undo; (undo = undoing.pop()); ) {
      try {
        await Promise.race([undo(), sleep(20_000).then(() => Promise.reject(new Error(`it’s still going after 20 seconds: ${undo}`)))])
      } catch (error) {
        console.error(`Something may be left behind: ${(error as Error).message}`)
      }
    }
  })())
}

/** It's being undone. What goes wrong from now on is because of that. */
export const ended = () => Boolean(ending)

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void end().then(() => process.exit(1)))

/** Runs one and answers what it printed. It's stopped after `seconds`: a simulator that hangs shouldn't hang the run. */
export async function run(program: string, args: string[], { seconds = 120, ...options }: ExecFileOptions & { seconds?: number } = {}) {
  const { stdout } = await exec(program, args, { timeout: seconds * 1000, maxBuffer: 1 << 26, ...options })
  return String(stdout).trim()
}

/** Runs one that takes its time, and keeps what it prints in `log`. If it fails, the error is what that says went wrong, and how it ends. */
export async function runLogged(log: string, program: string, args: string[], options: SpawnOptions = {}) {
  mkdirSync(dirname(log), { recursive: true })
  const file = openSync(log, 'a')
  const child = spawn(program, args, { ...options, stdio: ['ignore', file, file] })
  const gone = once(child, 'exit') as Promise<[number | null]>
  atEnd(() => child.kill('SIGKILL') && gone)
  const [code] = await gone
  if (code === 0) return
  const lines = readFileSync(log, 'utf8').trimEnd().split('\n')
  const wrong = lines.slice(0, -20).filter((line) => /\berror: |\bFAILED\b/.test(line)).slice(0, 20)
  throw new Error([`${program} ${args[0] ?? ''} failed (${log})`, ...wrong, ...lines.slice(-20)].join('\n'))
}

/** Tells GitHub's workflow that this was made just now and is whole, so that it's kept for the next run. */
export function keep(what: 'app' | 'hermes') {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${what}=new\n`)
}

/** Asks until there's an answer. If there never is one, `what` is the error, with what last went wrong. */
export async function until<T>(what: string, seconds: number, ask: () => T | Promise<T>, every = 250) {
  const end = Date.now() + seconds * 1000
  for (let last: unknown; ; ) {
    try {
      const answer = await ask()
      if (answer) return answer as Exclude<T, false | null | undefined | void>
    } catch (error) {
      last = error
    }
    if (Date.now() > end) throw new Error(`${what}, after ${seconds} seconds${last ? `: ${(last as Error).message}` : ''}`)
    await sleep(every)
  }
}
