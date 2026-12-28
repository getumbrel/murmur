// Runs Murmur's apps on phones, tablets, a watch, a Mac or an umbrelOS, on GitHub's machines, with whatever is
// changed in this checkout. It waits, and brings back the pictures, the recordings and what went wrong.
//
//   node dev/devices/ask.ts iphone android                  the tour (dev/devices/tour.ts), on both
//   node dev/devices/ask.ts duo --script check.ts           a script of your own, from anywhere on this computer
//   node dev/devices/ask.ts iphone --before                 without the change too, to put side by side
//   node dev/devices/ask.ts iphone --branch new-home        starts from this branch on GitHub, and not from master
//   node dev/devices/ask.ts 52265431279                     waits for a run that's already been asked for
//
// Murmur's repository is public, and so is everything sent and everything that comes back (docs/DEVICES.md).

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { gzipSync } from 'node:zlib'
import { compare } from './compare.ts'
import { load } from './script.ts'
import { until } from './sh.ts'

const REPO = 'repos/getumbrel/murmur'
/** What GitHub takes with a request, all in all. */
const LIMIT = 65_535

const git = (args: string[]) => execFileSync('git', args, { maxBuffer: 1 << 28 })
const github = <Answer>(path: string, input?: object) => JSON.parse(String(execFileSync('gh', ['api', path, ...(input ? ['--input', '-'] : [])], { input: input && JSON.stringify(input), stdio: 'pipe' }))) as Answer
/** For all that comes after a run was asked for: it goes on without us, so a connection that drops is no reason to stop waiting. */
const patiently = <T>(ask: () => T) => until('GitHub doesn’t answer', 300, ask, 10_000)
const packed = (what: Buffer) => (what.length ? gzipSync(what, { level: 9 }).toString('base64') : '')

/** What's different here from `base`, committed or not. What git hasn't been told of stays here: it may be nobody else's business. */
function changeSince(base: string) {
  const strays = String(git(['ls-files', '--others', '--exclude-standard', ':/'])).trim()
  if (strays) console.log(`Left out, since git doesn’t know them (git add -N <file> puts one in):\n  ${strays.replaceAll('\n', '\n  ')}`)
  const change = git(['diff', '--binary', base])
  if (change.length) console.log(`On top of ${base.slice(0, 7)}, for anyone to see:\n${String(git(['diff', '--stat', base])).trimEnd()}`)
  return change
}

async function ask(devices: string[], { script, before, branch = 'master', name }: { script?: string; before?: boolean; branch?: string; name?: string }) {
  if (script) await load(readFileSync(script))
  git(['fetch', '--quiet', 'origin', branch])
  const commit = String(git(['merge-base', 'HEAD', 'FETCH_HEAD'])).trim()
  const inputs = {
    name: name ?? `${script ? 'A check' : 'The tour'} on ${devices.join(', ')}`,
    devices: JSON.stringify(devices),
    versions: JSON.stringify(before ? ['after', 'before'] : ['after']),
    commit,
    change: packed(changeSince(commit)),
    script: script ? packed(readFileSync(script)) : '',
  }
  const size = Object.values(inputs).join('').length
  if (size > LIMIT) throw new Error(`The change is too big to send along (${size} characters of ${LIMIT}). Push it to a branch, and add --branch <its name>.`)
  return github<{ workflow_run_id: number }>(`${REPO}/actions/workflows/devices.yml/dispatches`, { ref: branch, return_run_details: true, inputs }).workflow_run_id
}

type Job = { name: string; status: string; conclusion: string | null; started_at: string; completed_at: string | null }

/** Waits for each device to be done, and brings back what it has. */
async function bring(run: number) {
  const folder = join('test-results/devices', String(run))
  const done = new Set<string>()
  let failed = false
  let waited = ''
  for (;;) {
    const { jobs } = await patiently(() => github<{ jobs: Job[] }>(`${REPO}/actions/runs/${run}/jobs?per_page=100`))
    const waiting = jobs.filter(({ status }) => status === 'queued').map(({ name }) => name).join(', ')
    if (waiting && waiting !== waited) console.log(`Waiting for a machine: ${waiting}`)
    waited = waiting
    for (const job of jobs.filter(({ name, status }) => status === 'completed' && !done.has(name))) {
      done.add(job.name)
      failed ||= job.conclusion !== 'success'
      show(job, await download(run, job.name, join(folder, job.name)))
    }
    if (jobs.length && done.size === jobs.length) {
      await sideBySide(folder)
      return !failed
    }
    await sleep(10_000)
  }
}

/** Puts what it looked like before beside what it looks like now. */
async function sideBySide(folder: string) {
  for (const before of existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith(' before')) : []) {
    const after = join(folder, before.replace(/ before$/, ''))
    if (!existsSync(after)) continue
    console.log('\nBefore and after, side by side:')
    for (const file of await compare(join(folder, before), after)) console.log(`  ${file}`)
  }
}

async function download(run: number, name: string, to: string) {
  const { artifacts } = await patiently(() => github<{ artifacts: { id: number; name: string }[] }>(`${REPO}/actions/runs/${run}/artifacts?per_page=100`))
  const id = artifacts.find((one) => one.name === name)?.id
  if (!id) return
  mkdirSync(to, { recursive: true })
  const zip = `${to}.zip`
  writeFileSync(zip, await patiently(() => execFileSync('gh', ['api', `${REPO}/actions/artifacts/${id}/zip`], { maxBuffer: 1 << 30 })))
  execFileSync('unzip', ['-qo', zip, '-d', to])
  rmSync(zip)
  return to
}

function show({ name, conclusion, started_at, completed_at }: Job, folder: string | undefined) {
  const seconds = Math.round((Date.parse(completed_at!) - Date.parse(started_at)) / 1000)
  const file = folder && join(folder, 'results.json')
  const { about, error } = file && existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { about?: string; error?: string }) : {}
  console.log(`\n${conclusion === 'success' ? '✓' : '✗'} ${name}${about ? ` (${about})` : ''}, ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`)
  if (error) console.log(`  ${error}`)
  else if (conclusion !== 'success') console.log('  It never got to the end of the script: see its log on GitHub')
  if (folder) for (const one of readdirSync(folder).sort()) console.log(`  ${join(folder, one)}`)
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { script: { type: 'string' }, before: { type: 'boolean' }, branch: { type: 'string' }, name: { type: 'string' } },
})
if (!positionals.length) {
  console.error('Which devices? iphone, duo, ipad, watch, android, android-fold, android-tablet, mac or umbrelos (docs/DEVICES.md)')
  process.exit(2)
}
const earlier = Number(positionals[0])
const run = earlier || (await ask(positionals, values))
console.log(`https://github.com/getumbrel/murmur/actions/runs/${run}`)
process.exit((await bring(run)) ? 0 : 1)
