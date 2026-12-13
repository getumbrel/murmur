// Changes made here reach the other tabs even when Hermes sends no list change.
// Keep nothing in storage. The event carries the value to a sleeping tab too.
import { agentIdOn, hermesOf, profileOf, scoped } from '@/hermes/instance'
import { everyHermes } from '@/hermes/kept'
import { listedSince, serverGeneration, stillOn } from './kept'

const KEY = 'murmur:change'
type Change =
  | { kind: 'deleted'; id: string }
  | { kind: 'renamed'; id: string; title: string }
  | { kind: 'pinned'; id: string; pinned: boolean }
  | { kind: 'roster' }
  | { kind: 'agent-deleted'; revision?: number }

export function tellTabs(agent: string, change: Change) {
  const hermes = hermesOf(agent)
  const key = scoped(KEY, hermes)
  try {
    localStorage.setItem(key, JSON.stringify({ ...change, profile: profileOf(agent), hermes, generation: serverGeneration(hermes) }))
    localStorage.removeItem(key)
  } catch {
    // Private browsing can leave each page on its own.
  }
}

export function hearTabs(apply: (agent: string, change: Change) => void) {
  if (typeof window === 'undefined') return
  window.addEventListener('storage', ({ key, newValue }) => {
    if (!newValue || !key?.endsWith(':change')) return
    const hermes = everyHermes().find((id) => scoped(KEY, id) === key)
    if (hermes === undefined || !stillOn(hermes)()) return
    let change: Change & { profile: string; hermes: string | null; generation: number }
    try {
      change = JSON.parse(newValue)
    } catch {
      return
    }
    if (typeof change?.profile !== 'string' || change.hermes !== hermes || change.generation !== serverGeneration(hermes)) return
    const agent = agentIdOn(hermes, change.profile)
    if (hermesOf(agent) !== hermes) return
    if (change.kind === 'agent-deleted' && change.revision && listedSince(agent, change.revision)) return
    apply(agent, change)
  })
}
