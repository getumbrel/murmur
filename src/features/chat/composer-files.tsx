import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { X } from 'lucide-react'
import { toast } from 'sonner'
import { TypeIcon } from '@/features/media/blocks'
import { formatSize } from '@/features/media/files'
import { isPhoto } from '@/features/media/upload'
import { carries } from '@/state/carry'
import type { DraftKey } from './use-draft'

// What's waiting to go with the next message: picked, pasted or dropped, shown
// above the field as thumbnails and file cards, each with its ×. A chat and a
// group share it; only how much each can carry differs.

/** How much one message can carry. Photos are made smaller on the way, so only other files are held to a size. */
export type FileLimits = {
  /** Files in one message. */
  count: number
  /** The largest file. */
  each: number
  /** How the largest file reads ("100 MB"). */
  eachLabel: string
  /** Files and photos together, with every photo counted as `photo`, the least it can be made. */
  total?: { bytes: number; label: string; photo: number }
  /** Whose limit it is, when it isn't the chat's ("in a group"). */
  where?: string
}

export type Picked = { id: string; file: File; url?: string }

/** What can be shown as a thumbnail. Anything else is a card. */
const previewable = (f: File) => /^image\/(png|jpe?g|gif|webp|bmp|avif|svg\+xml)$/i.test(f.type)

// (Not crypto.randomUUID: it only exists in secure contexts, and Murmur is
// often opened over plain http, e.g. http://umbrel.local.)
let made = 0
const localId = () => `a${(made++).toString(36)}-${Math.random().toString(36).slice(2, 10)}`

/**
 * Which of `incoming` can join `have`, in order, and a word for each one that
 * can't. Photos of any size go, since they're made smaller on the way.
 */
export function admit(have: File[], incoming: File[], limits: FileLimits) {
  const notes: string[] = []
  const weight = (f: File) => (isPhoto(f) ? (limits.total?.photo ?? 0) : f.size)
  let carried = have.reduce((sum, f) => sum + weight(f), 0)
  let room = limits.count - have.length
  let full = false
  const take: File[] = []
  for (const f of incoming) {
    const where = limits.where ? ` ${limits.where}` : ''
    if (f.size > limits.each && !isPhoto(f))
      notes.push(`“${f.name}” is too large. Files${where} can be up to ${limits.eachLabel}.`)
    else if (f.size === 0) notes.push(`“${f.name}” is empty.`)
    else if (room <= 0) full = true
    else if (limits.total && carried + weight(f) > limits.total.bytes)
      notes.push(`“${f.name}” doesn’t fit. Files sent together${where} can be up to ${limits.total.label}.`)
    else {
      take.push(f)
      carried += weight(f)
      room--
    }
  }
  if (full) notes.push(`You can attach up to ${limits.count} files at a time.`)
  return { take, notes }
}

// Signing in again takes the page away (state/carry.ts): what was picked is there again once it's back.
type Tray = { box: string; files: File[] }
const nameOf = (draft: DraftKey) => (typeof draft === 'string' ? draft : `${draft.profile}/${draft.id}`)
const boxes = new Set<{ box: string; files: () => File[]; add: (files: File[]) => void }>()
let back: Tray[] = []
carries<Tray>('files', {
  take: () => [...boxes].map(({ box, files }) => ({ box, files: files() })).filter((tray) => tray.files.length),
  bring: (trays) => {
    back = trays
    for (const { box, add } of boxes) putBack(box, add)
  },
})
function putBack(box: string, add: (files: File[]) => void) {
  const mine = back.find((tray) => tray.box === box)
  back = back.filter((tray) => tray !== mine)
  if (mine) add(mine.files)
}

/** The files waiting in a message box (the one with this `draft`), with their previews' lifetimes looked after. */
export function usePicked(limits: FileLimits, draft?: DraftKey) {
  const [picked, setPicked] = useState<Picked[]>([])
  const latest = useRef(picked)
  latest.current = picked
  useEffect(() => () => latest.current.forEach((a) => a.url && URL.revokeObjectURL(a.url)), [])

  /** Adds what fits and says why the rest doesn't. True when anything was added. */
  const add = (incoming: File[]) => {
    const { take, notes } = admit(
      latest.current.map((a) => a.file),
      incoming,
      limits,
    )
    notes.forEach((note) => toast(note))
    if (!take.length) return false
    const next = [
      ...latest.current,
      ...take.map((file) => ({ id: localId(), file, url: previewable(file) ? URL.createObjectURL(file) : undefined })),
    ]
    latest.current = next
    setPicked(next)
    return true
  }
  const box = draft && nameOf(draft)
  const adding = useRef(add)
  adding.current = add
  useEffect(() => {
    if (!box) return
    const mine = { box, files: () => latest.current.map((a) => a.file), add: (files: File[]) => void adding.current(files) }
    boxes.add(mine)
    putBack(box, mine.add)
    return () => void boxes.delete(mine)
  }, [box])
  const remove = (id: string) => {
    const gone = latest.current.find((a) => a.id === id)
    if (gone?.url) URL.revokeObjectURL(gone.url)
    const next = latest.current.filter((a) => a.id !== id)
    latest.current = next
    setPicked(next)
  }
  /** Lets them go with the message: the thread keeps its own previews, so ours can go. */
  const clear = () => {
    latest.current.forEach((a) => a.url && URL.revokeObjectURL(a.url))
    latest.current = []
    setPicked([])
  }
  return { picked, add, remove, clear }
}

/** How far the tray's ends fade where more of it is scrolled out of sight. */
const FADE = 20

/** The tray above the field: photos as thumbnails, other files as cards, each with an ×. */
export function ComposerFiles({ picked, onRemove }: { picked: Picked[]; onRemove: (id: string) => void }) {
  // More than fits scrolls sideways; an end with more past it fades out instead
  // of being cut off by the box's edge.
  const strip = useRef<HTMLUListElement>(null)
  const [past, setPast] = useState({ start: false, end: false })
  const measure = useCallback(() => {
    const el = strip.current
    if (!el) return
    const start = el.scrollLeft > 1
    const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
    setPast((was) => (was.start === start && was.end === end ? was : { start, end }))
  }, [])
  useEffect(() => {
    measure()
    const el = strip.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const resized = new ResizeObserver(measure)
    resized.observe(el)
    return () => resized.disconnect()
  }, [measure, picked.length])
  const edge = (more: boolean) => (more ? 'transparent' : '#000')
  const mask = `linear-gradient(to right, ${edge(past.start)}, #000 ${FADE}px, #000 calc(100% - ${FADE}px), ${edge(past.end)})`
  const fade: CSSProperties | undefined =
    past.start || past.end ? { maskImage: mask, WebkitMaskImage: mask } : undefined

  return (
    <AnimatePresence initial={false}>
      {picked.length > 0 && (
        <motion.div
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ type: 'spring', stiffness: 420, damping: 40 }}
          className="overflow-hidden"
        >
          <ul
            ref={strip}
            onScroll={measure}
            style={fade}
            className="no-scrollbar flex gap-2 overflow-x-auto px-3 pt-3 pointer-coarse:pr-[18px] pointer-coarse:pt-[18px]"
            aria-label="Attachments"
          >
            <AnimatePresence initial={false}>
              {picked.map((a) => (
                <motion.li
                  key={a.id}
                  layout
                  initial={{ opacity: 0, scale: 0.8 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.8 }}
                  transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                  className="relative flex-none"
                >
                  {a.url ? (
                    <img
                      src={a.url}
                      alt={a.file.name}
                      className="size-16 rounded-md object-cover ring-[0.5px] ring-line-strong"
                    />
                  ) : (
                    <div className="flex h-16 max-w-52 items-center gap-2.5 rounded-md bg-fill-1 pr-3.5 pl-2.5 ring-[0.5px] ring-line-strong">
                      <TypeIcon path={a.file.name} className="size-10" />
                      <div className="min-w-0">
                        <p className="truncate text-footnote font-medium text-ink">{a.file.name}</p>
                        <p className="truncate text-caption text-ink-3">{formatSize(a.file.size)}</p>
                      </div>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => onRemove(a.id)}
                    aria-label={`Remove ${a.file.name}`}
                    className="pressable absolute -top-[17px] -right-[17px] grid size-[44px] place-items-center rounded-full"
                  >
                    <span className="grid size-[22px] place-items-center rounded-full bg-ink text-bg ring-2 ring-elevated">
                      <X size={12} strokeWidth={2.5} />
                    </span>
                  </button>
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
