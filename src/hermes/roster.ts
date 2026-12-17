import { api, within } from './rest'

type Detail = {
  id?: string
  last_active?: number
  pinned?: number | boolean
  source?: string | null
  cron_job_id?: string | null
  last_read_at?: number | null
}

type Read = { row: Detail; started: number }

/** One roster, on one Hermes. A chat's time, source and read mark come back together.
 * Keep when we asked, since a look on this device can overtake the answer. */
export function rosterDetails(hermes: string | null, valid = () => true, order = () => 0) {
  const reads = new Map<string, Promise<Read>>()
  return async (profile: string, id: string, need: 'move' | 'source' | 'last_read_at') => {
    // A compacted chat can answer under a newer id. The roster still knows it by the one we asked for.
    const key = `${profile}\n${id}`
    const pending = reads.get(key)
    const previous = pending && await pending.catch(() => null)
    if (!valid()) throw new Error('Roster changed')
    if (previous) {
      const { row } = previous
      if (need === 'move' || (need === 'last_read_at' && 'last_read_at' in row)) return previous
      if (need === 'source' && row.source && (row.source !== 'cron' || 'cron_job_id' in row)) return previous
    }
    const started = order()
    const read = api.get<Detail>(
      `/api/sessions/${encodeURIComponent(id)}?profile=${encodeURIComponent(profile)}`,
      need === 'source' ? { hermes } : within(3000, hermes),
    ).then(row => {
      if (!valid()) throw new Error('Roster changed')
      return { row, started }
    })
    reads.set(key, read)
    return read
  }
}

export type RosterDetails = ReturnType<typeof rosterDetails>
