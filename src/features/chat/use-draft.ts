import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { deletedChats, stillOn } from '@/state/kept'
import { hermesOf, profileOf, scoped } from '@/hermes/instance'
import { keyForAgent, keyForChat } from '@/hermes/kept'

// What every message box shares: unsent text that survives a reload, and a
// field that grows with what's typed.

const PREFIX = 'murmur:draft:'
const NEW = ':new'
const GROUP = 'group:'

// Kept with the Hermes the chat, group or agent is on, under the names it always had.
export type DraftKey = string | { id: string; profile: string }

function stored(key: DraftKey, prefix = PREFIX) {
  if (typeof key !== 'string') return scoped(prefix, hermesOf(key.profile)) + key.id
  if (key.endsWith(NEW)) return keyForAgent(prefix, key.slice(0, -NEW.length), NEW)
  return keyForChat(prefix, key.startsWith(GROUP) ? key.slice(GROUP.length) : key, key)
}

// A sleeping tab can wake after another one has already changed the address.
function useDraftOwner(draft?: DraftKey) {
  const owner = typeof draft === 'string' ? (draft.endsWith(NEW) ? draft.slice(0, -NEW.length) : undefined) : draft?.profile
  const id = typeof draft === 'object' ? draft.id : undefined
  return useMemo(() => {
    if (!owner) return () => true
    const valid = stillOn(hermesOf(owner))
    return () => valid() && (!id || !deletedChats(owner)?.has(id))
  }, [owner, id])
}

function readDraft(key?: string) {
  if (!key) return ''
  try {
    return localStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}

function writeDraft(key: string, text: string) {
  try {
    if (text) localStorage.setItem(key, text)
    else localStorage.removeItem(key)
  } catch {
    /* storage unavailable: drafts just don't persist */
  }
}

/** Where an agent's next blank chat keeps what's typed into it. */
export const newChatDraft = (agentId: string) => `${agentId}${NEW}`
/** Where a blank chat in a project does. */
export const newInProjectDraft = (agentId: string, project: string): DraftKey => ({ id: `new-in-${project}/${profileOf(agentId)}`, profile: agentId })
/** Where a group keeps what's typed into it. */
export const groupDraft = (groupId: string) => `${GROUP}${groupId}`

/** A blank chat that's become a stored one keeps what was typed in it meanwhile (and the passages it answers). */
export function carryDraft(from: DraftKey, to: DraftKey) {
  try {
    for (const prefix of [PREFIX, QUOTES, QUOTE]) {
      const kept = localStorage.getItem(stored(from, prefix))
      if (kept === null) continue
      localStorage.setItem(stored(to, prefix), kept)
      localStorage.removeItem(stored(from, prefix))
    }
  } catch {
    /* storage unavailable: nothing was kept to carry */
  }
}

// The boxes on screen now, by key, so text put in from elsewhere shows at once.
const showing = new Map<string, Set<(text: string) => void>>()

/** Puts `text` in a message box, a blank line under whatever's there already, and shows it if the box is on screen. */
export function addToDraft(draft: DraftKey, text: string) {
  const key = stored(draft)
  const before = readDraft(key).trimEnd()
  const next = before ? `${before}\n\n${text}` : text
  writeDraft(key, next)
  showing.get(key)?.forEach((show) => show(next))
}

/** Unsent text, kept per key (a chat, a group) across reloads. `clear` forgets it at once. */
export function useDraft(draft?: DraftKey) {
  const valid = useDraftOwner(draft)
  const key = draft && stored(draft)
  const [text, setText] = useState(() => readDraft(key))
  const [shown, setShown] = useState(key)
  if (shown !== key) {
    setShown(key)
    setText(readDraft(key))
  }
  useEffect(() => {
    if (!key) return
    const boxes = showing.get(key) ?? new Set()
    showing.set(key, boxes.add(setText))
    return () => {
      boxes.delete(setText)
      if (!boxes.size) showing.delete(key)
    }
  }, [key])
  // Saved with every change (a write takes microseconds), so leaving the
  // moment you stop typing loses nothing.
  const change = useCallback(
    (next: string) => {
      setText(next)
      if (key && valid()) writeDraft(key, next)
    },
    [key, valid],
  )
  const clear = useCallback(() => change(''), [change])
  return [text, change, clear] as const
}

// The passages a message answers (features/chat/quote.tsx) wait with the words typed under them.
const QUOTES = 'murmur:draft-quotes:'
/** Where the one passage a message could answer was kept, before it could answer several. */
const QUOTE = 'murmur:draft-quote:'

function readQuotes(key?: string, old?: string): string[] {
  if (!key || !old) return []
  try {
    const kept = localStorage.getItem(key)
    if (kept) {
      const list: unknown = JSON.parse(kept)
      return Array.isArray(list) ? list.filter((q): q is string => typeof q === 'string' && !!q) : []
    }
    const one = localStorage.getItem(old)
    return one ? [one] : []
  } catch {
    return []
  }
}

/** The passages being answered, in the order they were picked, kept per key like the text under them. */
export function useDraftQuotes(draft?: DraftKey) {
  const valid = useDraftOwner(draft)
  const key = draft && stored(draft, QUOTES)
  const old = draft && stored(draft, QUOTE)
  const [quotes, setQuotes] = useState(() => readQuotes(key, old))
  const [shown, setShown] = useState(key)
  if (shown !== key) {
    setShown(key)
    setQuotes(readQuotes(key, old))
  }
  const change = useCallback(
    (next: string[]) => {
      setQuotes(next)
      if (!key || !old || !valid()) return
      try {
        if (next.length) localStorage.setItem(key, JSON.stringify(next))
        else localStorage.removeItem(key)
        localStorage.removeItem(old)
      } catch {
        /* storage unavailable: they just don't outlast a reload */
      }
    },
    [key, old, valid],
  )
  return [quotes, change] as const
}

const MAX_LINES = 8

/**
 * Whether the browser grows a field with its words by itself (`field-sizing`). Then nothing is measured as you
 * type: measuring laid the page out again for every key, felt most on a slower computer, and most of all while an
 * input method builds each syllable a key at a time.
 */
const grows = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content')

/**
 * Grow a textarea with its text, 1 → 8 lines, then scroll. Says whether the words have run past one line since the
 * field was last empty: the message boxes then give them a line of their own, the whole width, above the buttons.
 */
export function useAutoGrow(ref: RefObject<HTMLTextAreaElement | null>, text: string) {
  const [long, setLong] = useState(false)
  if (long && !text) setLong(false)
  const wasLong = useRef(long)
  wasLong.current = long
  // Fits the field to its words where the browser doesn't, and says how many lines they take.
  const measure = useRef<() => number>(undefined)
  // How many lines the words take, asked only while they're on one: layout is due before the frame anyway.
  const lines = useRef<() => number>(() => 1)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    let frame = 0
    let tries = 0
    let width = el.clientWidth
    // One line's height and the room above and below the words, at the size the text is now.
    let line = 0
    let pad = 0
    const sizes = () => {
      const style = getComputedStyle(el)
      line = parseFloat(style.lineHeight)
      pad = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
      return style
    }
    // Folding shut can wrap the last line below the field. Keep a caret at
    // the end in view without pulling someone editing earlier words away.
    const keepCaret = () => {
      if (document.activeElement === el && el.selectionStart === el.value.length) el.scrollTop = el.scrollHeight
    }
    // The browser grows it: only how far is ours, in lines of whatever size the text is now.
    const cap = () => {
      const style = sizes()
      el.style.maxHeight = `calc(${MAX_LINES}lh + ${style.paddingTop} + ${style.paddingBottom})`
    }
    const fit = () => {
      // Not laid out yet (a screen still arriving): keep its natural one line,
      // and measure once it's there, rather than collapse it and grow a beat later.
      if (!el.getClientRects().length) {
        el.style.height = ''
        if (tries++ < 30) frame = requestAnimationFrame(fit)
        return 0
      }
      tries = 0
      // (Measured at no height: no transition may catch that, not even reduced
      // motion's 1ms one, or the field shows collapsed for a frame.)
      el.style.setProperty('transition', 'none', 'important')
      el.style.height = '0px'
      sizes()
      const content = el.scrollHeight - pad
      const max = MAX_LINES * line
      const next = el.clientWidth
      el.style.height = `${pad + Math.min(content, max)}px`
      el.style.overflowY = content > max ? 'auto' : 'hidden'
      if (next < width && content > max) keepCaret()
      width = next
      return content / line
    }
    if (grows) {
      el.style.setProperty('field-sizing', 'content')
      cap()
    }
    measure.current = grows ? undefined : fit
    lines.current = () => (el.offsetHeight - pad) / line
    // The same words take other lines when the window changes width, or the device's text a size
    // (which the iPhone app says the same way: docs/IOS.md).
    const resized = grows ? cap : fit
    window.addEventListener('resize', resized)
    // A change of model can wrap a draft without changing the window. Ignore height changes: those are the words'.
    const observer = new ResizeObserver(() => {
      const next = el.clientWidth
      if (next === width) return
      if (grows && next < width && el.scrollHeight > el.clientHeight) keepCaret()
      const count = grows ? lines.current() : fit()
      width = next
      if (!wasLong.current && el.value && count > 1.5) setLong(true)
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', resized)
    }
  }, [ref])
  useLayoutEffect(() => {
    const count = measure.current?.()
    if (long || !text) return
    if (text.includes('\n') || (count ?? lines.current()) > 1.5) setLong(true)
  }, [text, long])
  return long
}
