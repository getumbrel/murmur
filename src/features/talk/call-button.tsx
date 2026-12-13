import { AnimatePresence, motion } from 'motion/react'
import { usePrefersReducedMotion } from '@/lib/use-media'
import { Phone } from 'lucide-react'
import { useLocation } from 'wouter'
import { hermesOf } from '@/hermes/instance'
import { useAwayOn } from '@/state/reach'
import { cn } from '@/lib/cn'
import { Bars, Clock } from './call'
import { setMinimized, useTalk } from './talk'

/** A voice in five strokes: the sign for it, wherever it appears. */
export function Waveform({ size = 18, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" aria-hidden className={className}>
      <path d="M4 10v4M8 6.5v11M12 3.5v17M16 6.5v11M20 10v4" />
    </svg>
  )
}

/**
 * Calling the agent, in the chat's header. Wide, it's a tint of the agent's colour with the word Call
 * where there's room; on a phone (`plain`) it's a bare phone in the capsule it shares with New chat,
 * which is the surface. While this chat's call is on it's the way back to it either way: a live pill
 * in the agent's colour with the time, like a phone's. The call grows from it and folds back into it.
 */
export function CallButton({
  name,
  live,
  disabled,
  plain,
  round,
  onCall,
  onResume,
}: {
  name: string
  live?: boolean
  disabled?: boolean
  /** Inside a floating capsule: no ground of its own until the call is on. */
  plain?: boolean
  round?: 'card' | 'page'
  /** Gets where the button is, so the call can grow from it. */
  onResume?: () => void
  onCall: (from: { x: number; y: number }) => void
}) {
  const phase = useTalk((s) => s.phase)
  const label = live ? `Back to the call with ${name}` : `Call ${name}`
  return (
    <button
      type="button"
      disabled={disabled && !live}
      aria-label={label}
      title={label}
      className={round
        ? cn('pressable relative grid flex-none place-items-center rounded-full bg-accent-soft text-accent hover:bg-fill-2',
            round === 'page' ? 'size-[52px]' : 'size-[44px]')
        : cn('call-button pressable touch-target', live && 'live', plain && 'plain')}
      // (How a chat opened to call finds it: src/screens/chat.tsx.)
      data-call={round ? undefined : ''}
      onClick={(e) => {
        if (live) {
          onResume?.()
          return setMinimized(false)
        }
        const r = e.currentTarget.getBoundingClientRect()
        onCall({ x: r.left + r.width / 2, y: r.top + r.height / 2 })
      }}
    >
      {round ? <Phone size={round === 'page' ? 21 : 19} strokeWidth={2} aria-hidden /> : <>
      <span className="call-button-mark">{live ? <Bars phase={phase} /> : <Phone size={plain ? 20 : 18} strokeWidth={plain ? 1.9 : 2} aria-hidden />}</span>
      <span className="call-button-words">
        <span>{live ? <Clock className="tabular-nums" /> : <span>Call</span>}</span>
      </span>
      </>}
    </button>
  )
}

export function useCallAction(id: string, here?: boolean) {
  const away = useAwayOn(hermesOf(id))
  const calling = useTalk(s => s.open)
  const mine = useTalk(s => s.profile === id)
  if (calling) return (here ?? mine) ? 'resume' : null
  return away ? null : 'start'
}

/** Enter through the chat's own Call button, including its voice and microphone checks. */
export function CallAgent({ agent, round }: { agent: { id: string; name: string }; round: 'card' | 'page' }) {
  const [, navigate] = useLocation()
  const action = useCallAction(agent.id)
  const chat = useTalk(s => s.chatId)
  const calm = usePrefersReducedMotion()
  const button = action && (
    <CallButton name={agent.name} round={round} live={action === 'resume'}
      onResume={() => navigate(`/chat/${agent.id}/${chat ?? 'new'}`)}
      onCall={() => navigate(`/chat/${agent.id}/new?call=1`)} />
  )
  if (round === 'card' || calm) return button
  return (
    <AnimatePresence initial={false}>
      {button && (
        <motion.span className="flex flex-none justify-end" initial={{ width: 0, opacity: 0 }}
          animate={{ width: 62, opacity: 1 }} exit={{ width: 0, opacity: 0 }}
          transition={{ duration: 0.2, ease: 'easeOut' }}>
          {button}
        </motion.span>
      )}
    </AnimatePresence>
  )
}
