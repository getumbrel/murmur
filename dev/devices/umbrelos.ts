// Murmur as an app on umbrelOS, opened in a browser. All of umbrelOS runs in one container, and gets this checkout's
// Murmur from its app store: the package in umbrel/murmur, with an image built from here.

import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startFakeModel, type Line } from '../../test/contract/fake-model.ts'
import { connectModel, kindOf } from '../../test/contract/harness.ts'
import { Browser } from './browser.ts'
import { say } from './device.ts'
import { homeAt, type Home } from './home.ts'
import { atEnd, run, runLogged, until } from './sh.ts'

const NAME = 'murmur-umbrelos'
/** umbrelOS always downloads an app's image, so there's a registry next to it with this one in it. */
const REGISTRY = `${NAME}-images`
const IMAGE = 'localhost:18795/murmur'
const PASSWORD = 'murmur-on-umbrelos'

const inside = (...command: string[]) => run('docker', ['exec', NAME, ...command], { seconds: 600 })
const umbreld = (what: string, ...options: string[]) => inside('umbreld', 'client', what, ...options)

/** Starts an umbrelOS with Murmur on it. `version` is umbrelOS's. */
export async function startUmbrelOS(logs: string, version = '2.1.1'): Promise<{ home: Home; about: string }> {
  const image = `ghcr.io/getumbrel/umbrelos:${version}`
  const lines = new Map<string, Line>()
  const model = await startFakeModel(0, lines)
  atEnd(async () => {
    writeFileSync(join(logs, 'murmur.log'), await inside('docker', 'logs', '--tail', '2000', 'murmur_web_1').catch(String))
    await run('docker', ['rm', '--force', '--volumes', REGISTRY, NAME])
    await run('docker', ['volume', 'rm', NAME])
    await model.close()
  })
  say(`start umbrelOS ${version}, and build Murmur's image`)
  const building = runLogged(join(logs, 'docker-build.log'), 'docker', ['build', '--tag', IMAGE, '.'])
  building.catch(() => {})
  await runLogged(join(logs, 'umbrelos.log'), 'docker', ['pull', '--quiet', image])
  // 18794 is Murmur without umbrelOS's login in front, for this script alone.
  const ports = ['8080:80', '2000:2000', '18793:18793', '18794:18794', '18795:18795'].flatMap((port) => ['--publish', port])
  await run('docker', ['run', '--detach', '--name', NAME, '--hostname', NAME, '--privileged', '--cgroupns=private', '--volume', `${NAME}:/data`, ...ports, '--entrypoint', '/sbin/init', image])
  await run('docker', ['run', '--detach', '--name', REGISTRY, '--network', `container:${NAME}`, '--env', 'REGISTRY_HTTP_ADDR=:18795', 'registry:3'])
  await until('umbrelOS never started', 180, () => umbreld('user.register.mutate', '--name', 'tester', '--password', PASSWORD).then(() => true), 2000)
  const store = await until('umbrelOS has no app store', 180, () => inside('sh', '-c', 'ls -d /home/umbrel/umbrel/app-stores/getumbrel-umbrel-apps-github-*/murmur'), 2000)

  await building
  say('install Murmur')
  await runLogged(join(logs, 'docker-build.log'), 'docker', ['push', IMAGE])
  const parcel = mkdtempSync(join(tmpdir(), 'murmur-package-'))
  cpSync('umbrel/murmur', parcel, { recursive: true })
  const compose = join(parcel, 'docker-compose.yml')
  writeFileSync(compose, readFileSync(compose, 'utf8').replace(/image: ghcr\.io\/getumbrel\/murmur:\S+/, `image: ${IMAGE}`))
  // Right before it's installed: umbrelOS puts its own store back every few minutes. What's in it belongs to its user.
  await run('bash', ['-c', `tar --create --owner=1000 --group=1000 --directory "${parcel}" . | docker exec --interactive ${NAME} tar --extract --directory "${store}"`])
  await umbreld('apps.install.mutate', '--appId', 'murmur')
  await until('Murmur never started', 300, async () => /"?ready"?/.test(await umbreld('apps.state.query', '--appId', 'murmur')), 2000)

  // A way in past the login, which a script needs to have Murmur do things.
  const forward = "require('net').createServer((from) => { const to = require('net').connect(3000, process.argv[1]); from.pipe(to).pipe(from); for (const one of [from, to]) one.on('error', () => (from.destroy(), to.destroy())) }).listen(18794)"
  const address = await inside('docker', 'inspect', '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', 'murmur_web_1')
  await run('docker', ['exec', '--detach', NAME, 'node', '-e', forward, address])
  const url = 'http://localhost:18794'
  await until('Murmur never answered', 60, async () => (await fetch(`${url}/healthz`)).ok)

  /** What a person does first: choose the Hermes that comes with Murmur, and a model for it. */
  const ready = async () => {
    say('set up the Hermes that comes with it')
    const chosen = await fetch(`${url}/murmur/setup`, { method: 'POST', headers: { origin: url, 'content-type': 'application/json' }, body: JSON.stringify({ use: 'builtin' }) })
    if (!chosen.ok) throw new Error(`Couldn’t choose it: ${chosen.status} ${await chosen.text()}`)
    // This machine, from an app on that umbrelOS.
    const gateway = await run('docker', ['network', 'inspect', 'bridge', '--format', '{{(index .IPAM.Config 0).Gateway}}'])
    await until('The model never connected', 180, () => connectModel(url, `http://${gateway}:${model.port}/v1`).then(() => true), 2000)
    await kindOf(url)
  }

  return { home: homeAt(url, lines, ready), about: `umbrelOS ${version}` }
}

/** A browser on the same network, which has to log in to umbrelOS first. */
export class OnUmbrelOS extends Browser {
  constructor(out: string) {
    super('browser', out, 'http://localhost:18793')
  }

  override async connect() {
    say('log in to umbrelOS')
    await this.tap('Password')
    await this.type(PASSWORD)
    await this.tap('Open Murmur')
    await until('umbrelOS never let it in', 30, () => this.page(() => !location.pathname.startsWith('/app-auth')))
    await this.arrive()
  }
}
