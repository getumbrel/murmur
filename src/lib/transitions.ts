import { useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { WIDE } from './use-media'
import { leavePlace, markPlace, pageTop, restorePlace } from './restore'
import './transitions.css'

// Navigation, iOS style. Wouter reads its location from here, and the screen
// it shows lags the URL by one view transition: the old page is snapshotted,
// the new one rendered, and then they move.
//
// - Phones: the new page pushes in from the trailing edge while the old one
//   drifts away and dims. Back reverses it. Buddies move with their page: a face
//   flying from one screen to the next read as a glitch more than a link.
// - Wide: the sidebar stays put and the main pane crossfades.
// - Splash and welcome into the app: a soft dissolve.
// - Reduced motion: a 150ms crossfade. No View Transitions: an instant change.

type Kind = 'push' | 'pop' | 'fade' | 'pane' | 'handoff'
type Options = { replace?: boolean; state?: unknown; call?: boolean }

const media = (q: string) => typeof matchMedia !== 'undefined' && matchMedia(q).matches
const reduced = () => media('(prefers-reduced-motion: reduce)')
const wide = () => media(WIDE)
const supported = () => typeof document !== 'undefined' && 'startViewTransition' in document

// ── The location wouter sees ──────────────────────────────────────────────────

restorePlace()
let shown = location.pathname
// Every arrival counts, even at the page already showing: New chat from a blank chat.
let arrivals = 0
let callArrival: number | undefined
const subscribers = new Set<() => void>()
/** Hears every move, a pick on Home included. */
export const onMove = (fn: () => void) => (subscribers.add(fn), () => void subscribers.delete(fn))
const tellMoved = () => subscribers.forEach((fn) => fn())
function show(path: string, call: boolean) {
  leavePlace(path, arrival !== 'pop')
  shown = path
  arrivals++
  callArrival = call ? arrivals : undefined
  tellMoved()
}

export const useTransitionLocation = (): [string, typeof navigate] => [
  useSyncExternalStore(onMove, () => shown),
  navigate,
]

/** Changes each time a page is arrived at, the one already showing included. */
export const useArrival = () => useSyncExternalStore(onMove, () => arrivals)

/** A press on the phone's shortcut belongs to this arrival alone. Never put it in a link or in history. */
export function takeCallShortcut(arrival: number) {
  if (arrival !== callArrival) return false
  callArrival = undefined
  return true
}

// ── Pages that are gone ───────────────────────────────────────────────────────
// A chat deleted while it's still in history (you opened its agent's page from
// it, then deleted it there): going back lands where it's been replaced by,
// never on "This chat isn't here anymore".

const moved = new Map<string, string>()
let movedVersion = 0
const movedSubscribers = new Set<() => void>()

/** `path` is gone: going back (or forward) to it lands on `to` instead. */
export function replaceGone(path: string, to: string) {
  if (path === to) return
  moved.set(path, to)
  movedVersion++
  movedSubscribers.forEach((fn) => fn())
}

/** Where `path` lands now. */
const resolve = (path: string) => moved.get(path) ?? path

/** upFrom, kept current when the page beneath is replaced. */
export function useUpFrom(path: string) {
  useSyncExternalStore(
    (fn) => (movedSubscribers.add(fn), () => void movedSubscribers.delete(fn)),
    () => movedVersion,
  )
  return upFrom(path)
}

// ── History: where we are in it, and each entry's scroll ─────────────────────

history.scrollRestoration = 'manual'
let pos: number = history.state?.murmur ?? 0
let picked = !!history.state?.state?.homePick
const paths: string[] = []
const scrolls: number[] = []
paths[pos] = location.pathname
if (pos && history.state?.previous) paths[pos - 1] = history.state.previous
if (history.state?.murmur == null) history.replaceState({ murmur: pos }, '')

/** The entry beneath this one, if we came from it. */
export const previous = () => paths[pos - 1] && resolve(paths[pos - 1])
export const previousScroll = () => scrolls[pos - 1] ?? pageTop(previous() ?? '/', true)

let instantNext = false
let arrival: 'push' | 'pop' | 'replace' = 'push'

/** How the page on screen was reached: pages coming back into view can restore where they were. */
export const arrivedBy = () => arrival

/** Whether the page on screen has been left, though the next one is still to be drawn. */
export const leaving = () => paths[pos] !== shown

/** Calls off a move that's still to be drawn. */
let callOff: (() => void) | undefined

/**
 * Every move starts here. The browser draws the page it leaves once more before the next one, which can take a slow phone
 * a moment, and the last move asked for has the last word: a chat opened and left again in that moment would otherwise
 * come up all the same, under Home's address.
 */
function leave() {
  callOff?.()
  callOff = undefined
  // (A page that was never drawn keeps the place it had.)
  if (!leaving()) scrolls[pos] = scrollY
}

export function navigate(to: string, { replace = false, state = null, call = false }: Options = {}) {
  const path = to.split(/[?#]/)[0]
  // Only Back should walk history. A row on an agent's page can open the
  // very chat we came from, and Back from there should return to that list.
  const back = state === 'back'
  if (back && to === previous()) return history.back()
  // A notification can open a chat with no list underneath. Put Home in
  // its place so Back from Home won't reopen the chat we just left.
  const push = !back && !replace
  const filter = path === shown && !!state && typeof state === 'object' && 'homePick' in state
  leave()
  if (scrollY) markPlace(shown, { top: scrollY })
  if (push) pos++
  paths.length = pos + 1
  paths[pos] = path
  scrolls[pos] = filter ? scrollY : 0
  const homeLeft = filter ? history.state?.homeLeft : undefined
  const entry = { murmur: pos, state: back ? null : state, previous: paths[pos - 1], homeLeft }
  history[push ? 'pushState' : 'replaceState'](entry, '', to)
  picked = filter && !!state.homePick
  // Changing the sidebar shouldn't make the composer take focus.
  if (filter) return tellMoved()
  go(path, back ? 'pop' : replace ? 'replace' : 'push', 0, call)
}

/** Back without animation: an edge swipe has already done the moving. */
export function backInstantly() {
  instantNext = true
  navigate(upFrom(shown), { state: 'back' })
}

/**
 * Where "back" goes from a page: the page beneath it when that's where you
 * came from (an agent's page under its chat, the chat you opened its page
 * from, All agents under an agent, a project's page under its chats and the
 * chat it was opened from), otherwise Home. What an agent made goes
 * back to the agent's page, however it was reached, and a chat opened from
 * inside another (navigate's state 'within') back to that one. History stays
 * a stack.
 */
export function upFrom(path: string) {
  const prev = previous()
  if (prev && path === location.pathname && history.state?.state === 'within') return prev
  const m = /^\/(chat|agent|made|group|project)\/([^/]+)/.exec(path)
  if (m?.[1] === 'made') return `/agent/${m[2]}`
  if (!prev || !m) return '/'
  const [, kind, id] = m
  if (kind === 'chat' && (prev === `/agent/${id}` || prev === `/chats/${id}` || prev === `/made/${id}`)) return prev
  if ((kind === 'chat' || kind === 'group' || kind === 'agent') && prev.startsWith('/project/')) return prev
  if (kind === 'project' && (prev.startsWith('/chat/') || prev.startsWith('/group/'))) return prev
  if (kind === 'agent' && (prev === '/agents' || prev === `/chats/${id}` || prev === `/chat/${id}` || prev.startsWith(`/chat/${id}/`)))
    return prev
  return '/'
}

addEventListener('popstate', (e) => {
  const next: number = e.state?.murmur ?? pos + 1
  const back = next < pos
  leave()
  pos = next
  if (pos && e.state?.previous) paths[pos - 1] = e.state.previous
  // Arriving at a page that's gone: it becomes the page that replaced it.
  const gone = moved.get(location.pathname)
  if (gone) history.replaceState(history.state, '', gone)
  paths[pos] = location.pathname
  const filter = shown === location.pathname && (picked || !!e.state?.state?.homePick)
  picked = !!e.state?.state?.homePick
  if (filter) return tellMoved()
  // Safari's own swipe-back already animated; don't do it twice.
  if ((e as PopStateEvent & { hasUAVisualTransition?: boolean }).hasUAVisualTransition) instantNext = true
  go(location.pathname, back ? 'pop' : 'push', scrolls[pos] ?? (location.pathname === '/' ? pageTop('/', true) : 0))
})

// ── Planning a move ───────────────────────────────────────────────────────────

/** Moves within a screen (chat to chat of one agent, settings pages) don't transition here. */
const screen = (p: string) =>
  p.startsWith('/welcome')
    ? 'welcome'
    : p.startsWith('/settings')
      ? 'settings'
      : (/^\/(chat|group|agent)\/[^/]+/.exec(p)?.[0] ?? p)

const depth = (p: string) => (p === '/' ? 0 : 1)

let mainAgent = 'default'
export const setMainAgent = (id: string | undefined) => void (mainAgent = id ?? 'default')
/** The main agent's id (for "new chat" with nobody on screen). */
export const mainAgentId = () => mainAgent

function plan(from: string, to: string, how: 'push' | 'pop' | 'replace'): Kind | null {
  const a = screen(from)
  const b = screen(to)
  if (a === b || b === 'welcome') return null
  if (a === 'welcome') return 'handoff'
  const kind = how === 'pop' || depth(to) < depth(from) ? 'pop' : how === 'replace' ? 'fade' : 'push'
  if (wide()) return 'pane'
  return reduced() ? 'fade' : kind
}

function go(to: string, how: 'push' | 'pop' | 'replace', scroll = 0, call = false) {
  const from = shown
  arrival = how
  const kind = plan(from, to, how)
  const instant = instantNext
  instantNext = false
  const moved = screen(from) !== screen(to)
  const update = (transition: boolean) => {
    // Back to a page that was scrolled: it has to be on screen, as tall as it was, before there's anywhere
    // to scroll it to. (Scrolled first, the page still showing was asked instead, and being shorter, said
    // no: the page came back at its top.) Only a real Back or Forward has somewhere to return to, and
    // those arrive as events of their own, never from inside a render, so drawing it at once is allowed.
    if (transition || (moved && scroll)) flushSync(() => show(to, call))
    else show(to, call)
    if (moved) scrollTo(0, scroll)
  }
  if (!kind || instant || updating || !supported()) return update(false)
  callOff = morph(kind, () => {
    callOff = undefined
    update(true)
  })
}

/** Splash or onboarding into the app: the app dissolves in. */
export function handoff(update: () => void) {
  if (!supported()) return update()
  morph(reduced() ? 'fade' : 'handoff', () => flushSync(update))
}

// ── Running one ───────────────────────────────────────────────────────────────

let updating = false
let latest: ViewTransition | undefined

/** Answers how to call it off for as long as it isn't drawn yet. */
function morph(kind: Kind, update: () => void) {
  const root = document.documentElement
  root.dataset.nav = kind
  let off = false
  const vt = (latest = document.startViewTransition(() => {
    // (Skipped or not, the browser asks for the new page.)
    if (off) return
    updating = true
    try {
      update()
    } finally {
      updating = false
    }
  }))
  // A newer navigation can skip this one before it starts; that's expected, not an error.
  vt.ready.catch(() => {})
  vt.finished.finally(() => {
    // (Cut short by the next one, it leaves that one its look: Back twice is two slides.)
    if (latest === vt) delete root.dataset.nav
  })
  return () => {
    off = true
    vt.skipTransition()
  }
}
