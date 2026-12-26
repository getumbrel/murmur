import { useLayoutEffect, useRef } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Check } from 'lucide-react'
import { said, stepTime, toolWords } from '@/features/chat/work-line'
import { useChats } from '@/state/chats'
import { useShowsThinking } from '@/state/thinking'
import { useTalk } from './talk'
import { callWork, fitWork } from './working'

/** Only the line changes in the island. The rest stays with the full-size face. */
export function CallWork({ compact = false }: { compact?: boolean }) {
  const phase = useTalk((s) => s.phase)
  const from = useTalk((s) => s.workFrom)
  const chatId = useTalk((s) => s.chatId)
  const profile = useTalk((s) => s.profile)
  const items = useChats((s) => (chatId && from && s.chats[chatId]?.profile === profile ? s.chats[chatId]?.items : undefined))
  const withThinking = useShowsThinking(profile, chatId)
  const work = callWork(phase, items, from, compact, withThinking)
  if (!work) return null
  if (compact) return <StepLine step={work.step} compact />
  return (
    <div className="talk-work -mx-[8px] flex grow flex-col">
      <div className="talk-step-line flex-none pt-9 text-center text-title leading-[1.3] font-semibold tracking-[-0.02em]">
        <StepLine step={work.step} />
      </div>
      <Details thinking={work.thinking} finished={work.finished} />
    </div>
  )
}

function StepLine({ step, compact }: { step: string; compact?: boolean }) {
  const reduce = useReducedMotion()
  const style = compact ? 'truncate text-shimmer' : 'line-clamp-2 text-shimmer [overflow-wrap:anywhere]'
  return (
    <div className="relative min-w-0 flex-1" aria-live={compact ? undefined : 'polite'}>
      <span className="sr-only">{step}</span>
      {/* Both labels hold the row open until the taller one has faded. */}
      <div aria-hidden className="grid items-start [&>*]:col-start-1 [&>*]:row-start-1">
        {reduce ? (
          <div className={style}>{step}</div>
        ) : (
          <AnimatePresence initial={false}>
            <motion.div
              key={step}
              className={style}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            >
              {step}
            </motion.div>
          </AnimatePresence>
        )}
      </div>
    </div>
  )
}

type Work = NonNullable<ReturnType<typeof callWork>>

function Details({ thinking, finished }: Pick<Work, 'thinking' | 'finished'>) {
  const room = useRef<HTMLDivElement>(null)
  const thought = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  // Hidden blocks still measure at their natural heights. Their box takes only
  // the room left over, so neither a new line nor a fold moves the face.
  useLayoutEffect(() => {
    const box = room.current!
    const text = thought.current
    const steps = list.current
    const observer = new ResizeObserver(() => {
      const show = fitWork(box.clientHeight, text?.offsetHeight ?? 0, steps?.offsetHeight ?? 0)
      if (text) text.style.visibility = show.thinking ? '' : 'hidden'
      if (steps) steps.style.visibility = show.finished ? '' : 'hidden'
    })
    observer.observe(box)
    if (text) observer.observe(text)
    if (steps) observer.observe(steps)
    return () => observer.disconnect()
  }, [!!thinking, finished.length > 0])
  return (
    <div ref={room} className="talk-details min-h-0 flex-1 overflow-hidden">
      {thinking && (
        <div ref={thought} className="mx-auto max-w-[300px] pt-2.5 text-center text-body leading-[1.45] text-ink-3">
          <div className="talk-tail max-h-[3lh]">
            <span>{thinking}</span>
          </div>
        </div>
      )}
      {finished.length > 0 && (
        <div ref={list} className="pt-5">
          {finished.map((step) => {
            const time = stepTime(step)
            return (
              <div key={step.id} className="flex items-center justify-center gap-1.5 py-[3px] text-subhead text-ink-3 not-first:opacity-65">
                <Check size={14} strokeWidth={2.6} className="flex-none" aria-hidden />
                <span className="truncate">{said(toolWords(step), step.detail)}</span>
                {time && <span className="flex-none tabular-nums">· {time}</span>}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
