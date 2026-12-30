import {
  Fragment,
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react'
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from 'motion/react'
import { ArrowDown, Check, CircleAlert, Clock3, Copy, Moon, PencilLine } from 'lucide-react'
import { useStickToBottom } from 'use-stick-to-bottom'
import { shallow } from 'zustand/shallow'
import { markPlace, readingAt, readingWindow, watchPosition, type Reading } from '@/lib/restore'
import { Buddy } from '@/ui/buddy'
import { Button } from '@/ui/button'
import { Spinner } from '@/ui/spinner'
import { cn } from '@/lib/cn'
import { Contained } from '@/lib/contained'
import type { ChatItem, Speaker } from './types'
import { Work, type WorkItem } from './work'
import { asStep } from './compaction'
import { RichText } from '@/features/media/rich-text'
import { UserAttachments } from '@/features/media/attachments'
import { ToolMedia } from '@/features/media/tool-media-view'
import { Finds } from '@/features/umbrel/cards'
import { placeFinds } from '@/features/umbrel/finds'
import { MachineScreen } from '@/features/machine/machine-screen'
import { placeScreens } from '@/features/machine/shots'
import { MediaProvider, type MediaContext } from '@/features/media/context'
import { ChatAlbum } from '@/features/media/album'
import { mediaPathsOf, proseOf, shows, type CardWords } from '@shared/message.ts'
import { NOTHING_TO_ADD, saysNothing } from '@shared/silence.ts'
import { spokenIds } from '@/features/talk/spoken'
import { Waveform } from '@/features/talk/call-button'
import { ApprovalCard, type OnApprove } from './approval-card'
import { ClarifyCard } from './clarify-card'
import { SecretCard } from './secret-card'
import { MessageActions } from './message-actions'
import { useReplyTap } from './reply-tap'
import { MentionText, MentionsProvider, type MentionMember } from './mention'
import { MessageMenu, useLongPress, type MenuAction } from './message-menu'
import { AFTER_REPLY, ReplyMenu, waitingChoices, type WaitingAction } from './reply-menu'
import { useCopy } from './use-copy'
import { AsideCard, CommandCard } from './side-cards'
import { ERROR_ACTION_LABEL, errorActionOf, type ErrorAction } from './errors'
import { Plan } from './plan'
import { backText } from '@/state/limits'
import { onSeekLatest } from '@/state/seek'
import { keepLength, useHold } from './hold'
import { HelperPill, Helpers, HelpersBack, useCardInSight } from './helpers'
import { WakeLine } from './wake-line'
import { clock, dayName, timeHeaders, useToday } from './times'
import { FailedLine, FindingLine } from '@/features/routines/finding-line'
import { NotedLine } from '@/features/projects/cards'
import { RoutineCard } from '@/features/routines/routine-card'
import type { Suggesting } from '@/state/suggestions'
import { keptOf } from '@shared/routine-approval.ts'
import { SetUp } from './routine-ask'
import { ReactionBadge, ReactionPills, Tapback } from './reactions'
import { BubbleQuote, REPLY_SURFACE, ReplyFace, ReplyPill, passageRange, sourceOf, usePassage, washPassage } from './quote'
import { apiece, splitQuotes } from '@/features/media/parse'
import { useMedia } from '@/lib/use-media'
import { BrowserCard, browserKey, foldedIn, HandCard, placeBrowsers } from '@/features/screen'
import { OPENS_PAGES } from './tool-labels'
import { toolDisplay } from './work-line'
import { cardsIn } from './plugin-card'
import { expectFrames } from '@/state/browser-frames'

type Of<K extends ChatItem['kind']> = Extract<ChatItem, { kind: K }>

export type WordStream = {
  subscribe: (changed: () => void) => () => void
  read: () => Of<'assistant' | 'thinking'> | undefined
}
const noStream: WordStream = { subscribe: () => () => {}, read: () => undefined }

type Block =
  /** `alone`: a step that stands on its own line, which the steps after it don't join. */
  | { kind: 'work'; id: string; items: WorkItem[]; alone?: boolean }
  | { kind: 'text'; id: string; item: Of<'assistant'> }
  | { kind: 'approval'; id: string; item: Of<'approval'> }
  | { kind: 'clarify'; id: string; item: Of<'clarify'> }
  | { kind: 'secret'; id: string; item: Of<'secret'> }
  | { kind: 'error'; id: string; item: Of<'error'> }
  | { kind: 'plan'; id: string; item: Of<'plan'> }
  /** Helpers the agent sent off; `back`, when Hermes woke the agent with them. */
  | { kind: 'helpers'; id: string; items: Of<'helper'>[]; back?: Of<'wake'> }
  | { kind: 'wake'; id: string; item: Of<'wake'> }
  /** One of the chat's routines found something: what opens the agent saying so. */
  | { kind: 'finding'; id: string; item: Of<'finding'> }
  /** The agent asking for a hand with its browser, then how that went. */
  | { kind: 'hand'; id: string; item: Of<'tool'> }

type Section = { id: string; speaker?: Speaker; blocks: Block[] }

type Row =
  | { kind: 'user'; id: string; item: Of<'user'> }
  | { kind: 'notice'; id: string; item: Of<'notice'> }
  | { kind: 'command'; id: string; item: Of<'command'> }
  | { kind: 'aside'; id: string; item: Of<'aside'> }
  /** Your message for after the reply: it waits under it, as it'll be asked. */
  | { kind: 'next'; id: string; item: Of<'user'> }
  /** One of the chat's routines couldn't run: Murmur saying so, not the agent. */
  | { kind: 'failed'; id: string; item: Of<'finding'> }
  /** `woken`: Hermes started it, not you (a helper came back, say); `found`, one of the chat's routines did. */
  | { kind: 'turn'; id: string; sections: Section[]; woken?: boolean; found?: boolean; stoppedAfter?: number }

const DEFAULT_HUE = 278
/** How the buttons over the composer come and go. */
const FLOAT = { type: 'spring', stiffness: 420, damping: 32 } as const
/** The helpers' pill, and the gap under it. */
const PILL_ROOM = 36 + 12
/** How the thread follows a growing reply. */
const SPRING = { damping: 0.75, stiffness: 0.08, mass: 1 }
/** How long a chat that just opened, or a window that changed shape, takes nothing it does for something happening. */
const SETTLE_MS = 1200
/** How long after something happened (a reply ending, a message coming in, a press) what it changes is still followed softly. */
const GLIDE_MS = 1000
/** Rows a long chat paints at first, and how many more join each time you scroll up to the oldest shown. */
const WINDOW = 60
/** Rows kept above a message the thread was opened at, for what led up to it. */
const LEADUP = 8
/** How long the thread takes to settle on a reply the chat is being carried on from. */
const CUT_MS = 320

/**
 * Folds the flat item list into user messages and assistant turns. Settled
 * permission requests from history fold into the work steps; ones settled
 * while you watched (`live`), and any for a saved card, stay put as a
 * receipt. Side questions and command cards asked mid-reply wait until that
 * reply is done, so it reads in one piece. A message for the reply that it
 * hasn't taken in yet, and those for after it, come last, however far it's got.
 */
function toRows(items: ChatItem[], busy: boolean, live: Set<string>): Row[] {
  const rows: Row[] = []
  let turn: Extract<Row, { kind: 'turn' }> | null = null
  let prev = 'start'
  let aside: Row[] = []
  const steering: Row[] = []
  const next: Row[] = []
  // Helpers so far, by who they are: a wake that brings them back shows their faces.
  const sentOff = new Map<string, Of<'helper'>>()

  for (const item of apiece(items)) {
    if (item.kind === 'helper') sentOff.set(item.subagentId, item)
    if (item.kind === 'next') {
      next.push({ kind: 'next', id: item.id, item: asMessage(item) })
      continue
    }
    if (item.kind === 'aside' || item.kind === 'command') {
      const row = { kind: item.kind, id: item.id, item } as Row
      if (turn) aside.push(row)
      else rows.push(row)
      continue
    }
    if (item.kind === 'user' && (item.steering || item.waits)) {
      steering.push({ kind: 'user', id: item.id, item })
      continue
    }
    if (item.kind === 'user' || item.kind === 'notice') {
      if (item.kind === 'user' && item.stoppedAfter != null) {
        // Even a change before the first words leaves a folded line.
        if (!turn) {
          turn = { kind: 'turn', id: `turn-${prev}`, sections: [] }
          rows.push(turn)
        }
        turn.stoppedAfter = item.stoppedAfter
      }
      rows.push(...aside)
      aside = []
      rows.push({ kind: item.kind, id: item.id, item } as Row)
      turn = null
      prev = item.id
      continue
    }
    if (item.kind === 'finding') {
      // A routine found something: the agent speaking up with it, a turn of its own.
      rows.push(...aside)
      aside = []
      if (item.failed) {
        rows.push({ kind: 'failed', id: item.id, item })
        turn = null
        prev = item.id
        continue
      }
      const blocks: Block[] = [
        { kind: 'finding', id: item.id, item },
        { kind: 'text', id: `${item.id}-said`, item: saidOf(item) },
      ]
      rows.push({ kind: 'turn', id: `turn-${item.id}`, sections: [{ id: item.id, blocks }], woken: true, found: true })
      turn = null
      prev = item.id
      continue
    }
    if (item.kind === 'wake') {
      // Hermes woke the agent: a turn of its own, opened by what came back.
      rows.push(...aside)
      aside = []
      const back = item.reason === 'helpers' ? [...sentOff.values()].filter((h) => cameBack(h, item)) : []
      const block: Block =
        item.reason === 'helpers'
          ? { kind: 'helpers', id: item.id, items: back, back: item }
          : { kind: 'wake', id: item.id, item }
      turn = { kind: 'turn', id: `turn-${item.id}`, sections: [{ id: item.id, blocks: [block] }], woken: true }
      rows.push(turn)
      prev = item.id
      continue
    }
    if (!turn) {
      // Keyed by what precedes it, so a placeholder turn becomes the real one in place.
      turn = { kind: 'turn', id: `turn-${prev}`, sections: [] }
      rows.push(turn)
    }
    const speaker = 'speaker' in item ? item.speaker : undefined
    let section = turn.sections.at(-1)
    if (!section || (speaker && section.speaker?.id !== speaker.id)) {
      section = { id: item.id, speaker, blocks: [] }
      turn.sections.push(section)
    }
    const last = section.blocks.at(-1)
    // The same failure reported twice (as an event and as the reply's end) reads once.
    if (item.kind === 'error' && last?.kind === 'error' && last.item.message === item.message) continue
    if (item.kind === 'tool') {
      const display = toolDisplay(item)
      if (display === 'hidden') continue
      if (display === 'hand') {
        section.blocks.push({ kind: 'hand', id: item.id, item })
        continue
      }
    }
    if (item.kind === 'compaction') {
      // Summarizing the chat so far is a moment in the reply, not one of its steps.
      section.blocks.push({ kind: 'work', id: item.id, items: [asStep(item)], alone: true })
    } else if (
      item.kind === 'tool' ||
      item.kind === 'thinking' ||
      (item.kind === 'approval' && item.status !== 'pending' && !item.payment && !live.has(item.id))
    ) {
      if (last?.kind === 'work' && !last.alone) last.items.push(item)
      else section.blocks.push({ kind: 'work', id: item.id, items: [item] })
    } else if (item.kind === 'helper') {
      // Helpers sent off together stack together.
      if (last?.kind === 'helpers' && !last.back) last.items.push(item)
      else section.blocks.push({ kind: 'helpers', id: item.id, items: [item] })
    } else {
      section.blocks.push({ kind: item.kind === 'assistant' ? 'text' : item.kind, id: item.id, item } as Block)
    }
  }

  if (busy && !turn) rows.push({ kind: 'turn', id: `turn-${prev}`, sections: [] })
  rows.push(...aside, ...steering, ...next)
  return rows
}

/** A message held for after the reply, drawn as the message it'll be (the same one each time, so it keeps still). */
const held = new WeakMap<Of<'next'>, Of<'user'>>()
function asMessage(item: Of<'next'>) {
  let out = held.get(item)
  if (!out) held.set(item, (out = { kind: 'user', id: item.id, text: item.text, at: item.at }))
  return out
}

/** What a routine found, as the agent's words (the same ones each time, so its turn keeps still). */
const said = new WeakMap<Of<'finding'>, Of<'assistant'>>()
function saidOf(item: Of<'finding'>) {
  let out = said.get(item)
  if (!out) said.set(item, (out = { kind: 'assistant', id: `${item.id}-said`, text: item.text, streaming: false, at: item.at }))
  return out
}

/**
 * The screens each reply shows that a later reply shows too, by reply: those
 * fold to a line, so the chat has one screen per machine, and one browser per
 * agent, in its latest reply. Joined into one string, so a reply re-renders
 * only when its own changes.
 */
function foldedScreens(rows: Row[]) {
  const turns = rows.filter((row) => row.kind === 'turn')
  const shown = turns.map((row) =>
    row.sections
      .flatMap((s) => s.blocks)
      .flatMap((b) => (b.kind === 'work' ? b.items : []))
      .flatMap((i) =>
        i.kind !== 'tool' ? [] : i.shot ? [i.shot.key] : i.name.startsWith('browser_') ? [browserKey(i.speaker?.id)] : [],
      ),
  )
  const folded = foldedIn(shown)
  return new Map(turns.flatMap((row, i) => (folded[i].length ? [[row.id, folded[i].join('\n')] as const] : [])))
}

/**
 * When a row begins something (your message, the agent woken on its own) and
 * the last time known in it: what the thread's times are placed by. What a
 * routine found says when itself, so it only moves the clock on.
 */
function when(row: Row): { starts?: number; ends?: number } {
  if (row.kind === 'user') return { starts: row.item.at }
  if (row.kind === 'failed') return { ends: row.item.at }
  if (row.kind !== 'turn') return {}
  const blocks = row.sections.flatMap((s) => s.blocks)
  const opener = blocks[0]
  const woke = opener?.kind === 'wake' ? opener.item : opener?.kind === 'helpers' ? opener.back : undefined
  const said = blocks.findLast((b) => b.kind === 'text' || b.kind === 'finding')
  return { starts: woke?.at, ends: said && 'item' in said && 'at' in said.item ? said.item.at : undefined }
}

/** Where the conversation picks up again: the day and the time, the way Messages heads one. */
function TimeHeader({ at, fresh }: { at: number; fresh: boolean }) {
  return (
    <time
      dateTime={new Date(at).toISOString()}
      className={cn('mb-4 block text-center text-caption text-ink-3 select-none', fresh && 'animate-fade')}
    >
      <span className="font-semibold">{dayName(at)}</span> {clock(at)}
    </time>
  )
}

/** Said by the way, between the messages. */
function QuietLine({ children }: { children: ReactNode }) {
  return <p className="mx-auto max-w-sm text-center text-footnote text-balance text-ink-3">{children}</p>
}

/** The row a message is in: its own, or the reply it's part of. */
const holds = (row: Row, itemId: string) =>
  row.id === itemId || (row.kind === 'turn' && row.sections.some((s) => s.blocks.some((b) => b.id === itemId)))

/** Everything a row holds, by id. */
const itemsIn = (row: Row) =>
  row.kind === 'turn' ? row.sections.flatMap((s) => s.blocks.flatMap((b) => ('items' in b ? b.items.map((i) => i.id) : [b.id]))) : [row.id]

/** How long a word found by search stays marked: the length of its animation in styles.css. */
const FIND_MS = 2800

/**
 * A file a reply handed over, opened at from what its agent made: lit in Find's
 * colour, as a halo, since a picture would hide a wash behind it. An outline, so
 * its own ring stays, and an animation rather than a class, so a render of it
 * (a picture loading in) can't put it out. It only fades, so it stays with
 * reduced motion too.
 */
function light(box: HTMLElement) {
  const on = `6px solid ${getComputedStyle(box).getPropertyValue('--found')}`
  box.animate(
    [
      { outline: on },
      { outline: on, offset: 0.4, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
      { outline: '6px solid transparent' },
    ],
    { duration: 2600 },
  )
}

/** Where the words a message was found by are in it, whole words only. */
function wordRanges(message: HTMLElement, words: string[]) {
  if (!words.length) return []
  const either = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  const find = new RegExp(`(?<![\\p{L}\\p{N}])(?:${either})(?![\\p{L}\\p{N}])`, 'giu')
  const ranges: Range[] = []
  const walk = document.createTreeWalker(message, NodeFilter.SHOW_TEXT)
  for (let node = walk.nextNode(); node && ranges.length < 24; node = walk.nextNode()) {
    for (const m of (node.nodeValue ?? '').matchAll(find)) {
      const range = document.createRange()
      range.setStart(node, m.index)
      range.setEnd(node, m.index + m[0].length)
      if (range.getClientRects().length) ranges.push(range)
    }
  }
  return ranges
}

/**
 * Marks words in a message as Find does on a Mac: a yellow lozenge over each
 * that pops up, holds, then fades, a copy of the word drawn over the message
 * rather than into it, so what React rendered is left alone. Gives back the
 * way to take them off early; nothing when none shows.
 */
export function popWords(message: HTMLElement, ranges: Range[]) {
  if (!ranges.length) return undefined
  // Where it falls is where it's measured from: it moves nothing.
  const layer = document.createElement('span')
  layer.setAttribute('aria-hidden', 'true')
  layer.style.position = 'absolute'
  const marks = ranges.map((range) => {
    const mark = document.createElement('span')
    mark.className = 'find'
    mark.textContent = range.toString()
    const type = getComputedStyle(range.startContainer.parentElement ?? message)
    for (const p of TYPE) mark.style[p] = type[p]
    layer.append(mark)
    return mark
  })
  message.append(layer)
  const lay = () => {
    const at = layer.getBoundingClientRect()
    ranges.forEach((range, i) => {
      const word = range.getClientRects()[0]
      if (!word) return
      Object.assign(marks[i].style, {
        left: `${word.left - at.left - 3}px`,
        top: `${word.top - at.top - 1}px`,
        lineHeight: `${word.height}px`,
      })
    })
  }
  lay()
  const ro = new ResizeObserver(lay)
  ro.observe(message)
  const off = () => {
    clearTimeout(timer)
    ro.disconnect()
    layer.remove()
  }
  const timer = setTimeout(off, FIND_MS)
  return off
}

/** What a word's copy takes from the word, so it lies exactly over it. */
const TYPE = [
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'fontStretch',
  'letterSpacing',
  'fontFeatureSettings',
  'fontVariationSettings',
  'textTransform',
] as const

/** One of the helpers a wake brings back: named by it, or (when it names no one) of its errand. */
const cameBack = (h: Of<'helper'>, wake: Of<'wake'>) =>
  wake.subagentIds
    ? wake.subagentIds.includes(h.subagentId)
    : !!wake.delegationId && h.delegationId === wake.delegationId

type Handlers = {
  onApprove: OnApprove
  /** Offers, on a request's "…", to stop asking in this chat: opens the sheet that agrees to it. */
  onStopAsking?: (requestId: string, key?: string) => void
  onAnswer: (requestId: string, answers: Record<string, string>) => void
  /** A masked answer (a login, a code, a key); empty for "not now". */
  onSecret?: (requestId: string, value: string) => void
  onRetry?: () => void
  /** The way out an error offers: Models, or a fresh chat. */
  onErrorAction?: (action: ErrorAction) => void
  /** Tapback on a message, or take yours back (the same emoji again). */
  onReact?: (itemId: string, emoji: string) => void
  /** Call back a helper the agent sent off. */
  onStopHelper?: (subagentId: string) => void
  /** Carries the chat on in a new one from a reply Hermes has saved (the reply's item id). */
  onContinue?: (itemId: string) => void
}

type Extras = {
  onWaiting?: (id: string, action: WaitingAction) => void
  sendNow?: boolean
  /** Your message that can be edited and sent again (the last one, when idle). */
  editableId?: string
  /** The message being rewritten in the composer: it's marked, and what follows it dims. */
  editingId?: string
  onEdit?: (item: Of<'user'>) => void
  /** Puts away a side answer or command card. */
  onDismiss?: (itemId: string) => void
  /** Some of a reply was selected and Reply chosen: the passage goes above the message box. */
  onQuote?: (passage: string) => void
  /**
   * The reply the chat is being carried on from, while its copy is made: what
   * came after it falls away, and it settles where the new chat will show it.
   */
  cut?: string
}

type Props = Handlers &
  Extras & {
    /** Only a conversation on its own page remembers a reading position. */
    remember?: string
    /** As it was on this device, while the saved messages are being read. */
    preview?: boolean
    stream?: WordStream
    items: ChatItem[]
    busy: boolean
    /** The agent this chat is with; colours the working Buddy in one-to-one chats. */
    agent?: Speaker
    emptyState?: ReactNode
    /** Above the first message, scrolling with them: what a routine's run was for. */
    lead?: ReactNode
    /** Hermes has older messages than these: reads them in, as you near the top. */
    onOlder?: () => Promise<void>
    /** The connection is down: a message Hermes hasn't taken yet shows it's waiting. */
    waiting?: boolean
    /** A routine its agent suggested, whose card ran out, can still be set up from here. */
    offers?: boolean
    /**
     * A message to open at (a search result's), the words to mark in it, and when that was asked: asked again, it opens there again.
     * With `spot` it's a place inside the message (Find's), which marks its own words: the thread only moves if that place is out of sight.
     */
    focus?: Focus
    /** Pinned under the messages, e.g. the composer. Messages scroll beneath it. */
    footer?: ReactNode
    className?: string
    /** Which chat the files in it belong to, and how widgets talk back. */
    media?: MediaContext
    /** A group's members, who its messages' @names mean before anyone else. */
    mentions?: MentionMember[]
  }

/**
 * `quote`: a passage inside the message to bring into sight and wash, the way a quote in your bubble goes back to it.
 * `handed`: a file the message hands over (its path), brought into sight and lit the same way.
 */
type Focus = {
  id: string
  at: number
  words?: string[]
  spot?: (message: HTMLElement) => DOMRect | undefined
  quote?: string
  handed?: string
}

const NO_MEDIA: MediaContext = {}

/**
 * The top of what's been read, when Hermes has older messages: the page
 * before is read a screen ahead of you reaching it, and its rows join above
 * without moving what you're reading. A spinner if you get there first;
 * Try again if the read failed.
 */
function Earlier({ load, root }: { load: () => Promise<void>; root: RefObject<HTMLElement | null> }) {
  const ref = useRef<HTMLDivElement>(null)
  const latest = useRef(load)
  latest.current = load
  const [failed, setFailed] = useState(false)
  // Bumped after each read, so a top still in reach reads the next page.
  const [reads, setReads] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el || failed) return
    let live = true
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return
        io.disconnect()
        latest.current().then(
          () => live && setReads((n) => n + 1),
          () => live && setFailed(true),
        )
      },
      { root: root.current, rootMargin: '100% 0px 0px 0px' },
    )
    io.observe(el)
    return () => {
      live = false
      io.disconnect()
    }
  }, [failed, reads, root])
  if (failed)
    return (
      <p className="mb-6 text-center text-footnote text-balance text-ink-3">
        Can’t load earlier messages right now.{' '}
        <button type="button" onClick={() => setFailed(false)} className="pressable font-medium text-accent">
          Try again
        </button>
      </p>
    )
  // Out of the flow, so nothing shifts when it goes.
  return (
    <div ref={ref} className="relative h-0">
      <Spinner className="absolute bottom-2 left-1/2 -translate-x-1/2 text-ink-3" />
    </div>
  )
}

export function Thread({
  remember,
  stream,
  preview = false,
  items,
  busy,
  agent,
  emptyState,
  lead,
  onOlder,
  waiting,
  offers,
  focus: asked,
  footer,
  className,
  media = NO_MEDIA,
  mentions,
  editableId,
  editingId,
  onWaiting,
  sendNow,
  onEdit,
  onDismiss,
  onQuote,
  cut,
  ...handlers
}: Props) {
  // The thread follows what happens in front of you with a soft spring: a
  // reply as it grows, a message as it comes, steps you open. Anything else
  // that changes size (a chat's history laying out, a picture arriving) moves
  // nothing: the thread is at its end again before it's painted.
  const reduced = useReducedMotion()
  const settleUntil = useRef(0)
  const glideUntil = useRef(0)
  if (busy) glideUntil.current = performance.now() + GLIDE_MS
  const still = () => {
    const now = performance.now()
    return reduced || now < settleUntil.current || !(busyNow.current || now < glideUntil.current)
  }
  const busyNow = useRef(busy)
  busyNow.current = busy
  const { scrollRef, contentRef, isAtBottom, scrollToBottom, stopScroll, state: stick } = useStickToBottom({
    initial: 'instant',
    // (Read when the content resizes, so the window above is current.)
    get resize() {
      return still() ? 'instant' : SPRING
    },
  })
  useHold(scrollRef, contentRef, stick, () => !still())
  // What its agents' browsers left is known by the time the replies are drawn.
  const browsed = media.frames ?? media.sessionId
  useEffect(() => void (browsed && expectFrames(browsed)), [browsed])
  // Steady callbacks, so settled turns don't re-render while a reply streams.
  const latest = useRef(handlers)
  latest.current = handlers
  const stable = useMemo<Handlers>(
    () => ({
      onApprove: (id, choice, key, kept) => latest.current.onApprove(id, choice, key, kept),
      onStopAsking: (id, key) => latest.current.onStopAsking?.(id, key),
      onAnswer: (id, answers) => latest.current.onAnswer(id, answers),
      onSecret: (id, value) => latest.current.onSecret?.(id, value),
      onRetry: () => latest.current.onRetry?.(),
      onErrorAction: (action) => latest.current.onErrorAction?.(action),
      onReact: (itemId, emoji) => latest.current.onReact?.(itemId, emoji),
      onStopHelper: (subagentId) => latest.current.onStopHelper?.(subagentId),
      onContinue: (itemId) => latest.current.onContinue?.(itemId),
    }),
    [],
  )

  // A quote in your bubble goes back to the passage it was taken from: the
  // newest of that and wherever the screen last asked to open is where it is.
  const [jump, setJump] = useState<Focus>()
  const focus = jump && (!asked || jump.at >= asked.at) ? jump : asked
  const said = useRef(items)
  said.current = items
  const openQuote = useCallback((itemId: string, quote: string) => {
    const id = sourceOf(apiece(said.current), itemId, quote)
    // (Asked again, even within the same millisecond, it's asked anew. Not found, it stays where it is.)
    if (id) setJump((was) => ({ id, quote, at: Math.max(Date.now(), (was?.at ?? 0) + 1) }))
  }, [])

  // On touch, an older reply's actions come with a tap on it (the newest keeps its own in sight).
  const replyTap = useReplyTap(scrollRef)

  // Some of a reply, selected: Reply floats over it under a pointer, and rises from the message box on touch.
  const touch = useMedia('(pointer: coarse)')
  const [passage, clearPassage] = usePassage(scrollRef, !!onQuote)
  const reply = (text: string) => {
    clearPassage()
    onQuote?.(text)
  }
  // On touch it takes the place of Latest above the message box, where it never
  // sits under the system's own Copy and Look Up: one pill there, saying one or the other.
  const replying = touch ? passage : null

  const watched = useRef(new Set<string>())
  for (const i of items) if (i.kind === 'approval' && i.status === 'pending') watched.current.add(i.id)
  const rows = useMemo(() => toRows(items, busy, watched.current), [items, busy])
  const folded = useMemo(() => foldedScreens(rows), [rows])
  // What the plugins' cards say, wherever in the chat they were made: the same map until there's another.
  const made = useMemo(() => cardsIn(items), [items])
  const cards = useRef(made)
  if (!shallow(cards.current, made)) cards.current = made
  // The time, wherever the conversation picks up after a pause. ("Today" turns over at midnight.)
  const headers = useMemo(() => timeHeaders(rows, when), [rows])
  useToday()
  // A long chat paints its newest rows, and older ones join as you scroll up
  // to them: rendering every saved message up front made opening one slow.
  // Held by the oldest row shown, so another conversation starts afresh.
  const [oldest, setOldest] = useState<string>()
  // Opened at a message further back, it's held by the newest row shown too,
  // and newer ones join as you scroll down to them.
  const [newest, setNewest] = useState<string>()
  const [opened, setOpened] = useState<number>()
  let first = oldest
  let last = newest
  const [reading] = useState(() => remember && readingAt(remember))
  const restored = useRef(false)
  if (reading && !restored.current && !focus && rows.length) {
    const window = readingWindow(rows, reading, WINDOW)
    if (window) {
      first = window.first
      last = window.last
      if (last !== newest) setNewest(last)
    }
  }
  const target = focus && focus.at !== opened ? rows.findIndex((r) => holds(r, focus.id)) : -1
  /** The rows shown when held by these two. */
  const span = (first?: string, last?: string) => {
    const end = last ? rows.findIndex((r) => r.id === last) : -1
    const to = end < 0 ? rows.length : end + 1
    const at = first ? rows.findIndex((r) => r.id === first) : -1
    return { end, to, from: Math.min(at < 0 ? to : at, Math.max(0, to - WINDOW)) }
  }
  if (focus && target >= 0) {
    setOpened(focus.at)
    // A place among the rows already shown leaves them as they are.
    const here = span(first, last)
    if (!(focus.spot || focus.quote) || target < here.from || target >= here.to) {
      first = rows[Math.max(0, target - LEADUP)].id
      last = target + WINDOW < rows.length - 1 ? rows[target + WINDOW].id : undefined
      setOldest(first)
      setNewest(last)
    }
  }
  const { end, to, from } = span(first, last)
  if (newest && end < 0) setNewest(undefined)
  if (rows.length && rows[from].id !== oldest) setOldest(rows[from].id)
  const shown = from || to < rows.length ? rows.slice(from, to) : rows
  // Somewhere back in the chat, with newer rows below what's shown.
  const back = to < rows.length
  // Saying something else, or stopping the agent, passes over whatever it had suggested.
  const passed = rows.findLastIndex((row) => row.kind === 'user' || row.kind === 'next' || row.kind === 'notice')

  // History appears without animation: whatever is there on first paint, and
  // any batch of several items landing at once (a transcript loading late).
  // `known` is everything shown so far; `seen` what arrived as history.
  const seen = useRef<Set<string> | null>(null)
  const known = useRef<Set<string> | null>(null)
  seen.current ??= new Set()
  known.current ??= new Set()
  const isNew = (id: string) => !seen.current!.has(id)
  const fresh = new Set([...items, ...rows].map((x) => x.id).filter((id) => !known.current!.has(id)))
  // (Except the first message of a new chat: that one you just sent.)
  const justSent = items.length === 1 && items[0].kind === 'user'
  // (A ref, not a local: the render that took them in may not be the one committed.)
  const landed = useRef(false)
  const showingCopy = useRef(preview)
  if (fresh.size && (showingCopy.current || (!known.current.size && !justSent) || fresh.size > 4)) {
    landed.current = true
    fresh.forEach((id) => seen.current!.add(id))
  } else if (fresh.size && !busy) {
    // What happens now happens at the end. Something that turns up further back
    // (what a routine found, read after the chat was) was there all along.
    const end = rows.findLastIndex((r) => !fresh.has(r.id))
    for (const row of rows.slice(0, Math.max(0, end)))
      if (fresh.has(row.id)) for (const id of [row.id, ...itemsIn(row)]) seen.current!.add(id)
  }
  showingCopy.current = preview
  if (!landed.current && [...fresh].some(isNew)) glideUntil.current = performance.now() + GLIDE_MS
  fresh.forEach((id) => known.current!.add(id))

  // Sending always brings you back to the bottom (one for after the reply too); a
  // message that arrived with the history is already there.
  const lastUser = items.findLast((i) => i.kind === 'user' || i.kind === 'next')?.id
  const lastUserIsNew = !!lastUser && isNew(lastUser)
  const prevUser = useRef(lastUser)
  // Back to the end from further back: its rows are shown, then it's scrolled to.
  // (A message it was opened at no longer holds it in place.)
  const toEnd = useRef(false)
  const settling = useRef<() => void>(undefined)
  const toLatest = () => {
    settling.current?.()
    if (!back) return void scrollToBottom(reduced ? 'instant' : 'smooth')
    toEnd.current = true
    setNewest(undefined)
    setOldest(undefined)
  }
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!toEnd.current || !el || back) return
    toEnd.current = false
    el.scrollTop = el.scrollHeight
    void scrollToBottom('instant')
  })
  const openedAgain = useEffectEvent(toLatest)
  useEffect(() => onSeekLatest(() => openedAgain()), [])
  useEffect(() => {
    if (prevUser.current === lastUser) return
    prevUser.current = lastUser
    if (!lastUserIsNew) return
    settling.current?.()
    if (back) toLatest()
    else void scrollToBottom(still() ? 'instant' : 'smooth')
  })

  const lastTurn = rows.findLast((r) => r.kind === 'turn')?.id
  // Who reads replies aloud: the agent in a one-to-one chat.
  const voice = media.profile ?? agent?.id
  const editingAt = editingId ? shown.findIndex((r) => r.id === editingId) : -1
  const cutAt = cut ? shown.findIndex((r) => holds(r, cut)) : -1
  const cutRow = cutAt >= 0 ? shown[cutAt].id : undefined

  // The composer floats over the end of the thread, outside the message log;
  // the log keeps room for it underneath.
  // (Sized straight from the measure, so the room is there before the first paint.)
  const footerRef = useRef<HTMLDivElement>(null)
  const spacerRef = useRef<HTMLDivElement>(null)
  // Room kept for what floats above the composer while you're at the end (the helpers' pill).
  const floatRoom = useRef(0)
  const [under, setUnder] = useState(0)
  useLayoutEffect(() => {
    const el = footerRef.current
    if (!el) return
    const measure = () => {
      if (spacerRef.current) spacerRef.current.style.height = `${el.offsetHeight + floatRoom.current}px`
      setUnder(Math.round(el.offsetHeight / 8) * 8)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Helpers still out (the newest ones sent), with the ones sent alongside them and whose they are.
  const errand = useMemo(() => {
    for (const row of [...rows].reverse()) {
      if (row.kind !== 'turn') continue
      for (const section of [...row.sections].reverse())
        for (const block of section.blocks)
          if (block.kind === 'helpers' && !block.back && block.items.some((h) => h.status === 'running'))
            return { items: block.items, speaker: section.speaker ?? agent }
    }
  }, [rows, agent])
  const outIds = errand?.items.flatMap((h) => (h.status === 'running' ? [h.id] : [])) ?? []
  const cardInSight = useCardInSight(scrollRef, outIds, under)
  const pill = !!errand && outIds.length > 0 && !cardInSight

  // The pill floats over the end of the thread too, so the log makes room for it
  // there: it never sits on the last reply. (The room eases in and out.) Once the
  // last helper is back, the room waits for the turn that wakes the agent, whose
  // line takes the pill's place, so the thread doesn't dip first and then jump.
  const lastRow = rows.at(-1)?.id ?? ''
  const heldAt = useRef<string | null>(null)
  useLayoutEffect(() => {
    const spacer = spacerRef.current
    const footer = footerRef.current
    if (!spacer || !footer) return
    const fit = (room: number) => {
      if (floatRoom.current === room) return
      floatRoom.current = room
      const height = `${footer.offsetHeight + room}px`
      spacer.animate([{ height: spacer.style.height }, { height }], {
        duration: reduced ? 0 : 320,
        easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
      })
      spacer.style.height = height
    }
    if (pill) {
      heldAt.current = null
      return fit(PILL_ROOM)
    }
    if (!floatRoom.current) return
    // Gone because its card came into sight, or the woken turn is here.
    if (outIds.length || (heldAt.current !== null && heldAt.current !== lastRow)) return fit(0)
    heldAt.current ??= lastRow
    const wait = setTimeout(() => fit(0), 2500)
    return () => clearTimeout(wait)
  }, [pill, outIds.length, lastRow, reduced])

  function holdLine(el: HTMLElement, content: HTMLElement, place: () => void) {
    // Until you scroll, or it's settled.
    const ro = new ResizeObserver(() => place())
    ro.observe(content)
    const events = ['wheel', 'touchstart', 'keydown', 'pointerdown']
    let timer: ReturnType<typeof setTimeout> | undefined
    const done = () => {
      clearTimeout(timer)
      ro.disconnect()
      for (const e of events) el.removeEventListener(e, done)
      if (settling.current === done) settling.current = undefined
    }
    for (const e of events) el.addEventListener(e, done, { passive: true })
    timer = setTimeout(done, SETTLE_MS)
    settling.current = done
  }

  // A thread can have a different number of rows above you after a reload. Hold the line you were
  // reading while markdown and pictures settle, just as when opening at a search result.
  function holdReading(el: HTMLElement, content: HTMLElement, line: Reading) {
    settling.current?.()
    stopScroll()
    const place = () => {
      const row = el.querySelector<HTMLElement>(`[data-row="${CSS.escape(line.row)}"]`)
      if (row) el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - line.offset
      else el.scrollTop = line.top
    }
    place()
    holdLine(el, content, place)
  }

  useLayoutEffect(() => {
    const el = scrollRef.current
    const content = contentRef.current
    if (!el || !content || !reading || restored.current || !rows.length || focus) return
    restored.current = true
    landed.current = false
    holdReading(el, content, reading)
  })

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !remember || el.closest('[inert]')) return
    let savedTop: number | undefined
    let line: Reading | undefined
    // Back can restore the old document, then change the line breaks a frame later.
    const back = (event: PageTransitionEvent) => {
      if (event.persisted && line && contentRef.current) holdReading(el, contentRef.current, line)
    }
    window.addEventListener('pageshow', back)
    const stop = watchPosition(el, () => {
      // At pagehide a browser can already be laying out for another viewport. Don't remeasure
      // the message against that layout if the reader hasn't moved since we last saw it.
      if (savedTop === el.scrollTop) return
      const rows = el.querySelectorAll<HTMLElement>('[data-row]')
      if (!rows.length) return
      savedTop = el.scrollTop
      // At the end, follow anything that arrived while away.
      if (!newerRef.current && el.scrollHeight - el.scrollTop - el.clientHeight < 32) {
        line = undefined
        return markPlace(remember, { reading: undefined })
      }
      const top = el.getBoundingClientRect().top
      const row = Array.from(rows).find((r) => r.getBoundingClientRect().bottom > top + 96)
      if (!row) return
      line = {
        row: row.dataset.row!,
        first: rows[0].dataset.row,
        last: rows[rows.length - 1].dataset.row,
        offset: row.getBoundingClientRect().top - top,
        top: el.scrollTop,
      }
      markPlace(remember, { reading: line })
    })
    return () => {
      stop()
      window.removeEventListener('pageshow', back)
    }
  }, [remember, scrollRef, contentRef])

  // History that lands is already scrolled to its end when it first paints.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!landed.current || !el) return
    landed.current = false
    // (Unless you've scrolled up to read: that stays where it is.)
    if (!stick.isAtBottom) return
    settleUntil.current = performance.now() + SETTLE_MS
    el.scrollTop = el.scrollHeight
  })

  // A window that changes shape (a phone turned, a folding one opened or closed, the keyboard coming up) keeps a
  // thread that was at its end at its end. The words wrap anew and the browser moves the scroll to fit, which
  // reads as a scroll up to what follows the reply; so where you were is noted before the window moves, not after.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    let atEnd = true
    let width = el.clientWidth
    let height = el.clientHeight
    const onScroll = () => {
      // Reflow may send a scroll ahead of its resize. Once the new size is known,
      // even the first scroll away from the end belongs to the reader.
      if (width !== el.clientWidth || height !== el.clientHeight) return
      atEnd = el.scrollHeight - el.scrollTop - height < 32
    }
    const ro = new ResizeObserver(() => {
      width = el.clientWidth
      height = el.clientHeight
      if (!atEnd) return
      settleUntil.current = performance.now() + SETTLE_MS
      el.scrollTop = el.scrollHeight
      void scrollToBottom('instant')
    })
    onScroll()
    el.addEventListener('scroll', onScroll, { passive: true })
    ro.observe(el)
    return () => {
      el.removeEventListener('scroll', onScroll)
      ro.disconnect()
    }
  }, [scrollRef, scrollToBottom])

  // Older rows join a screen before you reach them, and you stay on the lines
  // you were reading (useHold). Watched afresh after each, so one that still leaves you
  // near the top brings the next.
  const olderRef = useRef<HTMLDivElement>(null)
  const above = from ? rows[Math.max(0, from - WINDOW)].id : undefined
  useEffect(() => {
    const el = scrollRef.current
    const sentinel = olderRef.current
    if (!el || !sentinel || !above) return
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setOldest(above)
      },
      { root: el, rootMargin: '100% 0px 0px 0px' },
    )
    io.observe(sentinel)
    return () => io.disconnect()
  }, [above, scrollRef])

  // Further back, newer rows join a screen before you reach the last one
  // shown. They're not the end of the chat, so the thread doesn't follow
  // them down; the last of them is, and from there it's the live chat again.
  const newerRef = useRef<HTMLDivElement>(null)
  const below = back ? (to + WINDOW < rows.length ? rows[to - 1 + WINDOW].id : '') : undefined
  useEffect(() => {
    const el = scrollRef.current
    const sentinel = newerRef.current
    if (!el || !sentinel || below === undefined) return
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return
        stopScroll()
        setNewest(below || undefined)
      },
      { root: el, rootMargin: '0px 0px 100% 0px' },
    )
    io.observe(sentinel)
    return () => io.disconnect()
  }, [below, scrollRef, stopScroll])

  // Opened at a message: it sits a little way down the screen with the words
  // it was found by marked, and stays put while what's above it lays out.
  const placed = useRef<number>(undefined)
  useLayoutEffect(() => {
    const el = scrollRef.current
    const content = contentRef.current
    if (!el || !content || !focus || opened !== focus.at || placed.current === focus.at) return
    const message = el.querySelector<HTMLElement>(`[data-message="${CSS.escape(focus.id)}"]`)
    if (!message) return
    placed.current = focus.at
    settling.current?.()
    stopScroll()
    // A passage it quotes is a place inside it too, and so is a file it hands over.
    const quoted = focus.quote ? passageRange(message, focus.quote) : undefined
    // (Its own box: the picture, the file's card, the page's frame.)
    const handed = focus.handed
      ? message.querySelector<HTMLElement>(`[data-handed="${CSS.escape(focus.handed)}"] [data-box]`)
      : null
    const spotOf =
      focus.spot ??
      (quoted && (() => quoted.getBoundingClientRect())) ??
      (handed && (() => handed.getBoundingClientRect()))
    const place = () => {
      if (!message.isConnected) return settling.current?.()
      const top = parseFloat(getComputedStyle(el).paddingTop) || 0
      const room = el.clientHeight - top - under
      const frame = el.getBoundingClientRect()
      if (spotOf) {
        // A place inside the message, once it's drawn: left alone where it can be read already.
        const spot = spotOf(message)
        if (!spot) return
        const clear = spot.top >= frame.top + top + 12 && spot.bottom <= frame.bottom - under - 12
        if (!clear) el.scrollTop += spot.top - frame.top - (top + Math.max(16, (room - spot.height) * 0.4))
        return
      }
      const offset = top + Math.max(16, (room - message.offsetHeight) * 0.4)
      el.scrollTop += message.getBoundingClientRect().top - frame.top - offset
    }
    place()
    if (quoted) washPassage(message, quoted)
    else if (handed) light(handed)
    else if (!focus.spot && !popWords(message, wordRanges(message, focus.words ?? []))) {
      message.classList.remove('found')
      void message.offsetWidth
      message.classList.add('found')
    }
    holdLine(el, content, place)
  })
  useEffect(() => () => settling.current?.(), [])

  // Carrying on in a new chat: the reply it's cut at glides to where the new
  // chat will show it, at the end above the message box, while what came
  // after it falls away. The new chat then takes over without anything moving.
  useLayoutEffect(() => {
    const el = scrollRef.current
    const row = cutRow ? el?.querySelector<HTMLElement>(`[data-row="${CSS.escape(cutRow)}"]`) : null
    if (!el || !row?.parentElement) return
    const pad = parseFloat(getComputedStyle(row.parentElement).paddingBottom) || 0
    const end = row.getBoundingClientRect().bottom - el.getBoundingClientRect().top + el.scrollTop
    const to = Math.max(0, Math.round(end + pad + (spacerRef.current?.offsetHeight ?? 0) - el.clientHeight))
    const from = el.scrollTop
    settling.current?.()
    stopScroll()
    if (reduced || Math.abs(to - from) < 1) return void (el.scrollTop = to)
    const began = performance.now()
    let frame = requestAnimationFrame(function step(now) {
      const t = Math.min(1, (now - began) / CUT_MS)
      el.scrollTop = from + (to - from) * (1 - (1 - t) ** 3)
      if (t < 1) frame = requestAnimationFrame(step)
    })
    return () => cancelAnimationFrame(frame)
  }, [cutRow, reduced, scrollRef, stopScroll])

  // What can be seen of the thread, between the header and the message box: where Reply may float.
  const sight = () => {
    const el = scrollRef.current
    return {
      top: el ? el.getBoundingClientRect().top + (parseFloat(getComputedStyle(el).paddingTop) || 0) : 0,
      bottom: footerRef.current?.getBoundingClientRect().top ?? window.innerHeight,
    }
  }

  return (
    <MotionConfig reducedMotion="user">
      <MediaProvider value={media}>
        <ChatAlbum>
        <MentionsProvider members={mentions}>
          <div className={cn('hue-scope relative h-full min-h-0', className)}>
            {/* (A layer of its own: what's stacked inside a message stays under whatever floats over the thread.) */}
            <div
              ref={scrollRef}
              className="isolate h-full overflow-y-auto overscroll-contain [overflow-anchor:none]"
              role="log"
              aria-label="Messages"
              onPointerDownCapture={replyTap.onPointerDownCapture}
              onClick={replyTap.onClick}
            >
              <div
                ref={contentRef}
                className="relative flex min-h-full flex-col"
                // Something pressed (steps opened, a card answered) changes size in front of you.
                onClickCapture={(e) => {
                  glideUntil.current = performance.now() + GLIDE_MS
                  keepLength(e.currentTarget)
                }}
              >
                {/* One reading column (~688px of text), shared with the composer below. */}
                <div className="relative mx-auto flex w-full max-w-[736px] flex-1 flex-col px-4 pt-6 pb-12 sm:px-6">
                  {/* The chat's opening (a routine run's header) waits above its first message. */}
                  {from ? (
                    <div ref={olderRef} aria-hidden />
                  ) : onOlder && rows.length ? (
                    <Earlier load={onOlder} root={scrollRef} />
                  ) : (
                    lead
                  )}
                  {rows.length === 0 && emptyState ? (
                    <div className="flex flex-1 flex-col items-center justify-center">{emptyState}</div>
                  ) : (
                    // Rows that leave (an edited message's old reply, an undo) fold away
                    // in place while the rest carries on.
                    // The saved reply can have a different key. Don't animate the preview out beside it.
                    <AnimatePresence key={preview ? 'preview' : 'live'} initial={false} mode="popLayout">
                      {shown.map((row, i) => {
                        // 24px between exchanges; a reply sits closer (16px) to what it answers.
                        const gap = i === 0 ? '' : row.kind === 'turn' && shown[i - 1].kind === 'user' ? 'mt-4' : 'mt-6'
                        // An edited message keeps its place (and its bubble).
                        const key = row.kind === 'user' ? (row.item.was ?? row.id) : row.id
                        let content: ReactNode
                        if (row.kind === 'user')
                          content = (
                            <UserMessage
                              item={row.item}
                              isNew={isNew(key)}
                              onEdit={row.id === editableId ? onEdit : undefined}
                              editing={i === editingAt}
                              waiting={waiting && row.item.pending ? 'connection' : undefined}
                              onQuote={openQuote}
                            />
                          )
                        else if (row.kind === 'next')
                          content = onWaiting ? (
                            <WaitingMessage item={row.item} isNew={isNew(key)} sendNow={!!sendNow} onPick={onWaiting} />
                          ) : <UserMessage item={row.item} isNew={isNew(key)} waiting="reply" onQuote={openQuote} />
                        else if (row.kind === 'notice') content = <QuietLine>{row.item.text}</QuietLine>
                        else if (row.kind === 'failed') content = <FailedLine item={row.item} agentId={agent?.id} />
                        else if (row.kind === 'command')
                          content = <CommandCard item={row.item} isNew={isNew(row.id)} onDismiss={onDismiss} />
                        else if (row.kind === 'aside')
                          content = <AsideCard item={row.item} isNew={isNew(row.id)} onDismiss={onDismiss} />
                        else {
                          const last = row.id === lastTurn
                          content = (
                            <Turn
                              stream={last ? stream : undefined}
                              speakKey={`${media.sessionId ?? ''}:${row.id}`}
                              sections={row.sections}
                              woken={row.woken}
                              stoppedAfter={row.stoppedAfter}
                              live={busy && last}
                              last={last}
                              open={replyTap.open === row.id}
                              agent={agent}
                              voice={voice}
                              isNew={isNew(row.id)}
                              folded={folded.get(row.id)}
                              cards={cards.current}
                              offers={offers && from + i > passed}
                              onApprove={stable.onApprove}
                              onStopAsking={handlers.onStopAsking ? stable.onStopAsking : undefined}
                              onAnswer={stable.onAnswer}
                              onSecret={handlers.onSecret ? stable.onSecret : undefined}
                              // Trying again asks your last message again: a turn Hermes started isn't one of those.
                              onRetry={last && !row.woken && handlers.onRetry ? stable.onRetry : undefined}
                              onErrorAction={last && handlers.onErrorAction ? stable.onErrorAction : undefined}
                              // What a routine found is kept with its run, not here: there's nothing to react to.
                              onReact={handlers.onReact && !row.found ? stable.onReact : undefined}
                              onStopHelper={handlers.onStopHelper ? stable.onStopHelper : undefined}
                              // What a routine found is its run's to carry on, and one copy at a time is plenty.
                              onContinue={handlers.onContinue && !row.found && !cut ? stable.onContinue : undefined}
                            />
                          )
                        }
                        return (
                          <motion.div
                            key={key}
                            data-row={row.id}
                            className={cn(
                              gap,
                              'transition-[opacity,translate] duration-300 ease-(--ease-out)',
                              editingAt >= 0 && i > editingAt && 'opacity-40',
                              // Carried on from the reply above: these aren't part of the new chat.
                              cutAt >= 0 && i > cutAt && 'pointer-events-none translate-y-2 opacity-0',
                            )}
                            exit={{
                              opacity: 0,
                              scale: 0.98,
                              y: -4,
                              transition: { duration: 0.22, ease: [0.16, 1, 0.3, 1] },
                            }}
                            style={{ transformOrigin: '50% 0%' }}
                          >
                            {headers.has(row.id) && <TimeHeader at={headers.get(row.id)!} fresh={isNew(key)} />}
                            <Contained of={row} fallback={<QuietLine>Can’t show this part of the chat.</QuietLine>}>{content}</Contained>
                          </motion.div>
                        )
                      })}
                    </AnimatePresence>
                  )}
                  {back && <div ref={newerRef} aria-hidden />}
                </div>

                <div ref={spacerRef} aria-hidden className="flex-none" />
              </div>
            </div>
            <div ref={footerRef} className="pointer-events-none absolute inset-x-0 bottom-0 z-10">
              {/* The page closes under the message box: whole from the screen's foot to the middle of its one
                  row (so no line of the thread is ever read below it), thinning out above. */}
              <div
                aria-hidden
                className="absolute inset-x-0 top-6 bottom-0 bg-linear-to-t from-bg from-[calc(env(safe-area-inset-bottom)+2.25rem)] to-transparent"
              />
              <div className="pointer-events-auto relative mx-auto w-full max-w-[736px]">
                {/* Floating just above the composer: helpers still out, and the way back down. */}
                <div className="pointer-events-none absolute inset-x-0 bottom-full mb-3 flex justify-center gap-2 px-4">
                  <AnimatePresence mode="popLayout">
                    {errand && pill && (
                      <motion.div
                        key="helpers"
                        layout="position"
                        initial={{ opacity: 0, y: 8, scale: 0.94 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 8, scale: 0.94 }}
                        transition={FLOAT}
                        className="pointer-events-auto min-w-0"
                      >
                        <HelperPill
                          items={errand.items}
                          agent={errand.speaker}
                          hue={errand.speaker?.hue ?? DEFAULT_HUE}
                          scrollRef={scrollRef}
                        />
                      </motion.div>
                    )}
                    {(replying || !isAtBottom || back) && (
                      <motion.button
                        key="latest"
                        type="button"
                        layout="position"
                        data-reply-pill={replying ? '' : undefined}
                        // Pressing Reply leaves the selection, and the focus, where they are.
                        onPointerDown={replying ? (e) => e.preventDefault() : undefined}
                        onClick={() => (replying ? reply(replying.text) : toLatest())}
                        initial={{ opacity: 0, y: 8, scale: 0.94 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 8, scale: 0.94 }}
                        transition={FLOAT}
                        className={cn(
                          'pointer-events-auto relative flex h-9 flex-none items-center rounded-full pr-3.5 pl-3 text-footnote font-medium text-ink shadow-float ring-[0.5px] ring-line-strong transition-colors duration-200 after:absolute after:-inset-1',
                          replying ? REPLY_SURFACE : 'glass',
                        )}
                      >
                        {/* The one gives way to the other in place: its words change, the pill stays. */}
                        <AnimatePresence mode="popLayout" initial={false}>
                          <motion.span
                            key={replying ? 'reply' : 'latest'}
                            className="flex items-center gap-1.5"
                            initial={{ opacity: 0, y: 6 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -6, transition: { duration: 0.12 } }}
                            transition={FLOAT}
                          >
                            {replying ? (
                              <ReplyFace />
                            ) : (
                              <>
                                <ArrowDown size={15} strokeWidth={2} aria-hidden />
                                Latest
                              </>
                            )}
                          </motion.span>
                        </AnimatePresence>
                      </motion.button>
                    )}
                  </AnimatePresence>
                </div>
                {footer}
              </div>
            </div>
            {!touch && <ReplyPill passage={passage} {...(passage ? sight() : { top: 0, bottom: 0 })} onReply={reply} />}
          </div>
        </MentionsProvider>
        </ChatAlbum>
      </MediaProvider>
    </MotionConfig>
  )
}

const BUBBLE = 'rounded-[20px] rounded-br-md bg-user-bubble px-4 py-2.5 text-body break-words whitespace-pre-wrap'

/** What a message that goes by itself waits for: the connection to be back, or the reply under way to end (Ask next). */
type Wait = 'connection' | 'reply'

/** Beside a message that goes by itself later. */
function Waiting({ on }: { on: Wait }) {
  const label = on === 'reply' ? 'Sends after this reply' : 'Waiting to send'
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="absolute right-full bottom-0 flex size-8 animate-fade items-center justify-center pr-1 text-ink-3"
    >
      <Clock3 size={15} strokeWidth={1.75} />
    </span>
  )
}

const WaitingMessage = memo(function WaitingMessage({
  item, isNew, sendNow, onPick,
}: {
  item: Of<'user'>
  isNew: boolean
  sendNow: boolean
  onPick: NonNullable<Extras['onWaiting']>
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const id = useId()
  const { quotes, text } = splitQuotes(item.text)
  const choices = waitingChoices(sendNow, (action) => onPick(item.id, action))
  return (
    <div data-message={item.id} className={cn('flex flex-col items-end gap-1', isNew && 'animate-pop origin-bottom-right')}>
      <div className="relative max-w-[80%]">
        <button
          type="button" dir="auto" ref={anchor} aria-haspopup="menu" aria-expanded={open}
          aria-controls={open ? id : undefined} aria-describedby={`${id}-caption`}
          onClick={() => setOpen(!open)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              setOpen(true)
            }
          }}
          className={cn(BUBBLE, 'block min-h-11 max-w-full text-start transition-opacity duration-150', !open && 'opacity-55')}
        >
          {quotes.map((quote, n) => <BubbleQuote key={n} quote={quote} still />)}
          {text}
        </button>
        <span aria-hidden className="absolute bottom-0 flex size-8 items-center justify-center pe-1 text-ink-3 [inset-inline-end:100%]">
          <Clock3 size={15} strokeWidth={1.75} />
        </span>
      </div>
      <span id={`${id}-caption`} className="text-right text-caption text-ink-3">{AFTER_REPLY}</span>
      <ReplyMenu id={id} waiting open={open} setOpen={setOpen} anchor={anchor} trigger={anchor} choices={choices} />
    </div>
  )
})

const quiet =
  'pressable relative inline-flex size-8 items-center justify-center rounded-full text-ink-3 hover:bg-fill-1 hover:text-ink-2 after:absolute after:-inset-1.5'

const UserMessage = memo(function UserMessage({
  item,
  isNew,
  onEdit,
  editing,
  waiting,
  onQuote,
}: {
  item: Of<'user'>
  isNew: boolean
  /** Only for the message that can be edited. */
  onEdit?: (item: Of<'user'>) => void
  /** Being rewritten in the composer right now. */
  editing?: boolean
  /** It goes by itself later: once the connection is back, or (Ask next) once the reply under way is done. */
  waiting?: Wait
  /** A tap on the passage it quotes goes back to where that was said. */
  onQuote?: (itemId: string, quote: string) => void
}) {
  const { copied, copy } = useCopy()
  const [held, setHeld] = useState<HTMLElement | null>(null)
  const close = useCallback(() => setHeld(null), [])
  const press = useLongPress(setHeld)
  // The parts of a reply it answers, when it opens with any, and the words under them.
  const { quotes, text } = useMemo(() => splitQuotes(item.text), [item.text])
  // (What you wrote is what's copied; passages sent by themselves, those.)
  const mine = text || quotes.join('\n\n')
  const actions: MenuAction[] = [
    ...(onEdit ? [{ label: 'Edit', icon: PencilLine, onSelect: () => onEdit(item) }] : []),
    { label: 'Copy', icon: Copy, onSelect: () => void copy(mine) },
  ]

  return (
    <div
      data-message={item.id}
      className={cn('group/user flex flex-col items-end gap-1.5', isNew && 'animate-pop origin-bottom-right')}
    >
      {!!item.attachments?.length && (
        <UserAttachments
          items={item.attachments}
          className={cn('relative [&>*]:transition-opacity [&>*]:duration-300', waiting && '[&>:not([role=img])]:opacity-50')}
        >
          {!item.text && waiting && <Waiting on={waiting} />}
        </UserAttachments>
      )}
      {!!item.images?.length && !item.attachments?.length && (
        <div className="flex max-w-[80%] flex-wrap justify-end gap-1.5">
          {item.images.map((src, i) => (
            <img
              key={i}
              src={src}
              alt=""
              className="size-28 rounded-lg object-cover ring-[0.5px] ring-line-strong sm:size-36"
              draggable={false}
            />
          ))}
        </div>
      )}
      {item.text && (
        <>
          <div className="relative max-w-[80%]">
            <ReactionBadge reactions={item.reactions} />
            <div
              dir="auto"
              {...press}
              className={cn(
                BUBBLE,
                'ring-offset-bg transition-[opacity,box-shadow] duration-300 ease-(--ease-out) [-webkit-touch-callout:none] [@media(pointer:coarse)]:select-none',
                editing && 'ring-2 ring-accent ring-offset-2',
                waiting && 'opacity-50',
                held && 'opacity-0',
              )}
            >
              {spokenIds.has(item.id) && (
                <span className="mr-1.5 inline-flex align-[-1px] text-accent" role="img" aria-label="Said out loud">
                  <Waveform size={13} />
                </span>
              )}
              {/* An edit swaps the words in place. */}
              <span key={item.text} className={cn(item.was && 'animate-fade')}>
                {quotes.length > 0 && (
                  <span className={cn('flex flex-col gap-1.5', text ? 'mb-1.5' : '-mb-0.5')}>
                    {quotes.map((quote, n) => (
                      <BubbleQuote key={n} quote={quote} onOpen={onQuote && (() => onQuote(item.id, quote))} />
                    ))}
                  </span>
                )}
                <MentionText text={text} />
              </span>
            </div>
            {waiting && <Waiting on={waiting} />}
            {/* On hover-capable screens, when it was sent and quiet actions appear beside it. */}
            <div
              className={cn(
                'absolute right-full bottom-0 hidden items-center gap-0.5 pr-1 opacity-0 transition-opacity duration-150 group-hover/user:opacity-100 focus-within:opacity-100 [@media(hover:hover)]:flex',
                waiting && '[@media(hover:hover)]:hidden',
              )}
            >
              {/* (Where there's room: a narrow window has it a right-click away.) */}
              {!!item.at && (
                <time
                  dateTime={new Date(item.at).toISOString()}
                  className="mr-1.5 text-caption whitespace-nowrap text-ink-3 tabular-nums max-sm:hidden"
                >
                  {clock(item.at)}
                </time>
              )}
              {onEdit && (
                <button type="button" className={quiet} onClick={() => onEdit(item)} aria-label="Edit" title="Edit">
                  <PencilLine size={16} strokeWidth={1.75} />
                </button>
              )}
              <button
                type="button"
                className={quiet}
                onClick={() => copy(mine)}
                aria-label={copied ? 'Copied' : 'Copy'}
                title="Copy"
              >
                {copied ? (
                  <Check size={16} strokeWidth={2} className="animate-fade text-ink-2" />
                ) : (
                  <Copy size={16} strokeWidth={1.75} />
                )}
              </button>
            </div>
          </div>
          <MessageMenu
            anchor={held}
            actions={actions}
            onClose={close}
            note={
              !!item.at && (
                <>
                  <span className="font-semibold">{dayName(item.at)}</span> {clock(item.at)}
                </>
              )
            }
            bubble={
              <div dir="auto" className={cn(BUBBLE, 'w-full shadow-float')}>
                {quotes.length > 0 && (
                  <span className={cn('flex flex-col gap-1.5', text ? 'mb-1.5' : '-mb-0.5')}>
                    {quotes.map((quote, n) => (
                      <BubbleQuote key={n} quote={quote} still />
                    ))}
                  </span>
                )}
                <MentionText text={text} still />
              </div>
            }
          />
        </>
      )}
    </div>
  )
})

type TurnProps = Handlers & {
  stream?: WordStream
  stoppedAfter?: number
  /** Identifies this reply while it's read aloud. */
  speakKey: string
  sections: Section[]
  /** Hermes started it, not you. */
  woken?: boolean
  live: boolean
  last: boolean
  /** Tapped, on a touch screen: an older reply's actions show while it is. */
  open: boolean
  agent?: Speaker
  /** Which agent's voice reads it aloud (falls back to whoever spoke last). */
  voice?: string
  isNew: boolean
  /** The screens a later reply shows too (machines, an agent's browser), one per line: here they fold to a line. */
  folded?: string
  /** What the plugins' cards in it say. */
  cards?: CardWords
  /** Nothing's been said since: a routine it suggested, whose card ran out, can still be set up. */
  offers?: boolean
}

/** A settled turn only re-renders when one of its own items changes. */
const sameTurn = (a: TurnProps, b: TurnProps) =>
  (Object.keys(a) as (keyof TurnProps)[]).every((k) => k === 'sections' || a[k] === b[k]) &&
  a.sections.length === b.sections.length &&
  a.sections.every((sa, i) => {
    const sb = b.sections[i]
    return (
      sa.id === sb.id &&
      sa.speaker === sb.speaker &&
      sa.blocks.length === sb.blocks.length &&
      sa.blocks.every((x, j) => {
        const y = sb.blocks[j]
        if (x.kind === 'work' || x.kind === 'helpers')
          return (
            y.kind === x.kind &&
            x.items.length === y.items.length &&
            x.items.every((it, k) => it === y.items[k]) &&
            (x.kind !== 'helpers' || (y.kind === 'helpers' && x.back === y.back))
          )
        return x.kind === y.kind && 'item' in y && x.item === y.item
      })
    )
  })

/** Routines a reply only suggested: the step for each, and the names of the ones whose card isn't in it, open or as you left it. */
function suggestionsIn({ blocks }: Section) {
  const steps = new Map<string, Suggesting>()
  for (const b of blocks) if (b.kind === 'work') for (const i of b.items) if (i.kind === 'tool' && i.proposed) steps.set(i.proposed, i)
  const asked = blocks.flatMap((b) => (b.kind === 'approval' ? keptOf(b.item.routine) : [])).map((r) => r.name)
  return { steps: [...steps.values()], past: [...steps.keys()].filter((name) => !asked.includes(name)) }
}

const Turn = memo(function Turn({
  stream = noStream,
  stoppedAfter,
  speakKey,
  sections: written,
  woken,
  live,
  last,
  open,
  agent,
  voice,
  isNew,
  folded,
  cards,
  offers,
  onApprove,
  onStopAsking,
  onAnswer,
  onSecret,
  onRetry,
  onErrorAction,
  onReact,
  onStopHelper,
  onContinue,
}: TurnProps) {
  const words = useSyncExternalStore(stream.subscribe, stream.read, stream.read)
  const said = (item: Of<'assistant'>) => words?.id === item.id ? words.text : item.text
  // Words with nothing in them to read, or nothing yet, leave the reply as it was before them: still at work, say.
  const blank = (b: Block) => b.kind === 'text' && !shows(said(b.item), b.item.streaming)
  const sections = written.some((s) => s.blocks.some(blank))
    ? written.map((s) => ({ ...s, blocks: s.blocks.filter((b) => !blank(b)) })).filter((s) => s.blocks.length)
    : written
  const texts = written
    .flatMap((s) => s.blocks)
    .flatMap((b) => (b.kind === 'text' && b.item.text ? [said(b.item)] : []))
  const text = texts.map((t) => proseOf(t, cards)).filter(Boolean).join('\n\n')
  // Files the reply itself delivers aren't shown twice under the tool that made them.
  const delivered = new Set(texts.flatMap(mediaPathsOf))
  // What its steps found on the Umbrel, each card under the run that last changed it.
  const found = useMemo(() => {
    const runs = sections.flatMap((s) => s.blocks).filter((b): b is Extract<Block, { kind: 'work' }> => b.kind === 'work')
    const placed = placeFinds(runs.map((b) => b.items.flatMap((i) => (i.kind === 'tool' && i.found ? [i.found] : []))))
    return new Map(runs.map((b, i) => [b.id, placed[i]]))
  }, [sections])
  // The machines it drove: each one's screen under the run that last showed it.
  const screens = useMemo(() => {
    const runs = sections.flatMap((s) => s.blocks).filter((b): b is Extract<Block, { kind: 'work' }> => b.kind === 'work')
    const placed = placeScreens(runs.map((b) => b.items.flatMap((i) => (i.kind === 'tool' && i.shot ? [i.shot] : []))))
    return new Map(runs.map((b, i) => [b.id, placed[i]]))
  }, [sections])
  // Each agent's browser, under the run that last used it: live while it works, and it stays after.
  const browsers = useMemo(() => {
    const runs = sections.flatMap((s) =>
      s.blocks.flatMap((b) => (b.kind === 'work' ? [{ id: b.id, items: b.items, who: s.speaker ?? agent }] : [])),
    )
    const placed = placeBrowsers(
      runs.map(({ items, who }) =>
        items.flatMap((i) =>
          who && i.kind === 'tool' && i.name.startsWith('browser_')
            ? [
                {
                  agent: who.id,
                  id: i.id,
                  // (A step that's streaming is named for its call; one read back carries it.)
                  call: i.callId ?? (i.id.startsWith('tool-') ? i.id.slice(5) : undefined),
                  done: i.status !== 'running',
                  site: OPENS_PAGES.has(i.name) ? i.detail : undefined,
                  page: i.page,
                },
              ]
            : [],
        ),
      ),
    )
    return new Map(runs.map((run, i) => [run.id, placed[i]]))
  }, [sections, agent])
  const suggested = useMemo(() => sections.map(suggestionsIn), [sections])
  const foldedKeys = new Set(folded?.split('\n'))
  const tail = sections.at(-1)?.blocks.at(-1)
  // Waiting for you to take over its browser: the card that asks has the page in it.
  const asksForHand = tail?.kind === 'hand' && tail.item.status === 'running'
  // Between steps (or before the first one) there's still something to say.
  const needsLine =
    live &&
    !(tail?.kind === 'work') &&
    !(tail?.kind === 'helpers' && tail.items.some((h) => h.status === 'running')) &&
    !(tail?.kind === 'text' && tail.item.streaming) &&
    !((tail?.kind === 'approval' || tail?.kind === 'clarify' || tail?.kind === 'secret') && tail.item.status === 'pending') &&
    !asksForHand
  const fallback = sections.at(-1)?.speaker ?? agent
  // Where the agent's browser is, as far as this reply says: the last page it opened.
  const site = sections
    .flatMap((s) => s.blocks)
    .flatMap((b) => (b.kind === 'work' ? b.items : []))
    .flatMap((i) => (i.kind === 'tool' && OPENS_PAGES.has(i.name) && i.detail ? [i.detail] : []))
    .at(-1)

  // What a tapback lands on: the reply's last words, once it's finished (and,
  // until Hermes has saved it, only while it's the newest).
  const reply = live
    ? undefined
    : sections.flatMap((s) => s.blocks).findLast((b): b is Extract<Block, { kind: 'text' }> => b.kind === 'text')?.item
  // The agent had nothing to say to you. (Where something else woke it, what did is there to see.)
  const silent = !live && !woken && !reply && texts.some(saysNothing)
  const reactTo = onReact && reply?.text && (reply.rowId != null || last) ? reply : undefined
  const [tapAt, setTapAt] = useState<HTMLElement | null>(null)
  const closeTap = useCallback(() => setTapAt(null), [])
  // Carrying on from here needs the reply to be Hermes's own: saved, with a place in the chat.
  const carryOn = onContinue && reply?.text && reply.rowId != null ? reply : undefined
  const mine = reactTo?.reactions?.find((r) => r.author === 'user')?.emoji
  // When it was said: its last words' time. (What a routine found says when at its top.)
  const blocks = sections.flatMap((s) => s.blocks)
  const saidAt = blocks.some((b) => b.kind === 'finding')
    ? undefined
    : blocks.findLast((b): b is Extract<Block, { kind: 'text' }> => b.kind === 'text')?.item.at

  return (
    <article
      className={cn(
        'group/turn relative',
        // A reply that's only just begun waits a beat behind the message it answers.
        isNew && (sections.length ? 'animate-rise' : 'animate-rise [animation-delay:140ms]'),
      )}
      aria-busy={live || undefined}
      // (What a tap looks for: a reply with actions of its own to show. reply-tap.ts)
      data-reply={!live && text ? '' : undefined}
    >
      {stoppedAfter != null && sections[0]?.blocks[0]?.kind !== 'work' && (
        <Work items={[]} live={false} hue={agent?.hue ?? DEFAULT_HUE} stoppedAfter={stoppedAfter} />
      )}
      {sections.map((section, si) => {
        const lastSection = si === sections.length - 1
        const hue = section.speaker?.hue ?? agent?.hue ?? DEFAULT_HUE
        const seed = section.speaker?.id ?? agent?.id
        const who = section.speaker ?? agent
        return (
          <div
            // (By its place: thoughts that come in late open the reply they're part of, which carries on as it is.)
            key={si}
            className={cn('flex flex-col gap-3', si > 0 && 'mt-6', section.speaker && 'hue-scope')}
            style={section.speaker ? ({ '--hue': section.speaker.hue } as CSSProperties) : undefined}
          >
            {section.speaker && <SpeakerName speaker={section.speaker} />}
            {section.blocks.map((block, bi) => {
              const nth = section.blocks.slice(0, bi).filter((b) => b.kind === 'work').length
              const liveBlock = live && lastSection && bi === section.blocks.length - 1
              switch (block.kind) {
                case 'work': {
                  const steps = words?.kind === 'thinking'
                    ? block.items.map((i) => i.id === words.id ? words : i)
                    : block.items
                  const made = block.items
                    .flatMap((i) => (i.kind === 'tool' && i.media ? i.media : []))
                    .filter((m) => !delivered.has(m))
                  const finds = found.get(block.id) ?? []
                  // Routines it set up, each under the step that did.
                  const routines = block.items.flatMap((i) => (i.kind === 'tool' && i.routineId ? [i.routineId] : []))
                  // Steps that only wrote in a project's notes are said by what they noted.
                  const onlyNoted = !liveBlock && stoppedAfter == null && block.items.every((i) => i.kind === 'tool' && i.noted)
                  return (
                    <Fragment key={`work-${nth}`}>
                      {!onlyNoted && <Work items={steps} live={liveBlock} hue={hue} seed={seed} stoppedAfter={si === 0 && bi === 0 ? stoppedAfter : undefined} />}
                      {who &&
                        browsers.get(block.id)?.map((browsing) => (
                          <BrowserCard
                            key={browsing.agent}
                            browsing={browsing}
                            agent={who}
                            // In a group, an agent's browser is live while it's their turn.
                            live={live && lastSection}
                            folded={foldedKeys.has(browserKey(section.speaker?.id))}
                            asking={asksForHand && lastSection}
                          />
                        ))}
                      {made.length > 0 && <ToolMedia items={made} />}
                      {screens.get(block.id)?.map((screen) => (
                        <MachineScreen key={screen.key} screen={screen} live={live} folded={foldedKeys.has(screen.key)} />
                      ))}
                      {finds.length > 0 && <Finds finds={finds} agent={seed} />}
                      {seed && routines.map((id) => <RoutineCard key={id} agentId={seed} routineId={id} />)}
                      {/* What it wrote in a project's notes. */}
                      {block.items.map((i) => i.kind === 'tool' && i.noted && <NotedLine key={i.id} {...i.noted} />)}
                    </Fragment>
                  )
                }
                case 'text':
                  return (
                    // Its words can be selected (a hold, on touch) and answered part by part, once
                    // they're all there.
                    <div key={block.id} dir="auto" data-message={block.id} data-quotable={block.item.streaming ? undefined : ''}
                      className={stoppedAfter != null ? 'text-ink-3 [&_.md]:text-ink-3!' : undefined}>
                      <RichText text={said(block.item)} streaming={block.item.streaming} cards={cards} />
                    </div>
                  )
                case 'plan':
                  return <Plan key={block.id} item={block.item} live={live} />
                case 'helpers':
                  return block.back ? (
                    <HelpersBack key={block.id} items={block.items} back={block.back} hue={hue} />
                  ) : (
                    <Helpers
                      key={block.id}
                      items={block.items}
                      agent={section.speaker ?? agent}
                      hue={hue}
                      live={live}
                      onStop={onStopHelper}
                    />
                  )
                case 'wake':
                  return <WakeLine key={block.id} item={block.item} hue={hue} seed={seed} />
                case 'finding':
                  return <FindingLine key={block.id} item={block.item} agentId={agent?.id} />
                case 'hand':
                  return who && <HandCard key={block.id} item={block.item} agent={who} site={site} hue={hue} seed={seed} />
                case 'approval':
                  return <ApprovalCard key={block.id} item={block.item} hue={hue} seed={seed} onApprove={onApprove} onStopAsking={onStopAsking} suggested={suggested[si].steps} offers={offers} />
                case 'clarify':
                  return (
                    <ClarifyCard
                      key={block.id}
                      item={block.item}
                      name={(section.speaker ?? agent)?.name}
                      hue={hue}
                      seed={seed}
                      onAnswer={onAnswer}
                    />
                  )
                case 'secret':
                  return (
                    <SecretCard
                      key={block.id}
                      item={block.item}
                      name={(section.speaker ?? agent)?.name}
                      hue={hue}
                      seed={seed}
                      onSecret={onSecret}
                    />
                  )
                case 'error':
                  return (
                    <ErrorNote
                      key={block.id}
                      item={block.item}
                      onRetry={block.item.retryable && last ? onRetry : undefined}
                      onAction={onErrorAction}
                    />
                  )
              }
            })}
            {/* Routines it only suggested, where their card was. (A reply that failed had none, and is asked for again.) */}
            {seed && suggested[si].past.length > 0 && !(live && lastSection) && (
              <SetUp agentId={seed} names={suggested[si].past} steps={suggested[si].steps} open={offers && section.blocks.at(-1)?.kind !== 'error'} />
            )}
          </div>
        )
      })}

      {needsLine && (
        <div className={cn(sections.length > 0 && 'mt-3')}>
          <Work items={[]} live hue={fallback?.hue ?? DEFAULT_HUE} seed={fallback?.id} />
        </div>
      )}

      {/* (As far from what's above it as any line between messages.) */}
      {silent && (
        <div className={cn(sections.length ? 'mt-6' : 'pt-2', isNew && 'animate-fade')}>
          <QuietLine>{NOTHING_TO_ADD}</QuietLine>
        </div>
      )}

      {reply?.reactions && (
        <div className="mt-2">
          <ReactionPills reactions={reply.reactions} onToggle={reactTo && ((emoji) => onReact?.(reactTo.id, emoji))} />
        </div>
      )}
      {reactTo && (
        <Tapback anchor={tapAt} current={mine} onPick={(emoji) => onReact?.(reactTo.id, emoji)} onClose={closeTap} />
      )}

      {!live && text && (
        <MessageActions
          text={text}
          at={saidAt}
          onRetry={onRetry}
          onReact={reactTo ? setTapAt : undefined}
          onContinue={carryOn && (() => onContinue?.(carryOn.id))}
          speak={{ key: speakKey, profile: sections.at(-1)?.speaker?.id ?? voice }}
          quiet={!last && !open}
          // Touch: under the reply, in room that's always kept for them, so nothing moves when they
          // come and go. Pointer: they appear on hover in the space below it, so they never push the
          // conversation apart.
          className="mt-1 -mb-3 -ml-2 pointer-coarse:-ml-[14px] [@media(hover:hover)]:absolute [@media(hover:hover)]:top-full [@media(hover:hover)]:left-0 [@media(hover:hover)]:mb-0"
        />
      )}
    </article>
  )
}, sameTurn)

function SpeakerName({ speaker }: { speaker: Speaker }) {
  return (
    <div className="-mb-1 flex items-center gap-2">
      <Buddy hue={speaker.hue} size={24} seed={speaker.id} />
      <span className="text-subhead font-semibold tracking-[-0.01em] text-accent">{speaker.name}</span>
    </div>
  )
}

export function ErrorNote({
  item,
  onRetry,
  onAction,
}: {
  item: Of<'error'>
  onRetry?: () => void
  onAction?: (action: ErrorAction) => void
}) {
  const action = onAction ? errorActionOf(item.message) : undefined
  if (item.restingUntil) return <RestingNote until={item.restingUntil} onRetry={onRetry} onAction={onAction} />
  return (
    <div role="alert" className="rounded-lg bg-danger/8 px-4 py-3">
      <div className="flex items-start gap-3">
        <CircleAlert size={18} strokeWidth={2} aria-hidden className="mt-[3px] flex-none text-danger" />
        <p className="min-w-0 flex-1 pt-px text-subhead leading-6 text-pretty text-ink">{item.message}</p>
        {onRetry && !action && (
          <Button size="sm" variant="secondary" onClick={onRetry} className="-my-0.5 -mr-1.5 flex-none">
            Try again
          </Button>
        )}
      </div>
      {/* Something to do about it: that first, then trying again once it's done. */}
      {action && (
        <div className="mt-2.5 flex flex-wrap gap-2 pl-[30px]">
          <Button size="sm" variant="primary" onClick={() => onAction?.(action)}>
            {ERROR_ACTION_LABEL[action]}
          </Button>
          {onRetry && (
            <Button size="sm" variant="secondary" onClick={onRetry}>
              Try again
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

/** False until `at` (ms) has passed: checked then, each minute while it's close, and whenever the page comes back in front. */
function usePassed(at: number) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const left = at - Date.now()
    if (left <= 0) return
    const tick = () => setNow(Date.now())
    // Inside the hour the note counts down in minutes; a long timer can't be trusted across sleep anyway.
    const timer = setTimeout(tick, Math.min(left, 60_000) + 50)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [at, now])
  return { passed: now >= at, now }
}

/**
 * Asking again when the model is back, for the chat on screen: whether Murmur
 * is keeping its last question, and how to ask it to or not to. Without one
 * (a group, the playground) the resting note doesn't offer it.
 */
export type AskAgain = { held: boolean; onHold: (at: number) => void; onLetGo: () => void }
export const AskAgainContext = createContext<AskAgain | undefined>(undefined)

/**
 * A reply that stopped at a limit. Nothing's broken, so it isn't an alert: the
 * model is resting (the moon the model lists use), and the note says when it's
 * back, on this device's clock. Murmur can keep the question and ask it again
 * then, by itself. Once that time comes the note says so, and trying again is
 * the thing to do.
 */
function RestingNote({
  until,
  onRetry,
  onAction,
}: {
  until: number
  onRetry?: () => void
  onAction?: (action: ErrorAction) => void
}) {
  const { passed, now } = usePassed(until)
  // (Only the newest note can be tried again, so only it can be kept.)
  const ask = useContext(AskAgainContext)
  const offer = onRetry ? ask : undefined
  const held = !!offer?.held
  const back = (
    <span className="font-medium whitespace-nowrap tabular-nums">{backText(new Date(until), new Date(now))}</span>
  )
  return (
    <div role="status" className="rounded-lg bg-fill-2 px-4 py-3">
      <div className="flex items-start gap-3">
        {passed ? (
          <Check size={18} strokeWidth={2.25} aria-hidden className="mt-[3px] flex-none animate-fade text-ink-2" />
        ) : held ? (
          <Clock3
            key="held"
            size={18}
            strokeWidth={2}
            aria-hidden
            className="mt-[3px] flex-none animate-fade text-ink-2"
          />
        ) : (
          <Moon size={18} strokeWidth={2} aria-hidden className="mt-[3px] flex-none text-ink-3" />
        )}
        <p className="min-w-0 flex-1 pt-px text-subhead leading-6 text-pretty text-ink">
          {passed ? (
            held ? (
              'This model’s limit has lifted. Murmur is asking again.'
            ) : (
              'This model’s limit has lifted.'
            )
          ) : held ? (
            <>This model has reached its limit for now. Murmur will ask again {back}, when it’s back.</>
          ) : (
            <>This model has reached its limit for now. It’s back {back}.</>
          )}
        </p>
        {passed && onRetry && !held && (
          <Button size="sm" variant="primary" onClick={onRetry} className="-my-0.5 -mr-1.5 flex-none">
            Try again
          </Button>
        )}
      </div>
      {!passed && (onRetry || onAction) && (
        <div className="mt-2.5 flex flex-wrap gap-2 pl-[30px]">
          {held ? (
            <Button size="sm" variant="secondary" onClick={offer!.onLetGo}>
              Cancel
            </Button>
          ) : (
            offer && (
              <Button size="sm" variant="primary" onClick={() => offer.onHold(until)}>
                Ask again then
              </Button>
            )
          )}
          {onAction && !held && (
            <Button size="sm" variant="secondary" onClick={() => onAction('models')}>
              Use another model
            </Button>
          )}
          {onRetry && (
            <Button size="sm" variant="secondary" onClick={onRetry}>
              {offer ? 'Try now' : 'Try again'}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
