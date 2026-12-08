// Vitest global setup: one Hermes, one fake model and one Murmur server for the
// whole run, with the fake model connected as the main agent's model. Their
// logs land in test-results/contract/ (CI keeps them when a run fails).

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestProject } from 'vitest/node'
import { MODELS, startFakeModel } from './fake-model'
import { MAIL_PLUGIN, isUmbrelImage, startHermes, startMurmur } from './harness'
import { chatModelOf } from '../../shared/chat-wire.ts'

declare module 'vitest' {
  export interface ProvidedContext {
    /** Murmur's server, which every test goes through. */
    murmur: string
    /** The fake model: `local` from the tests, `forHermes` from inside its container. */
    model: { local: string; forHermes: string }
    /** The Hermes container, directly (only the sign-in tests skip Murmur). */
    hermes: { image: string; version: string; url: string; container: string; kind: 'legacy' | 'gateway' }
  }
}

/** What one connection's first frame says of where the chats are (shared/chat-wire.ts). */
/** What a connection says first: where the chats are, or nothing if it's closed before it says (undefined). */
async function firstWord(murmur: string): Promise<'legacy' | 'gateway' | undefined> {
  const ws = new WebSocket(`${murmur.replace(/^http/, 'ws')}/hermes/api/ws`)
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve('legacy'), 65_000)
      ws.addEventListener('error', () => reject(new Error('Couldn’t reach Hermes’s socket')))
      ws.addEventListener('close', () => {
        clearTimeout(timer)
        resolve(undefined)
      })
      ws.addEventListener('message', (m) => {
        const frame = JSON.parse(String(m.data)) as { method?: string; params?: { type?: string; payload?: unknown } }
        if (frame.method !== 'event' || frame.params?.type !== 'gateway.ready') return
        clearTimeout(timer)
        resolve(chatModelOf(frame.params.payload))
      })
    })
  } finally {
    ws.close()
  }
}

/**
 * Where the Hermes under test keeps its chats. From 1.0 the dashboard hands
 * each connection to its gateway once it can reach it, holding it till then,
 * and closes it if it can't (a dashboard that can't run a gateway at all
 * keeps the chats itself). So ask until a connection is handed over, or the
 * dashboard says where they are.
 */
async function kindOf(murmur: string): Promise<'legacy' | 'gateway'> {
  const end = Date.now() + 180_000
  for (;;) {
    const kind = await firstWord(murmur).catch(() => undefined)
    if (kind === 'gateway' || (kind === 'legacy' && !(await handsOver(murmur)))) return kind
    if (Date.now() > end) return kind ?? 'legacy'
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
}

/** A 1.0 dashboard set to hand its chats to its gateway, which hasn't fallen back to keeping them itself. */
async function handsOver(murmur: string): Promise<boolean> {
  const status = (await (await fetch(`${murmur}/hermes/api/status`)).json().catch(() => ({}))) as {
    session_relay?: { mode?: string; state?: string } | null
  }
  return status.session_relay?.mode === 'gateway' && status.session_relay.state !== 'local'
}

const LOGS = 'test-results/contract'

export default async function setup(project: TestProject) {
  const model = await startFakeModel()
  const hermes = await startHermes().catch(async (error) => {
    await model.close()
    throw error
  })
  console.log(
    `Contract suite: Hermes ${hermes.version} (${hermes.image})${MAIL_PLUGIN === 'add' ? ', murmur-mail added by Murmur' : MAIL_PLUGIN ? `, with murmur-mail from ${MAIL_PLUGIN}` : ''}` +
      (isUmbrelImage(hermes.image) ? '' : '; what only Umbrel’s image adds is skipped'),
  )
  const dataDir = mkdtempSync(join(tmpdir(), 'murmur-contract-'))
  const murmur = await startMurmur(hermes.url, dataDir).catch(async (error) => {
    await Promise.all([hermes.stop(), model.close()])
    rmSync(dataDir, { recursive: true, force: true })
    throw error
  })

  const teardown = async () => {
    mkdirSync(LOGS, { recursive: true })
    writeFileSync(join(LOGS, 'hermes.log'), await hermes.logs())
    writeFileSync(join(LOGS, 'murmur.log'), murmur.output())
    await murmur.stop()
    await hermes.stop()
    await model.close()
    rmSync(dataDir, { recursive: true, force: true })
  }

  try {
    const forHermes = `http://host.docker.internal:${model.port}/v1`
    // What onboarding's connectLocal sends (src/state/models.ts).
    const res = await fetch(`${murmur.url}/hermes/api/providers/custom-endpoints`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: '', name: 'Fake model', base_url: forHermes, model: MODELS[0], models: MODELS, make_default: true }),
    })
    if (!res.ok) throw new Error(`Couldn’t connect the fake model: ${res.status} ${await res.text()}`)

    project.provide('murmur', murmur.url)
    project.provide('model', { local: `http://127.0.0.1:${model.port}`, forHermes })
    const kind = await kindOf(murmur.url)
    console.log(`Its chats are kept in its ${kind === 'gateway' ? 'gateway' : 'dashboard'}.`)
    project.provide('hermes', { image: hermes.image, version: hermes.version, url: hermes.url, container: hermes.name, kind })
  } catch (error) {
    await teardown()
    throw error
  }
  return teardown
}
