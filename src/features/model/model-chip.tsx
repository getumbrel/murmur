import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ChevronDown } from 'lucide-react'
import { ModelSheet } from './model-sheet'
import { prettyModel, thinkingLabel, thinkingOf, type Thinking } from './names'
import { useModelOptions, useThinkingDefault, type ModelPick } from './use-models'

type Props = {
  agent: { id: string; name: string; hue: number }
  pick?: ModelPick
  effort?: string
  onPick: (pick: ModelPick) => void
  onThinking: (thinking: Thinking) => void
  /** Control the sheet from outside (e.g. the /model command). */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

/** "GPT‑6.1 Sol · Deep" in the composer; opens the model sheet. */
export function ModelChip({ agent, pick, effort, onPick, onThinking, open: shown, onOpenChange }: Props) {
  const [own, setOwn] = useState(false)
  const open = shown ?? own
  const setOpen = onOpenChange ?? setOwn
  const fallback = useModelOptions(agent.id).data?.current
  const thinking = thinkingOf(effort, useThinkingDefault(agent.id).data)
  const model = (pick ?? fallback)?.model

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Model: ${prettyModel(model)}${thinking === 'auto' ? '' : `, ${thinkingLabel(thinking)} thinking`}`}
        className="pressable relative flex h-9 min-w-0 items-center gap-1 rounded-full pr-2.5 pl-2.5 text-footnote select-none font-medium text-ink-2 after:absolute after:-inset-y-1 after:inset-x-0 hover:bg-fill-2 hover:text-ink"
      >
        <Morph id={`${model}:${thinking}`}>
          <Words>
            {(model ? prettyModel(model) : 'Model').split(' ').map((word, i) => (
              // A first word too long for the chip by itself is the one thing cut short. It fades out, as the box's own hint does beside it.
              <span key={i} className={i ? 'flex-none' : FIRST}>
                {word}
              </span>
            ))}
            {thinking !== 'auto' && (
              <span className="flex-none text-ink-3">
                <span aria-hidden>· </span>
                {thinkingLabel(thinking)}
              </span>
            )}
          </Words>
        </Morph>
        <ChevronDown size={14} strokeWidth={2.25} aria-hidden className="flex-none text-ink-3" />
      </button>
      <ModelSheet
        open={open}
        onOpenChange={setOpen}
        agent={agent}
        pick={pick}
        effort={effort}
        onPick={onPick}
        onThinking={onThinking}
      />
    </>
  )
}

/**
 * One line of whole words. Where they don't all fit the room the message box leaves the chip (`--chip-room`, a tight
 * row or the largest text), the line ends after the last one that does: thinking is left to the sheet first, then
 * the name's last words, and no word is left half said beside another. The layout decides which: words that don't
 * fit wrap out of sight. All that's measured is the air they leave behind, so the chevron still follows the last word.
 */
const FIRST =
  'min-w-0 overflow-hidden data-cut:[-webkit-mask-image:linear-gradient(to_right,#000_calc(100%-1.25em),transparent)] data-cut:[mask-image:linear-gradient(to_right,#000_calc(100%-1.25em),transparent)]'

function Words({ children }: { children: ReactNode }) {
  const line = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const el = line.current
    if (!el) return
    const trim = () => {
      const words = [...el.children] as HTMLElement[]
      const last = words.findLast((word) => word.offsetTop === words[0].offsetTop)
      const air = last ? el.offsetWidth - (last.offsetLeft - el.offsetLeft + last.offsetWidth) : 0
      el.style.marginRight = air > 0.5 ? `${-air}px` : ''
      words[0]?.toggleAttribute('data-cut', words[0].scrollWidth > words[0].clientWidth + 0.5)
    }
    trim()
    // (Wrapped, the line is as wide as its room, so it hears the room change.)
    const ro = new ResizeObserver(trim)
    ro.observe(el)
    return () => ro.disconnect()
    // (New words are a new line: the chip rolls one out as the next comes in.)
  }, [])
  return (
    <span
      ref={line}
      className="flex h-[1lh] max-w-[calc(var(--chip-room,100vw)-2.375rem)] flex-wrap content-start gap-x-[0.25em] overflow-hidden"
    >
      {children}
    </span>
  )
}

const ease = [0.16, 1, 0.3, 1] as const

/** A label that changes by rolling: the old words slide up and away as the new ones rise in, and the chip eases to its new width. */
function Morph({ id, children }: { id: string; children: ReactNode }) {
  const reduce = useReducedMotion()
  const inner = useRef<HTMLSpanElement>(null)
  const [width, setWidth] = useState<number | 'auto'>('auto')
  useLayoutEffect(() => {
    const el = inner.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.offsetWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return (
    <motion.span
      initial={false}
      animate={{ width }}
      transition={reduce ? { duration: 0 } : { duration: 0.2, ease }}
      className="relative flex min-w-0 overflow-hidden"
    >
      <span ref={inner} className="relative flex flex-none">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={id}
            className="flex min-w-0 whitespace-nowrap"
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: -10 }}
            transition={{ duration: reduce ? 0.15 : 0.2, ease }}
          >
            {children}
          </motion.span>
        </AnimatePresence>
      </span>
    </motion.span>
  )
}
