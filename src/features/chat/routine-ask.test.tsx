import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Router } from 'wouter'
import type { Suggestion } from '@shared/routine-approval.ts'
import type { Routine } from '@/state/routines'
import type { ChatItem } from './types'

// What's left where an agent suggested a routine, once Hermes has stopped waiting for a yes: what it'd be, still to set up.

vi.stubGlobal('localStorage', (() => {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) }
})())

const { MediaProvider } = await import('@/features/media/context')
const { answer } = await import('@/state/suggestions')
const { ApprovalCard } = await import('./approval-card')
type Item = Extract<ChatItem, { kind: 'approval' }>
type Step = Extract<ChatItem, { kind: 'tool' }>

const NOON = Date.UTC(2026, 11, 30, 12)
let calls = 0
beforeEach(() => {
  vi.useFakeTimers({ now: NOON })
  return () => vi.useRealTimers()
})

const trash: Suggestion = {
  name: 'Take out the trash', prompt: 'Remind them to take out the trash.', schedule: { kind: 'once', run_at: '2026-12-30T19:00' }, first: '2026-12-30T19:00', tools: [], toolsets: ['web', 'no_mcp'],
}
const step = (suggests: Suggestion | undefined = trash, name = 'Take out the trash'): Step => ({
  kind: 'tool', id: `tool-${++calls}`, callId: `c${calls}`, name: 'cronjob_manage', label: 'Suggesting a routine', status: 'done', startedAt: NOON - 10 * 60_000, proposed: name, suggests,
})
const made = (more: Partial<Routine> = {}) => ({ id: 'r1', agentId: 'default', name: 'Take out the trash', enabled: true, when: { kind: 'once', at: NOON + 7 * 3600_000 }, scheduleText: '', deliver: 'local', chat: 'c', createdAt: NOON, findings: [], ...more }) as Routine

/** What the card says once it's settled, in a chat whose agent is in Lisbon. */
function left(steps: Step[], { status = 'expired', offers = true, routines = [], zone = 'Europe/Lisbon' }: { status?: Item['status']; offers?: boolean; routines?: Routine[]; zone?: string } = {}) {
  const client = new QueryClient()
  client.setQueryData(['routines', 'default'], routines)
  client.setQueryData(['timezone', 'default'], zone)
  const asked = steps.map((s) => ({ ...(s.suggests ?? trash), name: s.proposed! }))
  const item: Item = { kind: 'approval', id: 'a', requestId: 'a', title: 'Set up this routine?', command: asked.map((r) => r.name).join(' and '), choices: ['once', 'deny'], status, routine: { kind: 'new', routines: asked, pick: false } }
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MediaProvider value={{ sessionId: 'c' }}>
        <Router ssrPath="/chat/default/c">
          <ApprovalCard item={item} hue={245} seed="default" suggested={steps} offers={offers} onApprove={() => {}} />
        </Router>
      </MediaProvider>
    </QueryClientProvider>,
  )
  return html.replace(/<[^>]+>/g, ' ').replace(/ +/g, ' ').trim()
}
const RECEIPT = 'Not set up · Take out the trash'

describe('a routine whose card ran out', () => {
  it('can still be set up, and says what it is', () => {
    expect(left([step()])).toBe('Take out the trash Once, today at 7:00 PM Set it up Remind them to take out the trash.')
  })

  it('is on the agent’s clock, wherever you are', () => {
    expect(left([step()], { zone: 'America/New_York' })).toContain('Set it up')
    // Seven in the evening has been in Tokyo.
    expect(left([step()], { zone: 'Asia/Tokyo' })).toBe(RECEIPT)
  })

  it('goes once you’ve said something else, its time has passed, or it’s had its answer here', () => {
    expect(left([step()], { offers: false })).toBe(RECEIPT)
    expect(left([step({ ...trash, schedule: { kind: 'once', run_at: '2026-12-30T11:59' } })])).toBe(RECEIPT)
    const answered = step()
    answer('c', answered)
    expect(left([answered])).toBe(RECEIPT)
  })

  it('isn’t offered where Murmur couldn’t set it up as it was suggested', () => {
    expect(left([{ ...step(), suggests: undefined }])).toBe(RECEIPT)
    // No words for when, or a clock that isn't the agent's.
    expect(left([step({ ...trash, schedule: { kind: 'cron', expr: '0 9 1-7 * 1' }, first: undefined })])).toBe(RECEIPT)
    expect(left([step({ ...trash, schedule: { kind: 'cron', expr: '0 9 * * *' }, first: undefined, zone: 'Asia/Tokyo' })])).toBe(RECEIPT)
  })

  it('is the routine itself once it’s there, from any device', () => {
    expect(left([step()], { routines: [made()] })).toBe('Take out the trash Once, today at 7:00 PM · Reports here')
    // One of that name from before, or in another chat, isn't it.
    const before = made({ createdAt: NOON - 3600_000 })
    expect(left([step()], { routines: [before, made({ id: 'r2', chat: 'another' })] })).toContain('Set it up')
    // Unless it's what your yes here set up, and Hermes's clock is an hour behind.
    const yes = step()
    answer('c', yes, 'r1')
    expect(left([yes], { routines: [before] })).toBe('Take out the trash Once, today at 7:00 PM · Reports here')
  })

  it('stays for each of several', () => {
    const rent = step({ ...trash, name: 'Pay rent', prompt: 'Remind them to pay the rent.', schedule: { kind: 'cron', expr: '0 9 * * 1' }, first: undefined }, 'Pay rent')
    const both = left([step(), rent], { routines: [made()] })
    expect(both).toBe('Take out the trash Once, today at 7:00 PM · Reports here Pay rent Mondays at 9:00 AM Set it up Remind them to pay the rent.')
  })

  it('isn’t offered after a no', () => {
    expect(left([step()], { status: 'denied' })).toBe(RECEIPT)
  })
})
