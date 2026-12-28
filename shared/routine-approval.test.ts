// The cards are Hermes's own, word for word: 1.1.1's, and 1.1.2's for what it offers (test/contract/routines.contract.ts meets them live).
import { describe, expect, it } from 'vitest'
import { approvalText } from './approval-text.ts'
import { liveAsk, pageAsk } from './live.ts'
import { askText } from './notes.ts'
import { changedSchedule, isOffer, keeping, keptOf, readRoutineApproval, routineAskLine } from './routine-approval.ts'

const NOW = Date.UTC(2026, 11, 25, 12)
const read = (command: string, description: string, jobs?: unknown) => readRoutineApproval({ command, description, jobs }, NOW)
const why = '\nWhy: you said "Remind me to water the plants every morning"'

const PLANTS =
  '"Water the plants" (0 8 * * *, first run Sat Dec 26 08:00 UTC, runs until you stop it): Remind me to water the plants.; only looks things up, never acts; runs on your main model, Fake Small; results go to inbox'
const RENT =
  '"Pay rent" (0 9 1 * *, first run Fri Jan 01 09:00 UTC, runs until you stop it): Remind me to pay the rent.; only looks things up, never acts; runs on your main model, Fake Small; results go to inbox'
const one = { command: '<cronjob_manage> (schedule "Water the plants")', description: `Schedule ${PLANTS}${why}` }
const two = {
  command: '<cronjob_manage> (schedule "Water the plants")',
  description: `Schedule these 2 jobs:\n1. ${PLANTS}\n2. ${RENT}${why}`,
  jobs: [
    { index: 1, name: 'Water the plants', summary: PLANTS },
    { index: 2, name: 'Pay rent', summary: RENT },
  ],
}
const change = {
  command: '<cronjob_manage> (change "Tea")',
  description: `Change "Tea": prompt: Remind me about tea -> Remind me about green tea; schedule: 0 16 * * * -> 30 16 * * 1-5; next run Mon Dec 28 16:30 UTC${why}`,
}

describe('a routine to set up', () => {
  it('is its name, when it runs and what it does, without what Hermes adds', () => {
    expect(read(one.command, one.description)).toEqual({
      kind: 'new',
      pick: false,
      routines: [{ name: 'Water the plants', schedule: { kind: 'cron', expr: '0 8 * * *' }, first: '2026-12-26T08:00Z', prompt: 'Remind me to water the plants.', tools: [] }],
    })
  })

  it('says what it may use, and where else it sends what it finds', () => {
    const asked = (tail: string) => {
      const found = read('<cronjob_manage> (schedule "Inbox")', `Schedule "Inbox" (every 30m, runs until you stop it): Read my email; ${tail}${why}`)
      return found?.kind === 'new' ? found.routines[0] : undefined
    }
    expect(asked('tools: terminal, web; runs on your main model, X; results go to inbox')).toMatchObject({
      schedule: { kind: 'interval', minutes: 30 }, prompt: 'Read my email', tools: ['terminal'],
    })
    expect(asked('tools: every toolset cron jobs get; results go to inbox')?.tools).toBe('all')
    expect(asked('tools: web and your MCP servers; results go to inbox')?.tools).toEqual(['mcp'])
    expect(asked('tools: your MCP servers; results go to inbox')?.tools).toEqual(['mcp'])
    expect(asked('tools: none; results go to telegram:123, inbox')).toMatchObject({ tools: [], sendsTo: 'telegram:123' })
  })

  it('keeps a request whole, whatever it says', () => {
    const prompt = 'Tell me: a; tools: b\nWhy: because "x" (0 8 * * *): y'
    const found = read('<cronjob_manage> (schedule "Odd")', `Schedule "Odd" (0 8 * * *, first run Sat Dec 26 08:00 UTC): ${prompt}; only looks things up, never acts; results go to inbox${why}`)
    expect(found).toMatchObject({ routines: [{ name: 'Odd', prompt, tools: [] }] })
    // And words Hermes puts another way some day are all there to read.
    expect(read('<cronjob_manage> (schedule "New")', 'Schedule something said differently')).toMatchObject({ routines: [{ name: 'New', prompt: 'something said differently' }] })
  })

  it('knows the day it first runs across a new year, and one that runs once', () => {
    expect(read(two.command, two.description, two.jobs)).toMatchObject({ pick: true, routines: [{ first: '2026-12-26T08:00Z' }, { name: 'Pay rent', first: '2027-01-01T09:00Z' }] })
    expect(read('<cronjob_manage> (schedule "Call")', `Schedule "Call" (once, Sat Dec 26 15:30 UTC): Remind me to call; only looks things up, never acts; results go to inbox${why}`)).toMatchObject({
      routines: [{ schedule: { kind: 'once', run_at: '2026-12-26T15:30Z' }, first: '2026-12-26T15:30Z' }],
    })
  })
  it('knows a schedule in the agent’s own words, as Hermes takes them', () => {
    const asked = (when: string) => {
      const found = read('<cronjob_manage> (schedule "News")', `Schedule "News" (${when}, first run Mon Dec 28 08:00 UTC, 3 runs, last Wed Dec 30 08:00 UTC): Sum up the news; only looks things up, never acts; results go to inbox${why}`)
      return found?.kind === 'new' ? found.routines[0] : undefined
    }
    const cron = (when: string) => {
      const found = asked(when)
      expect(found).toMatchObject({ first: '2026-12-28T08:00Z', times: 3, prompt: 'Sum up the news' })
      return found?.schedule?.kind === 'cron' ? found.schedule.expr : undefined
    }
    expect(cron('every weekday at 8am')).toBe('0 8 * * 1-5')
    expect(cron('Every Friday at 4:30 PM')).toBe('30 16 * * 5')
    expect(cron('daily at noon')).toBe('0 12 * * *')
    expect(cron('weekends 12:15am')).toBe('15 0 * * 0,6')
    expect(cron('every monday, wednesday, and fri 18:30')).toBe('30 18 * * 1,3,5')
    expect(cron('every day at midnight Europe/Berlin')).toBe('0 0 * * *')
    // One it has no words for says only when it starts.
    expect(cron('whenever it rains')).toBeUndefined()
    expect(changedSchedule('every tuesday at 7')).toEqual({ kind: 'cron', expr: '0 7 * * 2' })
  })

  it('knows one Hermes offers by itself from one the agent suggests', () => {
    const news = '"Morning news" (every weekday at 8am, first run Mon Dec 28 08:00 UTC, runs until you stop it): Sum up the news.; tools: terminal, web; runs on your main model, Fake Small; results go to inbox'
    const found = read('<cronjob_manage> (schedule "Morning news")', `Schedule ${news}\nWhy: you just had this done once; Hermes can repeat it for you\nNote: it can use terminal`)
    expect(found).toEqual({
      kind: 'new',
      pick: false,
      offered: true,
      routines: [{ name: 'Morning news', schedule: { kind: 'cron', expr: '0 8 * * 1-5' }, first: '2026-12-28T08:00Z', prompt: 'Sum up the news.', tools: ['terminal'] }],
    })
    expect(isOffer(found)).toBe(true)
    // What you said can say the same.
    expect(isOffer(read('<cronjob_manage> (schedule "Morning news")', `Schedule ${news}\nWhy: you said "you just had this done once"`))).toBe(false)
    expect(isOffer(read(change.command, change.description))).toBe(false)
  })

  it('goes by the agent’s clock, and says so when that’s still UTC', () => {
    const at = (zone: string) => read('<cronjob_manage> (schedule "Call")', `Schedule "Call" (once, Sat Dec 26 15:30 ${zone}): Remind me to call; only looks things up, never acts; results go to inbox${why}`)
    expect(at('PST')).toMatchObject({ routines: [{ first: '2026-12-26T15:30' }] })
    expect(at('+08')).toMatchObject({ routines: [{ first: '2026-12-26T15:30' }] })
    expect(at('UTC')).toMatchObject({ routines: [{ first: '2026-12-26T15:30Z' }] })
  })

  it('is one of several, each kept or not, as Hermes counts them', () => {
    const asked = read(two.command, two.description, two.jobs)
    expect(keptOf(asked).map((r) => r.name)).toEqual(['Water the plants', 'Pay rent'])
    expect(keptOf(asked, [1]).map((r) => r.name)).toEqual(['Pay rent'])
    expect(keeping([1, 0])).toEqual([1, 2])
  })
})

describe('a routine to change', () => {
  it('is what was and what becomes of it', () => {
    expect(read(change.command, change.description)).toEqual({
      kind: 'change',
      name: 'Tea',
      changes: [
        { field: 'prompt', was: 'Remind me about tea', now: 'Remind me about green tea' },
        { field: 'schedule', was: '0 16 * * *', now: '30 16 * * 1-5' },
      ],
      next: '2026-12-28T16:30Z',
    })
    expect(changedSchedule('30 16 * * 1-5')).toEqual({ kind: 'cron', expr: '30 16 * * 1-5' })
  })

  it('isn’t cut in two by a request with Hermes’s own marks in it', () => {
    expect(read('<cronjob_manage> (change "Tea")', 'Change "Tea": prompt: a -> b -> c')).toMatchObject({ changes: [{ field: 'prompt', was: '', now: 'a -> b -> c' }] })
    expect(read('<cronjob_manage> (change "Tea")', 'Change "Tea": something new')).toMatchObject({ changes: [{ field: '', now: 'something new' }] })
  })
})

describe('its words', () => {
  it('ask about the routine, once, never a command', () => {
    expect(approvalText({ ...one, choices: ['once', 'deny', 'session', 'always'] })).toMatchObject({
      title: 'Set up this routine?', command: 'Water the plants', prose: true, choices: ['once', 'deny'],
    })
    expect(approvalText(two)).toMatchObject({ title: 'Set up these routines?', command: 'Water the plants and Pay rent' })
    expect(approvalText(change)).toMatchObject({ title: 'Change this routine?', command: 'Tea' })
    expect(routineAskLine(read(two.command, two.description, two.jobs)!)).toBe('Set up 2 routines?')
    expect(askText('approval', one)).toMatch(/Set up “Water the plants”\?/)
    expect(askText('approval', change)).toMatch(/Change “Tea”\?/)
  })

  it('isn’t a command that only looks like one', () => {
    expect(readRoutineApproval({ command: 'echo "<cronjob_manage> (schedule \\"x\\")"' })).toBeUndefined()
    expect(readRoutineApproval({ command: 'crontab -e' })).toBeUndefined()
  })

  it('is answered in the app, where the whole of it is, not from a locked phone', () => {
    const source = { hermes: 'h', chat: 'c', version: '1.1.1' }
    for (const card of [one, two, change]) {
      const params = { ...card, request_id: 'r', choices: ['once', 'deny'], kind: 'approval', approval_kind: 'schedule' }
      expect(liveAsk('p', 'approval', params, source)).not.toHaveProperty('answers')
      expect(pageAsk('p', params, source)).not.toHaveProperty('answers')
    }
  })
})
