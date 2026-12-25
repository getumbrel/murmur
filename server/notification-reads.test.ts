// Follow each turn through the watcher, sender and scheduler. At each
// read, miss it, let the next step happen before it returns, or both.
import { createECDH } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { it, expect, vi } from 'vitest'
import { createAskAgain } from './ask-again.ts'
import { useEnv } from './config.ts'
import { reload } from './connection.ts'
import { createNotifications } from './notifications.ts'
import { createWatcher } from './watch.ts'

// The files are real, but only their words matter here: replacing one makes
// the disk catch up, which adds up over thousands of them.
vi.mock('./atomic-file.ts', async (original) => ({
  ...(await original<typeof import('./atomic-file.ts')>()),
  writeAtomicSync(path: string, data: string) {
    rmSync(path, { force: true })
    writeFileSync(path, data)
  },
}))

const scripts = {
  reply: ['work', 'reply'],
  twice: ['work', 'reply', 'work', 'next'],
  approval: ['ask', 'work', 'reply', 'work', 'next'],
  moved: ['ask', 'move', 'reply', 'work', 'next'],
  direct: ['ask', 'reply', 'work', 'next'],
  retry: ['work', 'hold', 'retry', 'reply'],
  restart: ['hold', 'restart', 'cancel'],
  restore: ['hold', 'restore', 'cancel'],
  replaced: ['hold', 'look', 'renew', 'cancel'],
  unrelated: ['old', 'change', 'replace'],
  awayAsking: ['here', 'ask', 'away', 'work', 'reply'],
  away: ['here', 'work', 'reply', 'away'],
} as const
// A single look at each short transition, then three good polls.
const quick = {
  quick: ['old', 'replace', 'look', 'look'],
  quickTwice: ['old', 'replace', 'again'],
  replacement: ['old', 'named', 'look'],
  busyFast: ['work', 'reply', 'work', 'next'],
  directFast: ['ask', 'reply', 'work', 'next'],
  second: ['ask', 'other', 'work', 'reply'],
  missing: ['work', 'reply', 'absent', 'return'],
  initial: ['old', 'absent', 'return'],
  transient: ['work', 'reply', 'return'],
  awayFast: ['here', 'work', 'reply', 'away', 'work', 'next'],
  readLater: ['here', 'work', 'reply', 'away', 'look'],
  shortAsk: ['here', 'ask', 'away', 'work', 'reply'],
  seen: ['here', 'work', 'reply', 'away', 'ask', 'work', 'next'],
} as const
const all = { ...scripts, ...quick }
type Step = (typeof all)[keyof typeof all][number] | 'look'
type Fault = 'miss' | 'during' | 'both'
const origin = 'https://example.test'
const ec = createECDH('prime256v1')
ec.generateKeys()
const keys = { auth: Buffer.alloc(16, 1).toString('base64url'), p256dh: ec.getPublicKey('base64url') }
const target = { hermes: 'env', tag: 'murmur:chat:c' }
const ok = { status: 201, gone: false }
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

async function follow(steps: readonly Step[], position = -1, fault: Fault = 'miss', fast = false, stillOpen = false) {
  let workReads = 0
  const dir = mkdtempSync(join(tmpdir(), 'murmur-look-'))
  const file = () => join(dir, 'notes.json')
  const saved = () => join(dir, 'wait.json')
  useEnv({ DATA_DIR: dir, HERMES_URL: origin })
  reload()
  let step: Step
  const reads: string[] = []
  let next: Step | undefined
  let overlap: string | undefined
  let landing: Promise<void> | undefined
  // Take the snapshot first. Let the change reach the server, even if
  // it needs the very queue held by this read to finish installing.
  async function failed(name: string) {
    if (reads.push(step + '/' + name) - 1 !== position) return false
    if (fault !== 'miss') {
      // At the end of the script the next step is an unchanged look.
      const following = next ?? 'look'
      overlap = step + '/' + following
      await Promise.resolve()
      landing = advance(following)
      await tick()
    }
    return fault !== 'during'
  }
  const sent = { browser: [] as string[], apple: [] as string[], android: [] as string[] }
  const signed: (string | undefined)[] = []
  let now = Date.now()
  const row = { id: 'r', session_key: 'c', status: 'idle', turn_started_at: 100, message_count: 0 }
  const answer = (content: string, id = 2) => [
    { id: id - 1, role: 'user', content: 'Plan a trip', timestamp: now / 1000 - 2 },
    { id, role: 'assistant', content, timestamp: now / 1000, display_kind: content === 'Stopped' ? 'failed_turn' : undefined },
  ]
  let messages: ReturnType<typeof answer> = []
  let absent = false
  let request = { id: 'q', method: 'approval', params: {
    request_id: 'i', command: 'echo first', choices: ['once', 'deny'], pattern_key: 'recursive delete', pattern_keys: ['recursive delete'],
  } }
  let watcher!: ReturnType<typeof createWatcher>
  let scheduler!: ReturnType<typeof createAskAgain>
  let complete: (() => void) | undefined
  let restoring: Promise<void> | undefined
  function start() {
    const service = createNotifications({
      file, keepingWait: (h, c) => scheduler?.keeping(h, c),
      watch(_target, tell, changedChat, observed) {
        watcher = createWatcher({
          tell, changedChat, observed, now: () => now, pause: tick,
          call: async <T,>(name: string) => {
            const sessions = absent ? [] : [{ ...row }]
            const open = row.status === 'waiting' ? [request] : []
            if (await failed(name)) throw Error('offline')
            if (name === 'profiles.list') return { profiles: [{ name: 'atlas' }] } as T
            if (name === 'session.list') return { sessions: [{ id: 'c' }] } as T
            if (name === 'session.active_list') {
              // A poll saw work resume but the sender still sees the
              // approval, both before and after reading open requests.
              const waiting = stillOpen && step === 'work' && [2, 3].includes(++workReads)
              if (waiting && sessions.length) sessions[0].status = 'waiting'
              return { sessions } as T
            }
            if (name === 'session.events.since') return { open_requests: stillOpen ? [request] : open } as T
            throw Error(name)
          },
          get: async <T,>(path: string) => {
            const status = path === '/api/status'
            const snapshot = messages
            if (await failed(status ? 'status' : 'history')) return null
            return (status ? { version: '1.0.8' } : { messages: snapshot }) as T
          },
        })
        return { stop() {}, identity: watcher.identity, selection: watcher.selection, answer: watcher.answer }
      },
      push: async ({ endpoint }, body) => {
        const { live, notification } = JSON.parse(body)
        const to = endpoint.endsWith('/browser') ? sent.browser : sent.android
        to.push(live?.state ?? notification.body)
        return ok
      },
      update: async (_, state) => {
        sent.apple.push(state)
        return ok
      },
    })
    scheduler = timer(service)
    return service
  }
  function timer(service: ReturnType<typeof createNotifications>) {
    return createAskAgain({
      file: saved, tell: service.retry, now: () => now,
      hermes: () => ({
        canTryNow: async () => await failed('capability') ? undefined : true,
        read: async <T,>() => {
          await restoring
          const snapshot = messages
          return await failed('saved') ? null : { messages: snapshot } as T
        },
        open: ({ onOpen, onEvent }) => {
          queueMicrotask(onOpen)
          return {
            close() {},
            call: async <T,>(name: string, p = {} as Record<string, unknown>) => {
              if (name === 'session.resume') return { session_id: 'c', revision: 1, execution_generation: 1 } as T
              if (name === 'session.mutate' && messages.at(-1)?.content === 'Reply')
                throw Object.assign(Error('changed'), { data: { reason: 'stale_revision' } })
              if (name === 'prompt.submit') {
                row.status = 'working'
                const persisted_turn = { submission_id: p.submission_id, user_row_id: 3 }
                complete = () => onEvent({ type: 'message.complete', session_id: 'c', payload: { status: 'complete', persisted_turn } })
                return persisted_turn as T
              }
              return {} as T
            },
          }
        },
      }),
    })
  }
  let service = start()
  async function post(path: string, body: object) {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { origin } })
    let data: { device?: string; live?: { state: string; detail?: { wait?: { id: string } } } } = {}
    const res = { writeHead() { return this }, end(bytes: string) { if (bytes) data = JSON.parse(bytes) } }
    await service.handle(req as IncomingMessage, res as unknown as ServerResponse, '/murmur/' + path)
    return data
  }
  const register = (name: string) => post('notifications/devices', { subscription: { endpoint: origin + '/' + name, keys } })
  const apple = () => post('notifications/activities', { ...target, knows: 2, address: origin + '/live', key: Buffer.alloc(32, 1).toString('base64url') })
  let wait: string | undefined
  let holding: ReturnType<typeof scheduler.hold> | undefined
  const onDisk = (): string | undefined => messages.at(-1)?.content === 'Stopped' && existsSync(saved())
    ? JSON.parse(readFileSync(saved(), 'utf8')).held[0]?.id : undefined
  const read = async (press = false) => {
    const before = onDisk()
    const { live } = press ? await post('notifications/answers', { ...target, key: 'previous', choice: 'once' }) : await post('notifications/live', target)
    if (before && before === onDisk() && live) {
      expect(live.state).toBe('waiting')
      expect(live.detail?.wait?.id).toBe(before)
    }
    signed.push(live?.state)
  }
  async function advance(step: Step) {
    now += 500
    if (step === 'here' || step === 'away') await post('presence', { tab: 'one', here: step === 'here', gone: step === 'away' })
    if (step === 'absent') absent = true
    if (step === 'here' && fast) row.status = 'waiting'
    if (step === 'return' || step === 'move') {
      row.id = 'second'
      absent = false
    }
    if (step === 'other') request = { ...request, id: 'second', params: { ...request.params, request_id: 'second', command: 'echo second' } }
    if (step === 'named' || step === 'again') {
      messages = answer(step === 'named' ? 'Named' : 'Again')
      watcher.heard({ type: 'sessions.changed', payload: step === 'named' ? { changes: [{ session_ids: ['c'] }] } : {} })
    }
    if (step === 'work' || step === 'move') row.status = 'working'
    if (step === 'ask') row.status = 'waiting'
    if (step === 'old') messages = answer('Already there')
    if (step === 'replace') messages = answer('Replacement')
    if (step === 'change' || step === 'replace') watcher.heard({ type: 'sessions.changed', payload: {} })
    if (step === 'renew') {
      scheduler.cancel('env', 'c', wait)
      wait = undefined
    }
    if (step === 'hold' || step === 'renew') {
      row.status = 'idle'
      messages = answer('Stopped')
      row.message_count = 2
      const owner = scheduler
      holding = scheduler.hold('env', 'atlas', 'c', now + 600000, 1)
      const held = await holding
      if (owner !== scheduler) return
      if (!held) throw Error('Missing wait')
      wait = held.id
    }
    if (step === 'restart' || step === 'restore') {
      scheduler.stop()
      if (step === 'restore') {
        // The sender still has the previous scheduler's entry.
        scheduler = timer(service)
      } else {
        service.stop()
        service = start()
        await apple()
      }
      let release!: () => void
      restoring = new Promise((resolve) => { release = resolve })
      const resumed = scheduler.resume()
      await read()
      await read(true)
      release()
      await resumed
      await read()
      // The scheduler's next check after an unavailable read.
      if (!scheduler.list('env').length) await scheduler.changed('env', 'c')
    }
    if (step === 'cancel') {
      if (!wait && steps.includes('renew')) await holding
      scheduler.cancel('env', 'c', wait)
      wait = undefined
    }
    if (step === 'retry') {
      // A tap on a pending hold follows its receipt, just as on the page.
      if (!wait) await holding
      const result = await scheduler.tryNow('env', 'c', wait!)
      if (messages.at(-1)?.content !== 'Reply') expect(result).toBe('accepted')
      wait = undefined
    }
    if (step === 'reply' || step === 'next') {
      row.status = 'idle'
      messages = answer(step === 'reply' ? 'Reply' : 'Next answer', complete || steps.includes('retry') || step === 'next' ? 4 : 2)
      row.message_count = messages.at(-1)!.id
      complete?.()
      await tick()
    }
    row.message_count = messages.at(-1)?.id ?? 0
  }
  try {
    await register('browser')
    await apple()
    await post('notifications/activities', { ...target, knows: 2, device: (await register('android')).device })
    const plan: Step[] = fast ? [...steps, 'look', 'look', 'look'] : [...steps]
    for (const [index, action] of plan.entries()) {
      step = action
      next = plan[index + 1]
      if (!landing) await advance(step)
      else {
        await landing
        landing = undefined
      }
      for (let i = 0; i < (fast ? 1 : 3); i++) {
        try {
          await watcher.chats()
        } catch (error) {
          if (!(error instanceof Error && error.message === 'offline')) throw error
        }
        await tick()
        await tick()
      }
      await read()
      const { asked } = JSON.parse(readFileSync(file(), 'utf8'))
      if (!next || (!fast && !landing)) expect(asked?.length ?? 0).toBe(row.status === 'waiting' ? 1 : 0)
    }
    return { sent, reads, signed, overlap }
  } finally {
    scheduler.stop()
    service.stop()
    useEnv(process.env)
    rmSync(dir, { recursive: true, force: true })
  }
}

it.each(Object.entries(all))('keeps deliveries through a missed or late read during %s', async (name, steps) => {
  const fast = name in quick
  const clean = await follow(steps, -1, 'miss', fast)
  const notes = { ask: 'Wants to run “echo first”', other: 'Wants to run “echo second”', reply: 'Reply', next: 'Next answer',
    replace: 'Replacement', named: 'Named', again: 'Again' }
  // A later step can make the earlier one unobservable. For example,
  // a failed first poll can span the entire life of a question. Never
  // replay closed buttons. Compare the full sequence in each case.
  function deliveries(overlap: string | undefined, missedReply: boolean) {
    const { browser, apple, android } = clean.sent
    const allowed = [clean.sent]
    const skip = (words: string[], ...values: string[]) => {
      const left = [...words]
      for (const value of values) if (left.includes(value)) left.splice(left.indexOf(value), 1)
      return left
    }
    const omit = (note: string, ...states: string[]) => allowed.push({
      browser: skip(browser, note), apple: skip(apple, ...states), android: skip(android, note, ...states),
    })
    switch (overlap) {
      case 'hold/restart': case 'hold/restore':
        // A restart before installation has no saved wait.
        allowed.push({ browser, apple: [], android: [] })
        break
      case 'restart/cancel': case 'restore/cancel':
        // This is the same address, even if cancellation beat replay.
        allowed.push({ browser, apple: ['waiting', 'gone'], android: ['waiting', 'gone'] })
        break
      case 'hold/retry':
        omit('Stopped')
        // Once the wait has given way to work, the phone can receive
        // the same ordinary failure note as the browser.
        allowed.push({ browser, apple, android: ['waiting', 'working', 'Stopped', 'done', notes.reply] })
        break
      case 'retry/reply':
        // Another writer finished before this press could submit.
        omit('', 'working')
        allowed.push({ browser, apple: ['waiting', 'gone'], android: ['waiting', 'gone', notes.reply] })
        break
      case 'here/work': omit('', 'asking', 'working'); break
      case 'ask/other': omit(notes.ask, 'asking'); break
      case 'other/work':
        omit(notes.other, 'asking')
        omit(notes.other, 'asking', 'working')
        break
      case 'ask/move': case 'ask/work': case 'ask/reply':
        if (name === 'seen') omit(notes.ask)
        else {
          omit(notes.ask, 'asking', 'working')
          omit('', 'working')
        }
        break
      case 'work/reply': case 'move/reply': omit('', 'working'); break
      case 'away/work': case 'away/ask':
        if (browser[0] === notes.ask) {
          omit(notes.ask)
          omit(notes.ask, 'working')
          omit('', 'working')
        } else omit(notes.reply)
        break
      case 'replace/again': omit(notes.replace); break
      case 'reply/work': {
        // Only losing the idle inventory itself can hide this reply.
        // A later crossing changes when the card ends, never the note.
        if (missedReply) omit(notes.reply)
        const working = apple.includes('asking') && !apple.includes('working')
        const progress = working ? ['asking', 'working'] : skip(apple, 'done')
        allowed.push({
          browser: missedReply ? skip(browser, notes.reply) : browser,
          apple: [...progress, 'done'],
          android: [...progress, ...(missedReply ? [] : [notes.reply]), 'done', notes.next],
        })
        break
      }
    }
    return allowed
  }
  const expected = steps.flatMap((step) => step in notes ? [notes[step as keyof typeof notes]] : [])
  if (name === 'retry') expected.unshift('Stopped')
  expect(clean.sent.browser).toEqual(expected)
  expect(clean.signed.at(-1)).toBe('gone')
  for (const [index, read] of clean.reads.entries()) {
    for (const fault of ['miss', 'during', 'both'] as const) {
      const run = await follow(steps, index, fault, fast)
      expect(run.reads[index]).toBe(read)
      const missedReply = fault === 'both' && read === 'reply/session.active_list' && index === clean.reads.indexOf(read)
      expect(deliveries(run.overlap, missedReply), fault + ' ' + read + ' at ' + index).toContainEqual(run.sent)
      expect(run.signed.at(-1)).toBe('gone')
      if (fault === 'miss') for (const [i, state] of run.signed.entries()) if (state) expect(state).toBe(clean.signed[i])
    }
  }
}, 30000)

it('compares the question again when the sender still sees it open', async () => {
  const run = await follow(scripts.approval, -1, 'miss', false, true)
  expect(run.sent.browser).toEqual(['Wants to run “echo first”', 'Reply', 'Next answer'])
})

it('withholds idle through a restart with a stale predecessor', async () => {
  const { signed } = await follow(scripts.restore)
  expect(signed).toEqual(['waiting', undefined, undefined, 'waiting', 'waiting', 'gone'])
})
