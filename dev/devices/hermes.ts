// A Hermes with nobody's data in it, for the Murmur in home.ts. Several can be on at once.
//
// It's one of someone's own, installed by its own installer and not from Murmur's image, because GitHub's Macs can't
// run Docker. Where HERMES_IMAGE names an image it's that one instead, in Docker. The one that comes with Murmur on
// umbrelOS is in umbrelos.ts.

import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { freePort, HERMES_PASSWORD, HERMES_USERNAME, startHermes as startContainer } from '../../test/contract/harness.ts'
import { atEnd, keep, run, runLogged, until } from './sh.ts'

/** Starts one, keeping what it logs in `logs`. `here` is what this machine is called from where it runs. */
export async function startHermes(logs: string) {
  const { url, here } = await (process.env.HERMES_IMAGE ? fromImage(logs) : fromSource(logs))
  return { url, here, username: HERMES_USERNAME, password: HERMES_PASSWORD }
}

let containers = 0

async function fromImage(logs: string) {
  const name = `murmur-devices-${process.pid}-${++containers}`
  atEnd(() => run('docker', ['rm', '--force', '--volumes', name]))
  const { url, logs: said } = await startContainer(undefined, name)
  atEnd(async () => writeFileSync(join(logs, 'hermes.log'), await said()))
  return { url, here: 'host.docker.internal' }
}

/** The Hermes that ships with Murmur, by its own version: the image's `v1.1.1-2` is Hermes 1.1.1. */
export function hermesVersion() {
  const compose = readFileSync('umbrel/murmur/docker-compose.yml', 'utf8')
  const found = compose.match(/hermes-agent-umbrel:(v\d+\.\d+\.\d+)/)?.[1]
  if (!found) throw new Error('No Hermes in umbrel/murmur/docker-compose.yml')
  return found
}

const temporary = process.env.RUNNER_TEMP ?? tmpdir()
/** Where it's installed on this computer. That takes a minute or two, so it stays there, and GitHub's machines keep it for the next run. */
const place = () => join(temporary, 'murmur-hermes', hermesVersion())

/** Takes hold of what only one run can have at a time, unless one that's still going has it. */
function take(file: string) {
  try {
    writeFileSync(file, String(process.pid), { flag: 'wx' })
    return true
  } catch {
    try {
      process.kill(Number(readFileSync(file, 'utf8')), 0)
    } catch {
      rmSync(file, { force: true })
    }
    return false
  }
}

/** Installs it, unless it's there from before or another run is just installing it. */
export async function installHermes(log: string) {
  const [source, home, done] = [join(place(), 'source'), join(place(), 'home'), join(place(), 'done')]
  const busy = `${place()}.busy`
  mkdirSync(dirname(busy), { recursive: true })
  await until('Another run is installing Hermes, and never finishes', 600, () => existsSync(done) || take(busy))
  if (existsSync(done)) return
  rmSync(place(), { recursive: true, force: true })
  await runLogged(log, 'git', ['clone', '--quiet', '--depth=1', '--branch', hermesVersion(), 'https://github.com/NousResearch/hermes-agent.git', source])
  // Its installer, but for the parts with a page to build or a question to ask.
  for (const stage of ['venv', 'python-deps', 'config']) {
    const args = ['scripts/install.sh', '--dir', source, '--hermes-home', home, '--non-interactive', '--skip-browser', '--skip-computer-use', '--stage', stage]
    await runLogged(log, 'bash', args, { env: { ...process.env, HERMES_HOME: home, HERMES_DISABLE_LAZY_INSTALLS: '1', CI: '1' }, cwd: source })
  }
  // What it downloaded, and has unpacked since.
  rmSync(join(home, 'cache'), { recursive: true, force: true })
  writeFileSync(done, '')
  rmSync(busy)
  keep('hermes')
}

/** Makes a home as the installer left it, for one Hermes to live in. What's big in the installed one is used from there. */
function furnish(home: string) {
  mkdirSync(home)
  const installed = join(place(), 'home')
  for (const name of readdirSync(installed)) {
    if (name === 'installs') symlinkSync(join(installed, name), join(home, name))
    // It knows where its tools are. A link to them would have it take this home for theirs, and stop working once it's gone.
    else if (name !== 'tools') cpSync(join(installed, name), join(home, name), { recursive: true })
  }
}

let installing: Promise<void> | undefined

async function fromSource(logs: string) {
  await (installing ??= installHermes(resolve(logs, 'hermes-install.log')))
  const folder = mkdtempSync(join(temporary, 'murmur-hermes-'))
  atEnd(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }))
  const [home, web] = [join(folder, 'home'), join(folder, 'web')]
  furnish(home)
  // Murmur never opens Hermes's own pages, so they aren't built.
  mkdirSync(web)
  writeFileSync(join(web, 'index.html'), '<!doctype html><title>Hermes</title>')
  const env = {
    ...process.env,
    HERMES_HOME: home,
    HERMES_WEB_DIST: web,
    HERMES_DISABLE_LAZY_INSTALLS: '1',
    HERMES_DASHBOARD_BASIC_AUTH_USERNAME: HERMES_USERNAME,
    HERMES_DASHBOARD_BASIC_AUTH_PASSWORD: HERMES_PASSWORD,
  }
  const start = (name: string, args: string[]) => {
    const log = openSync(join(logs, `${name}.log`), 'w')
    // A group of its own, since each starts others.
    const child = spawn(join(place(), 'source/.hermes/bin/hermes'), args, { env, stdio: ['ignore', log, log], detached: true })
    const gone = once(child, 'exit')
    const stop = (how: NodeJS.Signals) => {
      try {
        process.kill(-child.pid!, how)
      } catch {
        // It's gone already.
      }
    }
    atEnd(async () => {
      stop('SIGTERM')
      const enough = setTimeout(stop, 5000, 'SIGKILL')
      await gone
      clearTimeout(enough)
    })
  }
  const port = await freePort()
  start('hermes-gateway', ['gateway', 'run'])
  // A dashboard that finds no gateway starts its own, which runs no routines and stays on when this is over.
  await until(`Hermes’s gateway didn’t start (${logs})`, 60, () => existsSync(join(home, 'gateway.pid')), 50)
  start('hermes', ['dashboard', '--host', '0.0.0.0', '--port', String(port), '--no-open'])
  const url = `http://127.0.0.1:${port}`
  await until(`Hermes didn’t start (${logs})`, 120, async () => ((await (await fetch(`${url}/api/status`)).json()) as { gateway_running?: boolean }).gateway_running, 500)
  return { url, here: '127.0.0.1' }
}
