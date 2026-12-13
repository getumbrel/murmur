import { Check, Copy, RotateCcw, SmilePlus, Square, Volume2 } from 'lucide-react'
import { ContinueIcon } from './continue-icon'
import { AnimatePresence, motion } from 'motion/react'
import { cn } from '@/lib/cn'
import { Spinner } from '@/ui/spinner'
import { toggleSpeaking, useSpeech } from '@/features/voice/speech'
import { useCopy } from './use-copy'
import { clock } from './times'

// Separate 44px slots under a finger, compact under a pointer.
const base =
  'pressable relative inline-flex size-8 items-center justify-center rounded-full transition-colors duration-200 pointer-coarse:size-[44px] pointer-coarse:flex-none'
const action = `${base} text-ink-3 hover:bg-fill-1 hover:text-ink-2`
/** While it reads aloud, the button glows in the agent's colour. */
const active = `${base} bg-accent-soft text-accent`

const swap = {
  initial: { opacity: 0, scale: 0.6 },
  animate: { opacity: 1, scale: 1 },
  exit: { opacity: 0, scale: 0.6 },
  transition: { type: 'spring', duration: 0.25, bounce: 0 },
} as const

/**
 * Quiet actions under a finished reply. On hover-capable screens they appear with the pointer or
 * keyboard focus. On touch screens the newest reply's are always there, and an older reply's (`quiet`)
 * come when it's tapped: until then they're clear and let touches through, but they keep their room,
 * stay where a screen reader finds them, and show for keyboard focus. Either way they stay while the
 * reply is being read aloud.
 */
export function MessageActions({
  text,
  at,
  onRetry,
  onReact,
  onContinue,
  speak,
  quiet,
  className,
}: {
  text: string
  /** When it was said: its time comes with the actions under a pointer. (Touch reads the thread's own times.) */
  at?: number
  onRetry?: () => void
  /** Opens the tapbacks, springing out of this button. */
  onReact?: (anchor: HTMLElement) => void
  /** Carries the chat on from this reply in a new chat of its own; the one it's in stays as it is. */
  onContinue?: () => void
  /** Read aloud in this agent's voice; `key` tells this reply apart. */
  speak?: { key: string; profile?: string }
  /** On touch: out of sight until its reply is tapped. */
  quiet?: boolean
  className?: string
}) {
  const { copied, copy } = useCopy()
  const phase = useSpeech((s) => (speak && s.key === speak.key ? s.phase : undefined))
  const profile = speak?.profile
  return (
    <div
      className={cn(
        // (Never part of what's selected: a selection ends with the reply's words.)
        'flex items-center gap-0.5 pointer-coarse:gap-0 transition-opacity duration-200 select-none [@media(hover:none)]:duration-[160ms]',
        !phase &&
          '[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/turn:opacity-100 [@media(hover:hover)]:focus-within:opacity-100',
        !phase &&
          quiet &&
          '[@media(hover:none)]:pointer-events-none [@media(hover:none)]:opacity-0 [@media(hover:none)]:has-focus-visible:pointer-events-auto [@media(hover:none)]:has-focus-visible:opacity-100',
        className,
      )}
    >
      <button
        type="button"
        className={action}
        onClick={() => copy(text)}
        aria-label={copied ? 'Copied' : 'Copy'}
        title="Copy"
      >
        {copied ? (
          <Check size={16} strokeWidth={2} className="animate-fade text-ink-2" />
        ) : (
          <Copy size={16} strokeWidth={1.75} />
        )}
      </button>
      {onReact && (
        <button
          type="button"
          className={action}
          onClick={(e) => onReact(e.currentTarget)}
          aria-label="React"
          title="React"
          aria-haspopup="menu"
        >
          <SmilePlus size={17} strokeWidth={1.75} />
        </button>
      )}
      {speak && profile && (
        <button
          type="button"
          className={phase ? active : action}
          onClick={() => toggleSpeaking(speak.key, text, profile)}
          aria-label={phase ? 'Stop reading' : 'Read aloud'}
          title={phase ? 'Stop' : 'Read aloud'}
          aria-pressed={!!phase}
        >
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span key={phase ?? 'idle'} className="flex" {...swap}>
              {phase === 'loading' ? (
                <Spinner size={15} />
              ) : phase === 'playing' ? (
                <Square size={12} fill="currentColor" strokeWidth={0} />
              ) : (
                <Volume2 size={17} strokeWidth={1.75} />
              )}
            </motion.span>
          </AnimatePresence>
        </button>
      )}
      {onRetry && (
        <button type="button" className={action} onClick={onRetry} aria-label="Try again" title="Try again">
          <RotateCcw size={16} strokeWidth={1.75} />
        </button>
      )}
      {onContinue && (
        <button
          type="button"
          className={action}
          onClick={onContinue}
          aria-label="Continue in a new chat"
          title="Continue in a new chat"
        >
          <ContinueIcon size={17} />
        </button>
      )}
      {!!at && (
        <time dateTime={new Date(at).toISOString()} className="ml-1.5 text-caption whitespace-nowrap text-ink-3 tabular-nums [@media(hover:none)]:hidden">
          {clock(at)}
        </time>
      )}
    </div>
  )
}
