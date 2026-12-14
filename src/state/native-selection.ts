// A later signed read on the same phone can withdraw a question from a call.
import { questionTag, type LiveSelection } from '@shared/live.ts'

export type Selection = { tag: string; hermes: string; card?: string; live: LiveSelection }

const listeners = new Set<(selection: Selection) => void>()

export function onSelection(listener: (selection: Selection) => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Only an answer from this signed-in server can add controls to a report. */
export async function readSelection({ tag, hermes }: { tag?: string; hermes?: string }): Promise<Selection | undefined> {
  if (!tag || !hermes) return
  try {
    const response = await fetch('/murmur/notifications/live', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tag, hermes }), cache: 'no-store',
    })
    if (!response.ok) return
    const selection: Selection = await response.json()
    const { live } = selection
    if (selection.tag !== tag || selection.hermes !== hermes || !Number.isSafeInteger(live?.rev) || live.rev < 1) return
    if (live.detail && live.detail.v !== 1) return
    if (live.state === 'asking') {
      const ask = live.detail?.ask
      if (!ask?.key || typeof ask.key !== 'string' || typeof ask.words !== 'string' || questionTag(ask.key) !== live.q) return
      if (ask.answers && JSON.stringify(ask.answers) !== '["once","deny"]') return
    }
    for (const listener of listeners) listener(selection)
    return selection
  } catch {
    // Offline or an older server. Keep just the state.
  }
}
