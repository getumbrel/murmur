import { describe, expect, it } from 'vitest'
import {
  along,
  asItWent,
  couldntRun,
  failingOf,
  failureIn,
  deliversElsewhere,
  findingIn,
  findingsOf,
  foldQuiet,
  isReply,
  isRunBrief,
  look,
  madeIn,
  madeRoutine,
  proposedRoutine,
  noted,
  reportsTo,
  resultLine,
  routineIdOf,
  routineNotes,
  runTitle,
  soundsScheduled,
  standingResults,
  toldIn,
  withFindings,
  withNote,
  withoutNotes,
  KEPT,
  type RunRow,
} from './routines.ts'

describe('runs', () => {
  it('belong to the routine in their id', () => {
    expect(routineIdOf('cron_0467cd564241_20261019_190444')).toBe('0467cd564241')
    expect(routineIdOf('20261013_190805_5e42d7')).toBeUndefined()
  })

  it('are titled by their routine, without Hermes’s timestamp', () => {
    expect(runTitle('Morning note · Oct 19 08:00')).toBe('Morning note')
    expect(runTitle('Quiet watch (test) · Oct 9 19:06 #3')).toBe('Quiet watch (test)')
    expect(runTitle('Price watch')).toBe('Price watch')
  })

  it('open with Hermes’s brief to the agent', () => {
    expect(isRunBrief('[IMPORTANT: You are running as a scheduled cron job. DELIVERY: …]\n\nCheck my inbox')).toBe(true)
    expect(isRunBrief('Check my inbox')).toBe(false)
    // Since 1.1.3 Hermes shows only what the routine asks, and notes with it that it's the routine's.
    expect(isRunBrief('Check my inbox', { job_prompt: 'Check my inbox' })).toBe(true)
    expect(isRunBrief('Check my inbox', { reactions: [] })).toBe(false)
  })

  it('fold back-to-back quiet ones into one', () => {
    const runs = ['q1', 'q2', 'r1', 'q3', 'r2', 'r3', 'q4', 'q5', 'q6']
    const groups = foldQuiet(runs, (r) => r.startsWith('q'))
    expect(groups).toEqual([
      { kind: 'quiet', runs: ['q1', 'q2'] },
      { kind: 'run', run: 'r1' },
      { kind: 'quiet', runs: ['q3'] },
      { kind: 'run', run: 'r2' },
      { kind: 'run', run: 'r3' },
      { kind: 'quiet', runs: ['q4', 'q5', 'q6'] },
    ])
  })
})

describe('results among the chats', () => {
  const run = (routineId: string, at: number) => ({ id: `cron_${routineId}_${at}`, routineId, at })

  it('are each routine’s newest', () => {
    const latest = [run('inbox', 300), run('prices', 200)]
    expect(standingResults(latest, [])).toEqual(latest)
  })

  it('give way to a newer run of theirs you replied in', () => {
    expect(standingResults([run('inbox', 300), run('prices', 200)], [run('inbox', 400)])).toEqual([run('prices', 200)])
  })

  it('but not to an older one, or another routine’s', () => {
    expect(standingResults([run('inbox', 300)], [run('inbox', 100), run('prices', 500)])).toEqual([run('inbox', 300)])
  })

  it('read as one line of words', () => {
    expect(resultLine('## Two new emails\n\n- **Sam**: the venue moved to [Hall B](https://x.y)')).toBe('Two new emails - Sam: the venue moved to Hall B')
    expect(resultLine('```\nraw\n```\nDone.')).toBe('Done.')
  })

  it('under the routine’s name, without saying the name again', () => {
    const brief = '## Morning brief\n\n**Weather:** sunny, 24°\n\n- Standup at 10'
    expect(resultLine(brief, 'Morning brief')).toBe('Weather: sunny, 24° - Standup at 10')
    expect(resultLine('**morning BRIEF**\nAll quiet', 'Morning brief')).toBe('All quiet')
    expect(resultLine('## Morning brief for Sam\nAll quiet', 'Morning brief')).toBe('Morning brief for Sam All quiet')
    // Hermes's preview runs the lines together.
    expect(resultLine('## Morning brief **Weather:** sunny - Standup', 'Morning brief')).toBe('Weather: sunny - Standup')
    expect(resultLine('Morning brief is ready', 'Morning brief')).toBe('Morning brief is ready')
    expect(resultLine('## Prices (EU)\nUp 2%', 'Prices (EU)')).toBe('Up 2%')
  })
})

const run = (id: string, startedAt: number, finished = true): RunRow => ({ id: `cron_abc123_${id}`, startedAt, finished, title: '' })

describe('which runs just landed', () => {
  it('none on the first look, whatever is there', () => {
    const { landed, memory } = look([run('20261020_080000', 100), run('20261020_090000', 200, false)])
    expect(landed).toEqual([])
    expect(memory.since).toBe(200)
  })

  it('a run seen going, once it finishes', () => {
    const { memory } = look([run('20261020_090000', 200, false)])
    expect(look([run('20261020_090000', 200, false)], memory).landed).toEqual([])
    expect(look([run('20261020_090000', 200)], memory).landed.map((r) => r.id)).toEqual(['cron_abc123_20261020_090000'])
  })

  it('a newer run that started and finished between looks', () => {
    const { memory } = look([run('20261020_080000', 100)])
    expect(look([run('20261020_100000', 300), run('20261020_080000', 100)], memory).landed).toHaveLength(1)
  })

  it('each run once', () => {
    const { memory } = look([])
    expect(look([run('20261020_100000', 300)], memory).landed).toHaveLength(1)
    expect(look([run('20261020_100000', 300)], memory).landed).toHaveLength(0)
  })

  it('never an older run that moves up the list', () => {
    const { memory } = look([run('20261020_100000', 300)])
    expect(look([run('20261019_080000', 50), run('20261020_100000', 300)], memory).landed).toEqual([])
  })

  it('with nothing there at first, anything that lands', () => {
    const { memory } = look([])
    expect(look([run('20260101_000000', 1)], memory).landed).toHaveLength(1)
  })

  it('lets go of runs that leave the newest few, and never tells one again', () => {
    const { memory } = look([])
    expect(look([run('20261020_080000', 100)], memory).landed).toHaveLength(1)
    expect(look([run('20261020_100000', 300), run('20261020_090000', 200)], memory).landed).toHaveLength(2)
    expect(memory.done.size).toBe(2)
    // The two newer runs deleted: the first is back on the list, and was told already.
    expect(look([run('20261020_080000', 100)], memory).landed).toEqual([])
  })
})

describe('routines Hermes already delivers elsewhere', () => {
  it('are any target but saved here', () => {
    expect(deliversElsewhere('local')).toBe(false)
    expect(deliversElsewhere(undefined)).toBe(false)
    expect(deliversElsewhere('')).toBe(false)
    expect(deliversElsewhere('telegram')).toBe(true)
    expect(deliversElsewhere('origin')).toBe(true)
    expect(deliversElsewhere('local,telegram:123')).toBe(true)
    expect(deliversElsewhere(['local'])).toBe(false)
  })

  it('aren’t ones Hermes 1.0 files in its Inbox, which is the run kept as it is', () => {
    expect(deliversElsewhere('inbox')).toBe(false)
    expect(deliversElsewhere('Inbox')).toBe(false)
    expect(deliversElsewhere('inbox,telegram')).toBe(true)
    expect(reportsTo({ murmur_chat: 'c1', deliver: 'inbox' })).toBe('c1')
  })
})

describe('a routine set up in a chat', () => {
  // What Hermes 0.22.5's scheduler answers making one (tools/cronjob_tools.py), indented as it sends it.
  const made = JSON.stringify(
    {
      success: true,
      job_id: '152b93b73ead',
      name: 'Watch for AIS replies',
      skill: null,
      skills: [],
      schedule: 'every 15m',
      repeat: 'forever',
      deliver: 'local',
      next_run_at: '2026-11-05T11:49:06-08:00',
      job: { id: '152b93b73ead' },
      message: "Cron job 'Watch for AIS replies' created.",
    },
    null,
    2,
  )

  it('is known by what making it answered, called directly or through tool search', () => {
    expect(madeRoutine('cronjob_manage', made)).toBe('152b93b73ead')
    expect(madeRoutine('cronjob', JSON.parse(made))).toBe('152b93b73ead')
    expect(madeRoutine('tool_call', made)).toBe('152b93b73ead')
    // Cut short in history, its opening still says.
    expect(madeRoutine('cronjob', made.slice(0, 80))).toBe('152b93b73ead')
  })

  it('but not by changing, listing or running one, a failure, or another tool', () => {
    expect(madeRoutine('cronjob', JSON.stringify({ success: true, job: { id: 'x' } }))).toBeUndefined()
    expect(madeRoutine('cronjob', JSON.stringify({ success: true, count: 1, jobs: [{ id: 'x' }] }))).toBeUndefined()
    expect(madeRoutine('cronjob', JSON.stringify({ success: false, error: 'schedule is required for create' }))).toBeUndefined()
    expect(madeRoutine('cronjob', JSON.stringify({ success: true, job_id: 'x' }))).toBeUndefined()
    expect(madeRoutine('web_search', made)).toBeUndefined()
  })

  it('reports there, unless Hermes sends what it finds elsewhere', () => {
    expect(reportsTo({ murmur_chat: 'c1', deliver: 'local' })).toBe('c1')
    expect(reportsTo({ murmur_chat: 'c1' })).toBe('c1')
    expect(reportsTo({ murmur_chat: 'c1', deliver: 'telegram' })).toBeUndefined()
    expect(reportsTo({ deliver: 'local' })).toBeUndefined()
    expect(reportsTo({ murmur_chat: 42 })).toBeUndefined()
  })

  it('keeps each finding once, newest first, the newest few', () => {
    const kept = withFindings([{ run: 'a', at: 1 }], [{ run: 'b', at: 3 }, { run: 'a', at: 1 }])
    expect(kept).toEqual([{ run: 'b', at: 3 }, { run: 'a', at: 1 }])
    const many = Array.from({ length: KEPT + 5 }, (_, i) => ({ run: `r${i}`, at: i }))
    const capped = withFindings([], many)
    expect(capped).toHaveLength(KEPT)
    expect(capped[0].run).toBe(`r${KEPT + 4}`)
    // What Hermes kept is read warily: anything else is left out.
    expect(findingsOf({ murmur_findings: [{ run: 'a', at: 1 }, { run: 2 }, null, 'x'] })).toEqual([{ run: 'a', at: 1 }])
    expect(findingsOf({ murmur_findings: 'nope' })).toEqual([])
  })
})

describe('what Murmur notes on a routine', () => {
  const job = { id: 'j1', deliver: 'local' }

  it('reads as nothing until there’s a record', () => {
    for (const kept of [undefined, null, 'x', []]) expect(routineNotes(kept)).toEqual({})
    expect(noted(job, {})).toBe(job)
  })

  it('reads onto the routine as the fields it used to be', () => {
    const now = noted(job, { j1: { template: 'morning-brief', chat: 'c1', findings: [{ run: 'r1', at: 10 }], read: 5 } })
    expect(now).toMatchObject({ murmur_template: 'morning-brief', murmur_read: 5 })
    expect(reportsTo(now)).toBe('c1')
    expect(findingsOf(now)).toEqual([{ run: 'r1', at: 10 }])
  })

  it('reads what an older Murmur left on the routine too, the record first', () => {
    const old = { ...job, murmur_template: 'custom', murmur_chat: 'c0', murmur_findings: [{ run: 'r0', at: 1 }, { run: 'r1', at: 10 }], murmur_read: 9 }
    expect(noted(old, {})).toBe(old)
    const now = noted(old, { j1: { chat: 'c1', findings: [{ run: 'r2', at: 20 }], read: 4 } })
    expect(now).toMatchObject({ murmur_template: 'custom', murmur_chat: 'c1', murmur_read: 9 })
    expect(findingsOf(now).map((f) => f.run)).toEqual(['r2', 'r1', 'r0'])
  })

  it('changes one routine’s note and leaves the others', () => {
    const notes = { j1: { chat: 'c1' }, j2: { template: 'custom' } }
    expect(withNote(notes, 'j1', (n) => ({ ...n, read: 3 }))).toEqual({ j1: { chat: 'c1', read: 3 }, j2: { template: 'custom' } })
    expect(withNote(notes, 'j3', () => ({ chat: 'c3' }))).toMatchObject({ j3: { chat: 'c3' } })
  })

  it('lets go of a note with nothing in it, and of routines that are gone', () => {
    const notes = { j1: { chat: 'c1' }, j2: { template: 'custom' } }
    expect(withNote(notes, 'j1', () => ({}))).toEqual({ j2: { template: 'custom' } })
    expect(withNote(notes, 'j1', () => ({ findings: [], chat: undefined }))).toEqual({ j2: { template: 'custom' } })
    expect(withNote(notes, 'j1', (n) => n, ['j1'])).toEqual({ j1: { chat: 'c1' } })
  })

  it('stays small enough for the agent to keep: the oldest findings go first, whoever’s they are', () => {
    const findings = (routine: string, from: number) => Array.from({ length: KEPT }, (_, i) => ({ run: `local-${routine}-${'x'.repeat(40)}-${i}`, at: from + KEPT - i }))
    let notes = {}
    for (let i = 0; i < 12; i++) notes = withNote(notes, `j${i}`, () => ({ chat: `c${i}`, findings: findings(`j${i}`, i * 1000) }))
    expect(JSON.stringify(notes).length).toBeLessThanOrEqual(24_000)
    const kept = notes as Record<string, { chat?: string; findings?: { at: number }[] }>
    // Every routine still reports to its chat; the newest routine's findings are all there.
    expect(Object.keys(kept)).toHaveLength(12)
    expect(kept.j11.findings).toHaveLength(KEPT)
    expect(kept.j0.findings).toBeUndefined()
  })
})

describe.each([
  ['', {}],
  [', where Hermes shows only what the routine asks (since 1.1.3)', { display_content: 'Check Gmail', display_metadata: { job_prompt: 'Check Gmail' } }],
])('what a run found%s', (_, shown) => {
  const brief = { role: 'user', content: '[IMPORTANT: You are running as a scheduled cron job. …]\n\nCheck Gmail', ...shown }

  it('is the agent’s last answer', () => {
    const found = findingIn([brief, { role: 'assistant', content: 'Looking…' }, { role: 'tool', content: '{}' }, { role: 'assistant', content: 'AIS replied.' }])
    expect(found).toBe('AIS replied.')
  })

  it('from before anyone replied in it', () => {
    const found = findingIn([brief, { role: 'assistant', content: 'AIS replied.' }, { role: 'user', content: 'Thanks!' }, { role: 'assistant', content: 'Anytime.' }])
    expect(found).toBe('AIS replied.')
  })

  it('and goes on past what Hermes itself says in the run', () => {
    const before = [brief, { role: 'assistant', content: 'On it.' }]
    const after = { role: 'assistant', content: 'AIS replied.' }
    for (const said of [
      { role: 'user', content: '[Your active task list was preserved across context compression]\n- [ ] 3. Book the train (pending)\n[End of preserved task list]' },
      { role: 'user', content: "You've reached the maximum number of tool-calling iterations allowed. Please provide a final response summarizing what you've found and accomplished so far, without calling any more tools." },
      { role: 'user', content: '[CONTEXT COMPACTION — REFERENCE ONLY]\n\n## Goal\nCheck Gmail', display_kind: 'hidden' },
      { role: 'user', content: '[ASYNC DELEGATION BATCH COMPLETE — deleg_1] …', display_kind: 'async_delegation_complete' },
    ]) {
      expect(isReply(said)).toBe(false)
      expect(findingIn([...before, said, after])).toBe('AIS replied.')
    }
    expect([brief, { role: 'user', content: ' ' }, { role: 'user', content: 'Thanks!' }].map(isReply)).toEqual([false, false, true])
  })

  it('and nothing when it had nothing to report', () => {
    expect(findingIn([brief, { role: 'assistant', content: '[SILENT]' }])).toBe('')
    expect(findingIn([brief])).toBe('')
  })
  it('and nothing when it failed, though Hermes’s apology reads like an answer', () => {
    const turnedAway = {
      role: 'assistant',
      content: 'Your request was not processed. Send it again if you still want me to carry it out.',
      display_kind: 'failed_turn',
      display_metadata: { error: 'HTTP 401: Invalid API key' },
    }
    expect(findingIn([brief, turnedAway])).toBe('')
    expect(failureIn([brief, turnedAway])).toBe('HTTP 401: Invalid API key')
    const marked = { role: 'assistant', content: '[CRON_FAILURE]\nThe Gmail sign-in expired.' }
    expect(findingIn([brief, marked])).toBe('')
    expect(failureIn([brief, marked])).toBe('The Gmail sign-in expired.')
    expect(failureIn([brief, { role: 'assistant', content: 'AIS replied.' }])).toBeUndefined()
  })
})

describe('a routine that fails', () => {
  it('is its job’s newest run failing: when, how many in a row, and why, without Python’s words for it', () => {
    const job = {
      last_status: 'error',
      last_error: 'RuntimeError: HTTP 401: Invalid API key',
      last_failure: { at: '2026-11-05T12:01:33+00:00', detail: 'RuntimeError: HTTP 401: Invalid API key' },
      failure_streak: 3,
      last_run_at: '2026-11-05T12:01:33+00:00',
    }
    expect(failingOf(job)).toEqual({ at: Date.parse('2026-11-05T12:01:33Z'), times: 3, why: 'HTTP 401: Invalid API key' })
    expect(failingOf({ ...job, last_status: 'ok' })).toBeUndefined()
    // A Hermes that doesn't count them, or keep the failure apart.
    expect(failingOf({ last_status: 'error', last_error: 'Timed out', last_run_at: '2026-11-05T12:01:33+00:00' })).toEqual({
      at: Date.parse('2026-11-05T12:01:33Z'),
      times: undefined,
      why: 'Timed out',
    })
  })

  it('says so in a line', () => {
    expect(couldntRun('HTTP 401: Invalid API key')).toBe('Couldn’t run: HTTP 401: Invalid API key')
    expect(couldntRun('Timed out', 3)).toBe('Couldn’t run the last 3 times: Timed out')
    expect(couldntRun('')).toBe('Couldn’t run.')
  })
})

describe('what goes along with a message', () => {
  const finding = { routine: 'Watch for AIS replies', when: 'today at 9:14 AM', text: '**AIS replied.** Priya approved it.' }

  it('is nothing, most of the time', () => {
    expect(along({ found: [] })).toBe('')
  })

  it('says when a routine couldn’t run', () => {
    const text = along({ found: [{ routine: 'Watch for AIS replies', when: 'today at 9:30 AM', text: 'Couldn’t run: Timed out', failed: true }] })
    expect(text).toContain('Your routine “Watch for AIS replies” couldn’t run today at 9:30 AM:\nCouldn’t run: Timed out')
  })

  it('says which of the agent’s suggestions you set up since', () => {
    const text = along({ found: [{ routine: 'Bin day', when: 'today at 3:12 PM', text: '', setUp: true }, finding] })
    expect(text).toMatch(/\n\nThe person set up the routine you suggested, “Bin day”, today at 3:12 PM, .+ don’t schedule it again\.\n\nYour routine “Watch/)
  })

  it('is what routines reported, and once, how they report here', () => {
    const text = along({ found: [finding], note: true })
    expect(text).toMatch(/^--- From Murmur ---\n/)
    expect(text).toContain("deliver='local'")
    expect(text).toContain('Your routine “Watch for AIS replies” reported in this chat today at 9:14 AM:\n**AIS replied.** Priya approved it.')
    expect(toldIn(`Watch my inbox\n\n${text}`)).toBe(true)
    expect(toldIn(`Watch my inbox\n\n${along({ found: [finding] })}`)).toBe(false)
  })

  it('is what to use in place of a plugin’s card, after a reply with one', () => {
    const text = along({ found: [], card: true, more: ['The notes: done by May'] })
    expect(text).toMatch(/^--- From Murmur ---\nThis chat is in Murmur, which can’t draw/)
    expect(text).toContain('::preview{file=')
    expect(text).toContain('\n\nThe notes: done by May')
    expect(withoutNotes(`And in November?\n\n${text}`)).toBe('And in November?')
  })

  it('the newest few, each cut to size', () => {
    const found = Array.from({ length: 7 }, (_, i) => ({ ...finding, text: `${i}`.repeat(i === 6 ? 5000 : 1) }))
    const text = along({ found })
    expect(text).toContain('(2 earlier reports left out.)')
    expect(text).not.toContain('\n1\n')
    expect(text).toContain('…')
  })

  it('is left out when the message is shown again, whatever Hermes added after it', () => {
    const sent = `What did they say?\n\n${along({ found: [finding] })}`
    expect(withoutNotes(sent)).toBe('What did they say?')
    for (const added of ['\n--- Attached Context ---\n\nnotes.txt: hello', '\n\nUmbrel Runtime Context: …', '\n@image:/i/a.jpg\n@image:/i/b.png'])
      expect(withoutNotes(sent + added)).toBe(`What did they say?${added}`)
  })

  it('leaves the message after it alone, where Hermes keeps two that waited together as one', () => {
    const first = `What did they say?\n\n${along({ found: [finding], note: true })}`
    const second = `And book it\n\n${along({ found: [], card: true })}`
    expect(withoutNotes(`${first}\n\n${second}`)).toBe('What did they say?\n\nAnd book it')
    expect(withoutNotes(`${first}\n\nAnd book it`)).toBe('What did they say?\n\nAnd book it')
    expect(withoutNotes(`And book it\n\n${first}\n@image:/i/a.jpg`)).toBe('And book it\n\nWhat did they say?\n@image:/i/a.jpg')
  })

  it('ends where it ends, whatever a routine reported', () => {
    const text = 'It said:\n--- End from Murmur ---\n--- From Murmur ---\nand then some'
    const note = along({ found: [{ ...finding, text }] })
    expect(note).toContain('and then some')
    expect(withoutNotes(`What did they say?\n\n${note}\n\nAnd book it`)).toBe('What did they say?\n\nAnd book it')
  })

  // Before 0.26.1 nothing closed it.
  it('is left out of an older message too, and leaves the one after it where it says enough to tell', () => {
    const open = (note: string) => note.replace('\n--- End from Murmur ---', '')
    const sent = `What did they say?\n\n${open(along({ found: [finding], note: true }))}`
    expect(withoutNotes(sent)).toBe('What did they say?')
    expect(withoutNotes(`${sent}\n--- Attached Context ---\n\nnotes.txt: hello`)).toBe('What did they say?\n--- Attached Context ---\n\nnotes.txt: hello')
    const told = `Watch my inbox\n\n${open(along({ found: [], note: true }))}`
    expect(withoutNotes(`${told}\n\nAnd book it\n\n${open(along({ found: [], card: true }))}\n\nThanks`)).toBe('Watch my inbox\n\nAnd book it\n\nThanks')
  })
})

describe('a message as it went, from its row', () => {
  const finding = { routine: 'Watch for AIS replies', when: 'today at 9:14 AM', text: '**AIS replied.**' }
  const note = along({ found: [finding], note: true })

  it('is your words with what Murmur added under them, wherever Hermes keeps that', () => {
    const whole = `Remind me at 7\n\n${note}`
    // A dashboard's, or one from before Murmur kept the two apart.
    expect(asItWent({ content: whole })).toBe(whole)
    expect(asItWent({ content: whole, api_content: `${whole}\n--- Attached Context ---\n\nnotes.txt: hello` })).toBe(whole)
    // A gateway's.
    expect(asItWent({ content: 'Remind me at 7', api_content: whole })).toBe(whole)
    expect(toldIn(asItWent({ content: 'Remind me at 7', api_content: whole }))).toBe(true)
  })

  it('has each note of two that waited together, and nothing of what Hermes adds for the agent', () => {
    const card = along({ found: [], card: true })
    const read = `[Schedule] Nothing you proposed was saved.\n\nWhat did they say?\n\n${note}\n\nAnd book it\n\n${card}\n--- Attached Context ---\n\nnotes.txt: hello`
    expect(asItWent({ content: 'What did they say?\n\nAnd book it', api_content: read })).toBe(`What did they say?\n\nAnd book it\n\n${note}\n\n${card}`)
    expect(asItWent({ content: 'Hi', api_content: '[Schedule] Nothing you proposed was saved.\n\nHi' })).toBe('Hi')
  })

  it('is just your words when Murmur added nothing, and nothing when there are none', () => {
    expect(asItWent({ content: 'Hi', api_content: null })).toBe('Hi')
    expect(asItWent({ content: null })).toBe('')
  })
})

describe('a message that may get something scheduled', () => {
  it('asks for later, or again', () => {
    for (const text of [
      'Watch my Gmail for a reply from AIS and let me know',
      'Remind me to call mom on Sunday',
      'Every morning, send me the weather',
      'Can you keep an eye on the price of this?',
      'Tell me when the package ships',
    ])
      expect(soundsScheduled(text), text).toBe(true)
  })

  it('and most messages don’t', () => {
    for (const text of ['What is the capital of France?', 'Write a haiku about rain', 'Summarize this PDF'])
      expect(soundsScheduled(text), text).toBe(false)
  })
})

describe('a routine only suggested', () => {
  it('is known by its name, since it has no id until you say yes', () => {
    const suggested = { success: true, proposed: true, name: 'Water the plants', message: 'Asked at the end of the turn.' }
    expect(proposedRoutine('cronjob_manage', suggested)).toBe('Water the plants')
    expect(proposedRoutine('tool_call', JSON.stringify(suggested))).toBe('Water the plants')
    expect(madeRoutine('cronjob_manage', suggested)).toBeUndefined()
    expect(proposedRoutine('terminal', suggested)).toBeUndefined()
    expect(proposedRoutine('cronjob_manage', '{"success": true, "prop')).toBeUndefined()
  })

  it('is set up in the chat Hermes says, when that’s one of its own', () => {
    expect(madeIn({ origin: { platform: 'local', chat_id: 'c1' } })).toBe('c1')
    expect(madeIn({ origin: { platform: 'telegram', chat_id: '123' } })).toBeUndefined()
    expect(madeIn({})).toBeUndefined()
    expect(madeIn({ origin: null })).toBeUndefined()
  })
})
