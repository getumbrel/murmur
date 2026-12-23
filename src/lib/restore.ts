import { useLayoutEffect, useState } from 'react'
import { firstHermes, hermesOf, homeOf, linkedHermes, scoped } from '@/hermes/instance'
import { agentRemoved, deletedChats, onForgetKeptChat, onForgetKeptFor } from '@/state/kept'

// A tab keeps its own place. The apps and Home Screen can lose the tab itself,
// so keep theirs with the drafts. Only screen names and positions go here.
// A sign-in, a share, a shortcut and a notification always take their own way in.
const KEY = 'murmur:place'
const agentPage = /^\/(?:chat|chats|agent|made)\/([^/]+)(?:\/([^/]+)(?:\/[^/]+)?)?$/
const screen = /^\/(?:agents|settings(?:\/[^/?#\\]+)?|(?:agent|chats|made|group|project)\/[^/?#\\]+|chat\/[^/?#\\]+(?:\/[^/?#\\]+){0,2})?$/
export type Reading = { row: string; offset: number; top: number; first?: string; last?: string }
type Anchor = { row: string; offset: number }
type Place = {
  path: string
  top?: number
  anchor?: Anchor
  reading?: Reading
  sheets?: Record<string, string | boolean>
  homeAgent?: string
  homeLeft?: number
  sidebarTop?: number
  sheetTop?: number
}

export function returningTo(path: string, saved: string, standalone: boolean) {
  if (!screen.test(saved) || /[\x00-\x20]|\/(?:\.|%2e){1,2}(?:\/|$)/i.test(saved)) return
  try {
    decodeURIComponent(saved)
  } catch {
    return
  }
  if (path === saved || (standalone && path === '/')) return saved
}

function installed() {
  return window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone
}

function store() {
  return installed() || document.documentElement.dataset.native ? localStorage : sessionStorage
}

let places: Place[] = []
let opening: Place | undefined
let stopped = false

export function rememberPlaces() {
  stopped = false
}

/** Before the router reads the address. Only a Home Screen launch can come back at / instead of the page it left. */
export function restorePlace() {
  try {
    if (!firstHermes()) return
    const kept: Place[] = JSON.parse(store().getItem(scoped(KEY)) ?? '[]')
    if (!Array.isArray(kept) || !kept[0] || typeof kept[0].path !== 'string') return
    places = kept.filter((p) => typeof p?.path === 'string' && screen.test(p.path)).slice(0, 40)
    if (linkedHermes !== null || (location.search && !/^\?agent=[^&]+$/.test(location.search)) || location.hash) return
    if (location.search && (location.pathname !== kept[0].path ||
      new URLSearchParams(location.search).get('agent') !== kept[0].homeAgent)) return
    const path = returningTo(location.pathname, kept[0].path, !!installed() && !document.documentElement.dataset.native)
    if (!path) return
    if (path !== location.pathname) history.replaceState(history.state, '', path)
    opening = kept[0]
  } catch {
    // Storage may not be available.
  }
}

function owner(path: string) {
  const match = agentPage.exec(path)
  if (!match) return
  try {
    return { agent: decodeURIComponent(match[1]), chat: match[2] && decodeURIComponent(match[2]) }
  } catch {
    return
  }
}

function updatePlaces(update: (place: Place) => Place | undefined, shared = true) {
  const apply = (list: Place[]) => list.map(update).filter((place) => place !== undefined)
  places = apply(places)
  if (opening) opening = update(opening)
  for (const storage of ['localStorage', 'sessionStorage'] as const) {
    if (!shared && storage === 'localStorage') continue
    try {
      const saved: Place[] = JSON.parse(window[storage].getItem(scoped(KEY)) ?? '[]')
      const next = apply(saved)
      if (next.length !== saved.length || next.some((p, i) => p !== saved[i])) window[storage].setItem(scoped(KEY), JSON.stringify(next))
    } catch {
      // Nothing saved here.
    }
  }
}

function forgetOwners(matches: (agent: string) => boolean, chats?: Set<string>, shared = true) {
  updatePlaces((place) => {
    const page = owner(place.path)
    if (page && matches(page.agent)) {
      if (page.chat && page.chat !== 'new') chats?.add(page.chat)
      return
    }
    // A sidebar pick may sit beside a conversation that still belongs here.
    if (!place.homeAgent || !matches(place.homeAgent)) return place
    if (place.path === '/') return { path: '/' }
    return { ...place, homeAgent: undefined, homeLeft: undefined, sidebarTop: undefined }
  }, shared)
}

export function forgetAgentPlaces(agent: string, chats: Set<string>) {
  forgetOwners((id) => id === agent, chats)
}

function belongsTo(path: string, server: string) {
  const page = owner(path)
  if (page) return hermesOf(page.agent) === server || page.agent.startsWith(server + '~')
  if (path.startsWith('/project/')) return hermesOf(decodeURIComponent(path.slice('/project/'.length))) === server
  if (!path.startsWith('/group/')) return false
  const host = homeOf(path.slice('/group/'.length))
  return !host || host === server
}

onForgetKeptFor((server, shared) => {
  forgetOwners((id) => hermesOf(id) === server || id.startsWith(server + '~'), undefined, shared)
  updatePlaces(place => belongsTo(place.path, server) ? undefined : place, shared)
  if (typeof location !== 'undefined' && belongsTo(location.pathname, server)) {
    // Leaving this document flushes the sidebar, sheets and reading
    // position. None of them should put the retired page back.
    stopped = true
    location.replace?.('/')
  }
})

onForgetKeptChat((agent, id) => {
  updatePlaces((place) => {
    const page = owner(place.path)
    if (page?.agent !== agent || page.chat !== id) return place
  })
})

export function savedHome() {
  if (opening?.path === location.pathname) return opening
}

export function watchSidebar(el: HTMLElement, path: string) {
  const top = savedHome()?.sidebarTop
  const stop = putBack(el, Number.isFinite(top) ? top! : 0)
  const unwatch = watchPosition(el, () => markPlace(path, { sidebarTop: el.scrollTop }))
  return () => {
    stop?.()
    unwatch()
  }
}

export function forgetPlaces() {
  stopped = true
  places = []
  opening = undefined
  try {
    for (const storage of [localStorage, sessionStorage]) {
      for (const key of Object.keys(storage)) if (/^murmur(@[A-Za-z0-9]+)?:place$/.test(key)) storage.removeItem(key)
    }
  } catch {
    // Nothing to forget.
  }
}

export function markPlace(path: string, change: Partial<Omit<Place, 'path'>>) {
  if (stopped || path !== location.pathname || !screen.test(path)) return
  if (change.homeAgent && agentRemoved(change.homeAgent)) return
  const page = owner(path)
  if (page && (agentRemoved(page.agent) || (page.chat && deletedChats(page.agent)?.has(page.chat)))) return
  const before = places.find((p) => p.path === path)
  places = [{ ...before, path, ...change }, ...places.filter((p) => p.path !== path)].slice(0, 40)
  try {
    if (change.homeLeft != null) history.replaceState({ ...history.state, homeLeft: change.homeLeft }, '')
    store().setItem(scoped(KEY), JSON.stringify(places))
  } catch {
    // The page can still use its own history.
  }
}

/** A fresh visit should start at the top. Back and an edge swipe can use the last place on that page. */
export function pageTop(path: string, back = false) {
  const place = back ? places.find((p) => p.path === path) : opening
  return place?.path === path && Number.isFinite(place.top) ? place.top! : 0
}

export function leavePlace(path: string, fresh: boolean) {
  opening = undefined
  if (fresh) places = places.filter((p) => p.path !== path)
}

export function readingAt(path: string) {
  const place = opening?.path === path ? opening.reading : undefined
  if (place && typeof place.row === 'string' && Number.isFinite(place.offset) && Number.isFinite(place.top)) return place
}

/** When a conversation is being saved, it can be open well before its latest page. */
export function readingRow(id: string, edge: 'row' | 'first' = 'row') {
  if (typeof location === 'undefined') return
  const here = places[0]
  if (here?.path !== location.pathname || !here.path.endsWith('/' + encodeURIComponent(id))) return
  const row = here.reading?.[edge]
  if (typeof row === 'string') return row
}

/** Which rows a long thread needs on screen before its scroll can be set. */
export function readingWindow(rows: { id: string }[], reading: Reading, size: number) {
  const at = rows.findIndex((r) => r.id === reading.row)
  if (at < 0) return
  const first = rows.findIndex((r) => r.id === reading.first)
  const last = rows.findIndex((r) => r.id === reading.last)
  return {
    first: rows[first >= 0 && first <= at ? first : Math.max(0, at - size)].id,
    last: rows[last >= at ? last : at + size]?.id,
  }
}

/** Wait for the scroll to settle, but take a last reading even when the phone goes away mid-flick. */
export function watchPosition(el: HTMLElement | Window, save: () => void) {
  let pending: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    clearTimeout(pending)
    save()
  }
  const scroll = () => {
    clearTimeout(pending)
    pending = setTimeout(flush, 120)
  }
  const hidden = () => document.hidden && flush()
  el.addEventListener('scroll', scroll, { passive: true })
  document.addEventListener('visibilitychange', hidden)
  document.addEventListener('freeze', flush)
  window.addEventListener('pagehide', flush)
  return () => {
    clearTimeout(pending)
    el.removeEventListener('scroll', scroll)
    document.removeEventListener('visibilitychange', hidden)
    document.removeEventListener('freeze', flush)
    window.removeEventListener('pagehide', flush)
  }
}

/** Some pages grow into their saved position as lists arrive. A touch always wins. */
function putBack(el: HTMLElement, top: number, anchor?: Anchor) {
  if (!top) return
  const place = () => {
    const row = anchor && el.querySelector<HTMLElement>(`[data-place="${CSS.escape(anchor.row)}"]`)
    if (row && anchor) {
      el.scrollTop += row.getBoundingClientRect().top - anchor.offset
      // The weekly card or a shelf above the row may still arrive or change height.
      return false
    }
    el.scrollTop = top
    return !anchor && Math.abs(el.scrollTop - top) < 1
  }
  if (place()) return
  const ro = new ResizeObserver(() => {
    if (place()) done()
  })
  for (const child of el.children) ro.observe(child)
  const done = () => {
    clearTimeout(timer)
    ro.disconnect()
    el.removeEventListener('pointerdown', done)
    el.removeEventListener('wheel', done)
    el.removeEventListener('keydown', done)
  }
  const timer = setTimeout(done, 3000)
  el.addEventListener('pointerdown', done)
  el.addEventListener('wheel', done)
  el.addEventListener('keydown', done)
  return done
}

/** The same hook for a scrolling window or an inner page. A list can also name its rows
 * so changes above one (a shelf arriving, or a new chat) don't move it under the reader. */
export function watchPage(el: HTMLElement, path: string, top: number, beneath = false) {
  const saved = opening?.path === path ? opening.anchor : undefined
  const anchor = saved && typeof saved.row === 'string' && Number.isFinite(saved.offset) ? saved : undefined
  const stop = putBack(el, top, beneath ? undefined : anchor)
  const target = el === document.documentElement ? window : el
  // Don't measure again through a sheet or while the browser is hiding the page.
  let lastTop = anchor ? top : undefined
  const unwatch = !beneath && watchPosition(target, () => {
    if (lastTop === el.scrollTop) return
    lastTop = el.scrollTop
    const bounds = el.getBoundingClientRect()
    const x = bounds.left + bounds.width / 2
    const y = Math.max(0, bounds.top) + 120
    const row = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-place]')
    const anchor = row && el.contains(row) ? { row: row.dataset.place!, offset: row.getBoundingClientRect().top } : undefined
    markPlace(path, { top: lastTop, anchor })
  })
  return () => {
    stop?.()
    if (unwatch) unwatch()
  }
}

export function restoringSheet() {
  return !!opening && opening.path === places[0]?.path && Object.keys(places[0].sheets ?? {}).length > 0
}

/** Opt in by name. Never keep a sheet's fields, or replay the tap that opened it. */
export function useSheetState<T extends string | boolean | null>(name: string, initial: T) {
  const path = typeof location === 'undefined' ? '' : location.pathname
  const [value, setValue] = useState<T>(() => {
    const saved = opening?.path === path ? places[0]?.sheets?.[name] : undefined
    return typeof saved === (initial === null ? 'string' : typeof initial) ? saved as T : initial
  })
  useLayoutEffect(() => {
    const sheets = { ...places.find((p) => p.path === path)?.sheets }
    if (sheets[name] === value || (!value && !sheets[name])) return
    if (value) sheets[name] = value
    else delete sheets[name]
    markPlace(path, { sheets, sheetTop: undefined })
  }, [path, name, value])
  return [value, setValue] as const
}

/** Only the top sheet and only for a screen that opted in above. */
export function watchSheet(el: HTMLElement) {
  const path = location.pathname
  const top = opening?.path === path && restoringSheet() ? places[0].sheetTop : undefined
  const stop = putBack(el, top ?? 0)
  const unwatch = watchPosition(el, () => {
    const here = places[0]
    if (here?.path !== path || !here.sheets || !Object.keys(here.sheets).length || el.closest('[aria-hidden="true"]')) return
    markPlace(path, { sheetTop: el.scrollTop })
  })
  return () => {
    stop?.()
    unwatch()
  }
}
