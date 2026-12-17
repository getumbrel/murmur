import {
  startTransition,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react'
import { AnimatePresence, MotionConfig, motion } from 'motion/react'
import { ArrowUp, PencilLine, Plus, Square, X } from 'lucide-react'
import { useMedia } from '@/lib/use-media'
import { haptic } from '@/lib/haptics'
import { cn } from '@/lib/cn'
import { formatSize } from '@/features/media/files'
import { MAX_UPLOAD } from '@/features/media/upload'
import { CommandPalette, useCommandPalette } from '@/features/commands/command-palette'
import { parseCommand, type Command } from '@/features/commands/commands'
import { useAutoGrow, useDraft, useDraftQuotes, type DraftKey } from './use-draft'
import { ComposerQuotes, addQuote } from './quote'
import { splitQuotes, withQuotes } from '@/features/media/parse'
import { useKeyboardInset } from './use-keyboard-inset'
import { DictationNote, DictationPanel, MicButton, canDictate, useDictation } from '@/features/voice/dictation'
import { IconChip, PicturesIcon } from '@/ui/icons'
import { PlusMenu, usePlusMenu, type PlusItem } from './plus-menu'
import { ReplyMenu, sendChoices, useSendMenu } from './reply-menu'
import { ComposerFiles, usePicked, type FileLimits } from './composer-files'
import './composer.css'

export { useKeyboardInset } from './use-keyboard-inset'
export type { PlusItem } from './plus-menu'

/** Lets the screen hand files to the composer (e.g. dropped anywhere on the chat) or fill it in. */
export type ComposerHandle = {
  addFiles: (files: File[]) => void
  setText: (text: string) => void
  /** Put a waiting message back without losing anything already being written. */
  editWaiting: (message: string) => void
  /** One more passage for the next message to answer, under those already above what's typed. */
  addQuote: (passage: string) => void
  /** The passages the next message answers, in order (none drops them). */
  setQuotes: (quotes: string[]) => void
  /** What's in the box now. */
  text: () => string
  focus: () => void
}

type Props = {
  reply?: { name: string; ask: (text: string) => void; change?: (text: string) => boolean }
  /** `files` are everything attached: images and any other file. */
  onSend: (text: string, files: File[]) => void
  onStop?: () => void
  busy?: boolean
  disabled?: boolean
  placeholder?: string
  /** Sits in the row just before the mic, e.g. the model. */
  accessory?: ReactNode
  /** Unsent text is kept per key (usually the chat id) across reloads. */
  draftKey?: DraftKey
  className?: string
  /** Accept any file, not just images. */
  files?: boolean
  handle?: Ref<ComposerHandle>
  /** Typing "/" offers these; sending "/name arg" calls `onCommand` instead of `onSend`. */
  commands?: Command[]
  /** More commands, offered once a name is being typed. */
  extraCommands?: Command[]
  /** Return false to keep the text (e.g. it wasn't a command after all). */
  onCommand?: (name: string, arg: string) => boolean | void
  /** Current choices for commands with options, e.g. { think: 'deep' }. */
  commandCurrent?: Record<string, string | undefined>
  /** Rewriting an earlier message: shows a pill to back out. */
  editing?: boolean
  onCancelEdit?: () => void
  /** Whether anything is typed, e.g. so the agent can look like it's listening. */
  onTypingChange?: (typing: boolean) => void
  /** Offers dictation (on secure pages), transcribed with this agent's speech settings. */
  voice?: string
  /** Shown above the field, from what's typed (e.g. an offer to handle a pasted key safely). */
  above?: (text: string) => ReactNode
  /** Sees the text before it's sent; return true when it handled it, and nothing is sent. */
  onBeforeSend?: (text: string) => boolean
  /** More that + offers after photos and files. Without any, + is the file picker. */
  more?: PlusItem[]
}

// Photos of any size go: one too big for Hermes is made smaller on the way.
// Other files can be as big as Hermes takes.
const LIMITS: FileLimits = { count: 10, each: MAX_UPLOAD, eachLabel: formatSize(MAX_UPLOAD) }

const NO_COMMANDS: Command[] = []

export function Composer({
  reply,
  onSend,
  onStop,
  busy = false,
  disabled = false,
  placeholder = 'Message',
  accessory,
  draftKey,
  className,
  files: anyFile = false,
  handle,
  commands,
  extraCommands,
  onCommand,
  commandCurrent,
  editing = false,
  onCancelEdit,
  onTypingChange,
  voice,
  above,
  onBeforeSend,
  more,
}: Props) {
  const [text, setText, clearDraft] = useDraft(draftKey)
  // The parts of a reply this message answers: they go above your words, as quotes.
  const [quotes, setQuotes] = useDraftQuotes(draftKey)
  // One picked a second time: its card lights instead.
  const [again, setAgain] = useState<{ quote: string; at: number }>()

  const { picked: images, add, remove: removeImage, clear: clearImages } = usePicked(LIMITS, anyFile)
  const [dragging, setDragging] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const touch = useMedia('(pointer: coarse)')
  // With the keyboard up, the home indicator is under it: no room to keep for it.
  const keyboard = useKeyboardInset() > 0

  useAutoGrow(area, text)

  const addImages = (incoming: File[]) => {
    if (add(incoming)) area.current?.focus({ preventScroll: true })
  }
  const focus = () => {
    const el = area.current
    if (!el) return
    el.focus({ preventScroll: true })
    // Caret at the end, after whatever was just put there.
    requestAnimationFrame(() => el.setSelectionRange(el.value.length, el.value.length))
  }
  useImperativeHandle(handle, () => ({
    addFiles: (files) => addImages(files),
    setText: (next) => setText(next),
    editWaiting: (message) => {
      const back = splitQuotes(message)
      setQuotes(quotes.reduce<string[]>(addQuote, back.quotes))
      setText([back.text, text].filter(Boolean).join('\n\n'))
      focus()
    },
    addQuote: (passage) => {
      const next = addQuote(quotes, passage)
      if (next === quotes) setAgain({ quote: passage, at: Date.now() })
      else (setAgain(undefined), setQuotes(next))
    },
    setQuotes: (next) => setQuotes(next),
    text: () => text,
    focus,
  }))

  const typing = text.trim().length > 0
  const reportTyping = useRef(onTypingChange)
  reportTyping.current = onTypingChange
  // (Once the key that started it is on screen: the whole chat answers, and that can wait a frame.)
  useEffect(() => startTransition(() => reportTyping.current?.(typing)), [typing])
  useEffect(() => () => reportTyping.current?.(false), [])

  const palette = useCommandPalette({
    text,
    setText: (next) => {
      setText(next)
      focus()
    },
    commands: commands ?? NO_COMMANDS,
    extra: extraCommands,
    onRun: (name, arg) => onCommand?.(name, arg),
    current: commandCurrent,
  })
  const paletteId = useId()

  // + offers photos and files, then whatever the screen adds (an agent's apps). Alone, it's the file picker.
  const plus = usePlusMenu()
  const plusId = useId()
  const capsule = useRef<HTMLDivElement>(null)
  const plusButton = useRef<HTMLButtonElement>(null)
  const pick = () => picker.current?.click()
  const options = busy && reply && !editing && !disabled && !images.length && (typing || quotes.length) ? reply : undefined
  const menu = !!more?.length || !!options
  const plusItems: PlusItem[] = [
    {
      key: 'files',
      label: anyFile ? 'Photos & files' : 'Photos',
      icon: <IconChip icon={PicturesIcon} size={32} radius={10} />,
      onSelect: pick,
    },
    ...(more ?? []),
  ]
  const plusLabel = menu ? 'Add photos, files and more' : anyFile ? 'Add photos or files' : 'Add images'

  // Talk instead of type: the words land here to look over, never sent by themselves.
  const [micOk] = useState(canDictate)
  const dictation = useDictation({
    profile: voice,
    onText: (words) => {
      setText(words)
      focus()
    },
  })
  // The menu steps aside for the mic, and for a composer that's switched off.
  const { close: closePlus } = plus
  useEffect(() => {
    if (disabled || dictation.active) closePlus()
  }, [disabled, dictation.active, closePlus])

  // (A passage can go by itself: "this", with nothing to add.)
  const hasContent = text.trim().length > 0 || images.length > 0 || quotes.length > 0
  const mode: 'send' | 'stop' | 'mic' =
    busy && !hasContent ? 'stop' : !hasContent && voice !== undefined && micOk && !editing ? 'mic' : 'send'

  const sending = useSendMenu(!!options && !dictation.active)
  const choose = (action: (message: string) => void | boolean) => {
    if (onBeforeSend?.(text)) return
    if (action(withQuotes(quotes, text.trim())) === false) return
    setQuotes([])
    clearDraft()
    if (!touch) focus()
  }
  const change = options?.change
  const choices = options && sendChoices(options.name, () => choose(options.ask), change && (() => choose(change)))

  // Stop takes hold under your finger, as Send does.
  const stopNow = () => {
    haptic()
    onStop?.()
  }

  const send = () => {
    if (disabled || !hasContent) return
    if (onBeforeSend?.(text)) return
    const command = onCommand && !images.length ? parseCommand(text) : null
    if (command) {
      if (onCommand?.(command.name, command.arg) === false) return
      clearDraft()
      return
    }
    haptic()
    onSend(
      withQuotes(quotes, text.trim()),
      images.map((a) => a.file),
    )
    setQuotes([])
    clearImages()
    clearDraft()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // With the + menu open, the arrows go into it; typing carries on, and closes it (as Esc did).
    if (plus.open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      const items = document.getElementById(plusId)?.querySelectorAll<HTMLElement>('[role=menuitem]')
      return items?.[e.key === 'ArrowDown' ? 0 : items.length - 1]?.focus()
    }
    if (plus.open) plus.close()
    if (e.defaultPrevented) return
    if (palette.onKeyDown(e)) return
    if (e.key === 'Escape' && editing && onCancelEdit) {
      e.preventDefault()
      return onCancelEdit()
    }
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
    if (touch && !(e.metaKey || e.ctrlKey)) return
    e.preventDefault()
    send()
  }

  const onPaste = (e: ClipboardEvent) => {
    const files = [...e.clipboardData.files]
    if (!files.length) return
    e.preventDefault()
    addImages(files)
  }

  const onDrop = (e: DragEvent) => {
    // (The chat's drop zone sees this was handled and stands down.)
    e.preventDefault()
    setDragging(false)
    addImages([...e.dataTransfer.files])
  }

  const field = (
    <textarea
      ref={area}
      rows={1}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
      placeholder={placeholder}
      disabled={disabled}
      // Where typing with nothing focused goes, and New chat's ⌘⇧O (src/features/commands/shortcuts.tsx).
      data-composer=""
      aria-label={editing ? 'Edit your message' : 'Message'}
      enterKeyHint={touch ? 'enter' : 'send'}
      aria-controls={commands && !plus.open && palette.open ? paletteId : undefined}
      aria-activedescendant={commands && !plus.open && palette.open ? `${paletteId}-${palette.index}` : undefined}
      aria-autocomplete={commands ? 'list' : undefined}
      className={cn(
        // A long agent name stays on one line rather than growing the field, and dissolves at the field's
        // edge where it doesn't fit (while there's nothing typed: the fade is the empty field's alone).
        // Not an ellipsis: browsers disagree about drawing one in a message box, most of all a focused one.
        'block min-w-0 flex-1 resize-none bg-transparent px-1 py-1.5 text-body text-ink outline-none placeholder:overflow-hidden placeholder:whitespace-nowrap placeholder:text-ink-3 disabled:opacity-50',
        'placeholder-shown:[-webkit-mask-image:linear-gradient(to_right,#000_calc(100%-2rem),transparent)] placeholder-shown:[mask-image:linear-gradient(to_right,#000_calc(100%-2rem),transparent)]',
      )}
    />
  )

  const attach = (
    <button
      ref={plusButton}
      type="button"
      // A tap leaves focus, and the keyboard, where they were.
      onPointerDown={(e) => menu && e.preventDefault()}
      onClick={(e) => {
        if (!menu) return pick()
        if (plus.open) return plus.close()
        // (A click with no pointer behind it came from the keyboard.)
        plus.show(e.detail === 0)
      }}
      onKeyDown={(e) => {
        if (!menu || plus.open || e.key !== 'ArrowUp') return
        e.preventDefault()
        plus.show(true)
      }}
      disabled={disabled}
      aria-label={plusLabel}
      title={plusLabel}
      aria-haspopup={menu ? 'menu' : undefined}
      aria-expanded={menu ? plus.open : undefined}
      aria-controls={menu && plus.open ? plusId : undefined}
      className={cn(
        'pressable relative flex size-9 flex-none items-center justify-center rounded-full disabled:opacity-40 after:absolute after:-inset-1',
        plus.open ? 'bg-fill-2 text-ink' : 'text-ink-2 hover:bg-fill-2 hover:text-ink',
      )}
    >
      {/* Open, the + turns into the × that closes it. */}
      <motion.span
        initial={false}
        animate={{ rotate: plus.open ? 45 : 0 }}
        transition={{ type: 'spring', stiffness: 520, damping: 32 }}
        className="flex"
      >
        <Plus size={20} strokeWidth={1.75} />
      </motion.span>
    </button>
  )

  const submit =
    mode === 'mic' ? (
      <MicButton dictation={dictation} disabled={disabled} />
    ) : (
      <button
        type="button"
        ref={sending.trigger}
        {...sending.props}
        onClick={(e) => {
          if (sending.open || (e.detail && sending.pressed())) return
          if (mode === 'stop') stopNow()
          else send()
        }}
        disabled={disabled || (mode === 'send' && !hasContent) || (mode === 'stop' && !onStop)}
        aria-label={mode === 'stop' ? 'Stop' : 'Send'}
        title={mode === 'stop' ? 'Stop' : 'Send'}
        className={cn(
          'pressable relative flex size-9 flex-none items-center justify-center rounded-full transition-colors duration-200 after:absolute after:-inset-1',
          'disabled:bg-fill-3 disabled:text-ink-3',
          mode === 'stop' ? 'bg-ink text-bg' : 'bg-accent text-accent-ink',
          choices && '[-webkit-touch-callout:none] select-none',
          sending.open && 'ring-4 ring-accent-soft',
        )}
      >
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={mode}
            initial={{ scale: 0.4, opacity: 0, rotate: mode === 'stop' ? -90 : 0 }}
            animate={{ scale: 1, opacity: 1, rotate: 0 }}
            exit={{ scale: 0.4, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 520, damping: 30 }}
            className="flex"
          >
            {mode === 'stop' ? (
              <Square size={12} fill="currentColor" strokeWidth={0} />
            ) : (
              <ArrowUp size={19} strokeWidth={2.25} />
            )}
          </motion.span>
        </AnimatePresence>
      </button>
    )

  return (
    <MotionConfig reducedMotion="user">
      <div className={cn('px-3 sm:px-6 sm:pb-6', keyboard ? 'pb-3' : 'pb-[max(env(safe-area-inset-bottom),12px)]', className)}>
        <div className="relative">
          {commands && <span role="status" className="sr-only">{!plus.open && palette.open ? 'Commands available' : ''}</span>}
          {commands && !plus.open && <CommandPalette state={palette} id={paletteId} />}
          {above?.(text)}
          {menu && <PlusMenu state={plus} id={plusId} items={plusItems} choices={choices} capsule={capsule} trigger={plusButton} />}
          {choices && <ReplyMenu {...sending} anchor={capsule} choices={choices} />}
          <div
            ref={capsule}
            // One row at rest, a full round; it grows with what's typed and keeps the corner.
            className="composer glass relative rounded-[1.625rem] shadow-float"
            data-busy={busy || undefined}
            data-dragging={dragging || undefined}
            data-dictating={dictation.active || undefined}
            onDragOver={(e) => {
              if (![...e.dataTransfer.items].some((i) => i.kind === 'file')) return
              e.preventDefault()
              setDragging(true)
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false)
            }}
            onDrop={onDrop}
          >
            <span aria-hidden className="composer-rim" />

            <AnimatePresence initial={false}>
              {editing && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ type: 'spring', duration: 0.32, bounce: 0 }}
                  className="overflow-hidden"
                >
                  {/* The pill lines up with the + below it. */}
                  <button
                    type="button"
                    onClick={onCancelEdit}
                    aria-label="Stop editing"
                    title="Stop editing"
                    className="pressable flex items-center rounded-full px-2 pt-2 pointer-coarse:min-h-[44px] pointer-coarse:pt-0"
                  >
                    <span className="inline-flex h-7 items-center gap-1.5 rounded-full bg-accent-soft pr-2 pl-2.5 text-footnote font-medium text-accent-text select-none hover:bg-accent/15">
                      <PencilLine size={13} strokeWidth={2.25} aria-hidden />
                      Editing message
                      <X size={13} strokeWidth={2.5} aria-hidden />
                    </span>
                  </button>
                </motion.div>
              )}
            </AnimatePresence>

            <ComposerQuotes quotes={quotes} again={again} onRemove={(index) => (setQuotes(quotes.filter((_, n) => n !== index)), focus())} />

            <DictationNote dictation={dictation} />

            <ComposerFiles picked={images} onRemove={removeImage} />

            {/* One row everywhere: +, the words, the model, then the mic (or Send, or Stop). As the words wrap, the
                buttons stay on the bottom line. */}
            <div className="@container flex items-end gap-1 p-2">
              {attach}
              {field}
              {/* (How much of the row it may take, said so what's in it can end on a whole word: features/model/model-chip.tsx.) */}
              {accessory && <div className="flex max-w-(--chip-room) min-w-0 flex-none [--chip-room:min(45cqw,max(4rem,100cqw-12rem))]">{accessory}</div>}
              {submit}
            </div>

            <DictationPanel dictation={dictation} />

            <input
              ref={picker}
              type="file"
              accept={anyFile ? undefined : 'image/*'}
              multiple
              hidden
              onChange={(e) => {
                addImages([...(e.target.files ?? [])])
                e.target.value = ''
              }}
            />
          </div>
        </div>
      </div>
    </MotionConfig>
  )
}
