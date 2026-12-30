// A Murmur at home, for the apps to connect to: a Hermes with nothing in it yet, a model with scripted answers in place
// of a real one, and Murmur's server in front of them. Nobody's data, and no keys.
//
//   node dev/devices/home.ts      starts one on this computer, and says where it is

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openSocket } from '../../server/socket.ts'
import { startFakeModel, type Line } from '../../test/contract/fake-model.ts'
import { connectModel, kindOf, startMurmur } from '../../test/contract/harness.ts'
import { startHermes } from './hermes.ts'
import { atEnd, runLogged } from './sh.ts'

/** A Murmur somewhere, and what a script can have it do. */
export type Home = ReturnType<typeof homeAt> & {
  /** Its Hermes, for the desktop app, which connects to one itself. */
  hermes?: { url: string; username: string; password: string }
}

/** What a script can have the Murmur at `url` do. `ready` comes first, the first time. `lines` is what its agent knows to say. */
export function homeAt(url: string, lines: Map<string, Line>, ready = async () => {}) {
  let done: Promise<void> | undefined
  const settled = () => (done ??= ready())
  return {
    /** Where a browser on this machine opens it. */
    url,
    /** What the agent answers to these words, a word at a time, having called these tools. Anything else gets “pong” (test/contract/fake-model.ts has more). */
    answers(ask: string, text: string, title = ask, calls?: Line['calls']) {
      lines.set(ask, { text, title, delayMs: 40, calls })
    },
    /** Has a chat that's already there: what was asked, and what came back. */
    async chat(ask: string, text: string, title = ask) {
      await settled()
      lines.set(ask, { text, title })
      let [opened, finished] = [() => {}, () => {}]
      const [opening, finishing] = [new Promise<void>((resolve) => (opened = resolve)), new Promise<void>((resolve) => (finished = resolve))]
      const socket = openSocket(
        { socketUrl: async () => new URL(`${url.replace('http', 'ws')}/hermes/api/ws`) },
        { onEvent: (event) => void (event.type === 'message.complete' && finished()), onOpen: () => opened() },
      )
      await opening
      // Beside a simulator that's busy starting, it can take much longer than Murmur itself would wait.
      const { session_id } = await socket.call<{ session_id: string }>('session.create', { profile: 'default', source: 'desktop' }, 120_000)
      await socket.call('prompt.submit', { session_id, text: ask, profile: 'default' }, 120_000)
      await finishing
      socket.close()
    },
    /** A code to connect a phone with, as Settings › Devices gives. */
    async code() {
      await settled()
      const res = await fetch(`${url}/murmur/anywhere/code`, { method: 'POST', headers: { origin: url, 'content-type': 'application/json' }, body: '{}' })
      const { code } = (await res.json()) as { code?: string }
      if (!code) throw new Error(`No code to connect with: ${res.status}`)
      return code
    },
  }
}

/** Builds the pages of the Murmur in `checkout`, and answers where that is. */
export async function build(checkout: string, logs: string) {
  await runLogged(join(logs, 'build.log'), 'node', ['node_modules/vite/bin/vite.js', 'build'], { cwd: checkout })
  return checkout
}

/** Starts it all, keeping what each part logs in `logs`. Its Hermes can start while the Murmur in `checkout` is being built. */
export async function startHome(logs: string, checkout: string | Promise<string>): Promise<Home> {
  mkdirSync(logs, { recursive: true })
  const lines = new Map<string, Line>()
  const model = await startFakeModel(0, lines)
  atEnd(model.close)
  const [{ here, ...hermes }, from] = await Promise.all([startHermes(logs), checkout])
  const data = mkdtempSync(join(tmpdir(), 'murmur-data-'))
  atEnd(() => rmSync(data, { recursive: true, force: true }))
  // Through the library's makers' public relays, not Umbrel's: this is nobody's Murmur.
  const murmur = await startMurmur(hermes.url, data, { MURMUR_ANYWHERE_RELAYS: 'iroh' }, from)
  atEnd(async () => {
    writeFileSync(join(logs, 'murmur.log'), murmur.output())
    await murmur.stop()
  })
  await connectModel(murmur.url, `http://${here}:${model.port}/v1`)
  // One without a timezone gets it from Murmur, which then restarts it as soon as it's out of sight.
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
  await fetch(`${murmur.url}/hermes/api/config?profile=default`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ config: { timezone } }) })
  await kindOf(murmur.url)
  return { ...homeAt(murmur.url, lines), hermes }
}

if (import.meta.main) {
  const logs = 'test-results/devices/home'
  const home = await startHome(logs, build('.', logs))
  await home.chat('What can you help me with?', 'Anything you’d ask a good assistant.', 'What Murmur can do')
  console.log(`Murmur: ${home.url}\nA code for a phone: ${await home.code()}\nCtrl-C stops it.`)
}
