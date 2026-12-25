import { afterEach, describe, expect, it, vi } from 'vitest'

// Run now is done when the run is over. Hermes answers then, except where its
// gateway runs the routines: that answers as the run begins, so Murmur looks again.

type Job = { id: string; last_run_at: string | null; last_status: string | null; state?: string }

class HermesError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`)
  }
}
let job: Job | null = { id: 'r1', last_run_at: '2026-12-08T07:00:00', last_status: 'ok' }
let answer: () => Job
const get = vi.fn(async () => {
  if (!job) throw new HermesError(404)
  return { ...job }
})
const post = vi.fn(async () => answer())
vi.mock('@/hermes/rest', () => ({ api: { get: () => get(), post: () => post() }, HermesError }))
vi.mock('@/hermes/gateway', () => ({ rpc: async () => ({}) }))
vi.mock('@/hermes/compat', () => ({ listProfiles: async () => [] }))

const { runRoutineNow, useRunningNow } = await import('./routines')
const running = () => Boolean(useRunningNow.getState().ids.r1)

afterEach(() => {
  vi.useRealTimers()
  get.mockClear()
})

describe('Run now', () => {
  it('is done with Hermes’s answer when the run was over by then', async () => {
    answer = () => (job = { ...job!, last_run_at: '2026-12-09T09:00:00', last_status: 'ok' })
    expect(await runRoutineNow({ id: 'r1', agentId: 'default' })).toMatchObject({ last_status: 'ok', last_run_at: '2026-12-09T09:00:00' })
    // Read once beforehand, and never again.
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('waits for a run the gateway started, showing it running until Hermes notes it', async () => {
    vi.useFakeTimers()
    job = { id: 'r1', last_run_at: '2026-12-09T09:00:00', last_status: 'ok' }
    answer = () => ({ ...job!, last_status: null })
    let done: Job | undefined
    const ran = runRoutineNow({ id: 'r1', agentId: 'default' }).then((j) => (done = j as Job))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(done).toBeUndefined()
    expect(running()).toBe(true)
    job = { ...job, last_run_at: '2026-12-09T09:05:00', last_status: 'error' }
    await vi.advanceTimersByTimeAsync(5_000)
    await ran
    expect(done).toMatchObject({ last_status: 'error', last_run_at: '2026-12-09T09:05:00' })
    expect(running()).toBe(false)
    // Looking less often as it goes on: a handful of reads over 15 seconds, not one a second.
    expect(get.mock.calls.length).toBeLessThan(10)
  })

  it('is done when a one-off goes with its run', async () => {
    vi.useFakeTimers()
    job = { id: 'r1', last_run_at: null, last_status: null }
    answer = () => ({ ...job! })
    const ran = runRoutineNow({ id: 'r1', agentId: 'default' })
    await vi.advanceTimersByTimeAsync(500)
    expect(running()).toBe(true)
    job = null
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await ran).toBeUndefined()
    expect(running()).toBe(false)
  })
})
