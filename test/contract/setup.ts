// Vitest global setup: a lane for each file that runs at once (vitest.config.ts),
// since some files change what all of a Hermes's agents share, such as the model.
// A lane is one Hermes, one fake model and one Murmur server, with the fake model
// connected as the main agent's model. Their logs land in test-results/contract/,
// in a folder per lane (CI keeps them when a run fails).

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestProject } from 'vitest/node'
import { startFakeModel } from './fake-model'
import { MAIL_PLUGIN, connectModel, isUmbrelImage, kindOf, startHermes, startMurmur } from './harness'

type Lane = {
  murmur: string
  model: { local: string; forHermes: string }
  hermes: { image: string; version: string; url: string; webapp: string; container: string; kind: 'legacy' | 'gateway' }
}

declare module 'vitest' {
  export interface ProvidedContext {
    /** A file takes the one it runs in (lane.ts). */
    lanes: Lane[]
  }
}

const LOGS = 'test-results/contract'

async function openLane(number: number): Promise<{ lane: Lane; close: () => Promise<void> }> {
  const model = await startFakeModel()
  const hermes = await startHermes(undefined, `murmur-contract-${process.pid}-${number}`).catch(async (error) => {
    await model.close()
    throw error
  })
  const dataDir = mkdtempSync(join(tmpdir(), 'murmur-contract-'))
  const murmur = await startMurmur(hermes.url, dataDir).catch(async (error) => {
    await Promise.all([hermes.stop(), model.close()])
    rmSync(dataDir, { recursive: true, force: true })
    throw error
  })

  const close = async () => {
    const logs = join(LOGS, String(number))
    mkdirSync(logs, { recursive: true })
    writeFileSync(join(logs, 'hermes.log'), await hermes.logs())
    writeFileSync(join(logs, 'murmur.log'), murmur.output())
    await murmur.stop()
    await hermes.stop()
    await model.close()
    rmSync(dataDir, { recursive: true, force: true })
  }

  try {
    const forHermes = `http://host.docker.internal:${model.port}/v1`
    await connectModel(murmur.url, forHermes)

    const { name: container, image, version, url, webapp } = hermes
    const lane = {
      murmur: murmur.url,
      model: { local: `http://127.0.0.1:${model.port}`, forHermes },
      hermes: { image, version, url, webapp, container, kind: await kindOf(murmur.url) },
    }
    return { lane, close }
  } catch (error) {
    await close()
    throw error
  }
}

export default async function setup(project: TestProject) {
  rmSync(LOGS, { recursive: true, force: true })
  const { config, state } = project.vitest
  // A file named on its own needs one.
  const numbers = Array.from({ length: Math.min(config.maxWorkers, state.getPaths().length) }, (_, i) => i + 1)
  const opening = await Promise.allSettled(numbers.map(openLane))
  const open = opening.flatMap((o) => (o.status === 'fulfilled' ? [o.value] : []))
  const teardown = async () => void (await Promise.all(open.map((o) => o.close())))
  const failed = opening.find((o) => o.status === 'rejected')
  if (failed) {
    await teardown()
    throw failed.reason
  }

  const { hermes } = open[0]!.lane
  console.log(
    `Contract suite: Hermes ${hermes.version} (${hermes.image})${MAIL_PLUGIN === 'add' ? ', murmur-mail added by Murmur' : MAIL_PLUGIN ? `, with murmur-mail from ${MAIL_PLUGIN}` : ''}` +
      (isUmbrelImage(hermes.image) ? '' : '; what only Umbrel’s image adds is skipped'),
  )
  console.log(`Its chats are kept in its ${hermes.kind === 'gateway' ? 'gateway' : 'dashboard'}.`)
  project.provide('lanes', open.map((o) => o.lane))
  return teardown
}
