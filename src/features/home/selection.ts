import { useEffect, useLayoutEffect, useState } from 'react'
import { useLocation } from 'wouter'
import { hermesOf } from '@/hermes/instance'
import { onForgetKeptFor } from '@/state/kept'
import { useArrival } from '@/lib/transitions'
import { markPlace, savedHome } from '@/lib/restore'
import { saysGone, useAgents, type Agent } from '@/state/agents'
import { useAway } from '@/state/reach'
import { useGroupSummaries } from '@/state/groups'
import { useSearchStore } from '@/state/search'

export type View = 'all' | 'agents'
const VIEW = 'murmur:home-view'

export function rememberView(view: View) {
  try {
    localStorage.setItem(VIEW, view)
  } catch { /* The choice still lasts for this visit. */ }
}

export function preferredView(): View {
  try {
    if (localStorage.getItem(VIEW) === 'agents') return 'agents'
  } catch { /* Private browsing. */ }
  return 'all'
}

export function soloAgent(agents: Agent[] | undefined, groups: number | undefined) {
  return agents?.length === 1 && groups === 0 ? agents[0] : undefined
}

export function useSoloAgent() {
  const groups = useGroupSummaries()
  const away = useAway()
  return soloAgent(useAgents().data, groups.isPending && !away ? undefined : groups.data?.length ?? 0)
}

export function pickAddress(here: string, id?: string) {
  const url = new URL(here, 'https://murmur.local')
  if (id) url.searchParams.set('agent', id)
  else url.searchParams.delete('agent')
  return url.pathname + url.search + url.hash
}

/** A second choice replaces the first so Back always goes to everyone. */
export function nextPick(current: string | undefined, id: string | undefined, pushed: boolean) {
  if (!id || id === current) return pushed ? 'back' : 'clear'
  return current ? 'replace' : 'push'
}

export function useHome(compact = false) {
  const [path, navigate] = useLocation()
  const arrival = useArrival()
  const agents = useAgents()
  const groups = useGroupSummaries()
  const away = useAway()
  const solo = soloAgent(agents.data, groups.isPending && !away ? undefined : groups.data?.length ?? 0)
  const [view, setView] = useState(preferredView)
  const [selection, setSelection] = useState(() => new URLSearchParams(location.search).get('agent') ?? savedHome()?.homeAgent)
  useLayoutEffect(() => {
    const read = () => setSelection(new URLSearchParams(location.search).get('agent') ?? undefined)
    window.addEventListener('popstate', read)
    return () => window.removeEventListener('popstate', read)
  }, [])
  useLayoutEffect(() => {
    if (!compact && path !== '/') return
    markPlace(path, { homeAgent: selection })
  }, [selection, path, arrival, compact])
  const gone = !!selection && saysGone(agents, selection)
  useLayoutEffect(() => {
    if (!selection || (!compact && path !== '/')) return
    const clear = () => {
      setSelection(undefined)
      navigate(pickAddress(location.href), { replace: true, state: { homePick: false } })
    }
    if (gone) return clear()
    const server = hermesOf(selection)
    return onForgetKeptFor((id) => { if (id === server) clear() })
  }, [gone, selection, compact, path, navigate])
  const picked = solo ?? agents.data?.find(a => a.id === selection)
  const pick = (id?: string) => {
    if (solo) return
    const action = nextPick(selection, id, history.state?.state?.homePick)
    if (action === 'back') return history.back()
    const next = action === 'clear' ? undefined : id
    setSelection(next)
    navigate(pickAddress(location.href, next), {
      replace: action !== 'push',
      state: { homePick: !!next && (action === 'push' || !!history.state?.state?.homePick) },
    })
  }
  useEffect(() => {
    if (!selection || solo || (!compact && path !== '/')) return
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      // A phone can unfold with its search still open. The sidebar only hides the list while there's text.
      const search = useSearchStore.getState()
      if (compact ? search.text.trim() : search.active) return
      if (document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"]')) return
      if (event.target instanceof HTMLElement && event.target.matches('input,textarea,[contenteditable]')) return
      event.preventDefault()
      pick()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  return {
    agents: agents.data, pending: !away && (agents.isPending || groups.isPending), failed: agents.isError || (!!away && !agents.data),
    picked, solo, pick, view, wantsCard: !!selection || agents.data?.length === 1,
    choose: (view: View) => { rememberView(view); setView(view) },
  }
}

export type Home = ReturnType<typeof useHome>
