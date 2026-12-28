// Vitest global setup: one Hermes, one fake model and one Murmur server for the
// whole run, with the fake model connected as the main agent's model. Their
// logs land in test-results/contract/ (CI keeps them when a run fails).

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestProject } from 'vitest/node'
import { startFakeModel } from './fake-model'
import { MAIL_PLUGIN, connectModel, isUmbrelImage, kindOf, startHermes, startMurmur } from './harness'

declare module 'vitest' {
  export interface ProvidedContext {
    /** Murmur's server, which every test goes through. */
    murmur: string
    /** The fake model: `local` from the tests, `forHermes` from inside its container. */
    model: { local: string; forHermes: string }
    /** The Hermes container, directly (only the sign-in tests skip Murmur). */
    hermes: { image: string; version: string; url: string; webapp: string; container: string; kind: 'legacy' | 'gateway' }
  }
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
    await connectModel(murmur.url, forHermes)

    project.provide('murmur', murmur.url)
    project.provide('model', { local: `http://127.0.0.1:${model.port}`, forHermes })
    const kind = await kindOf(murmur.url)
    console.log(`Its chats are kept in its ${kind === 'gateway' ? 'gateway' : 'dashboard'}.`)
    project.provide('hermes', { image: hermes.image, version: hermes.version, url: hermes.url, webapp: hermes.webapp, container: hermes.name, kind })
  } catch (error) {
    await teardown()
    throw error
  }
  return teardown
}
