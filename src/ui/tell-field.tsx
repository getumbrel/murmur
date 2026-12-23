import { useEffect, useRef, useState, type FormEvent } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowUp, Check } from 'lucide-react'
import { cn } from '@/lib/cn'

const ease = [0.16, 1, 0.3, 1] as const

/**
 * A line to tell an agent something in passing, at the top of a sheet
 * ("Tell Nova something to remember", "Teach Nova a new skill"). What's typed
 * goes to the agent in a chat of its own; the field says it's gone, then
 * clears for the next one. Where it takes a moment to get there (a promise),
 * the words wait for it, and stay to be sent again should it fail.
 */
export function TellField({
  placeholder,
  sent: sentLine,
  onSubmit,
}: {
  placeholder: string
  /** What it says once sent ("Sent. Nova will save it in a moment."). */
  sent: string
  onSubmit: (text: string) => void | Promise<unknown>
}) {
  const [text, setText] = useState('')
  const [sent, setSent] = useState(false)
  const [sending, setSending] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const ready = text.trim().length > 0 && !sending

  useEffect(() => () => clearTimeout(timer.current), [])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!ready) return
    setSending(true)
    try {
      await onSubmit(text.trim())
      setText((now) => (now === text ? '' : now))
      setSent(true)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setSent(false), 3200)
    } catch { /* Whoever sent it says why. */ }
    setSending(false)
  }

  return (
    <form onSubmit={submit} className="relative mt-1 mb-2">
      <input
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          if (sent) setSent(false)
        }}
        enterKeyHint="send"
        aria-label={placeholder}
        placeholder={sent ? '' : placeholder}
        className={cn(
          'h-12 w-full rounded-full bg-fill-1 pr-13 pl-5 text-body outline-none placeholder:text-ink-3',
          sending ? 'text-ink-3' : 'text-ink',
          'ring-1 ring-transparent ring-inset transition-[background-color,box-shadow,color] duration-200 focus:bg-fill-2 focus:ring-line-strong',
        )}
      />
      <AnimatePresence>
        {sent && !text && (
          <motion.span
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.24, ease }}
            className="pointer-events-none absolute inset-y-0 left-5 flex items-center gap-2 text-body text-ink-2"
          >
            <Check size={16} strokeWidth={2.5} className="text-success" aria-hidden />
            {sentLine}
          </motion.span>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {ready && (
          <motion.button
            type="submit"
            aria-label="Send"
            initial={{ opacity: 0, scale: 0.6 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.6, transition: { duration: 0.12 } }}
            // motion owns this button's transform, so the press lives here rather than in CSS.
            whileTap={{ scale: 0.94 }}
            transition={{ type: 'spring', duration: 0.3, bounce: 0.2 }}
            className="absolute top-1.5 right-1.5 flex size-9 items-center justify-center rounded-full bg-accent text-accent-ink after:absolute after:-inset-1"
          >
            <ArrowUp size={18} strokeWidth={2.25} />
          </motion.button>
        )}
      </AnimatePresence>
    </form>
  )
}
