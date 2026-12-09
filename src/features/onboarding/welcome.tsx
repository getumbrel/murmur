import { motion, type Variants } from 'motion/react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { Button } from '@/ui/button'
import { ByUmbrel, MurmurMark } from '@/ui/brand'
import { usePrefersReducedMotion } from '@/lib/use-media'
import { startMurmuration, type MurmurStage } from './murmuration'
import { STEP_COLUMN } from './step'
import './welcome.css'

// First run. A murmuration swirls, violet on one wing and coral on the other;
// each wing spirals down into a dotted buddy, the dots swell into two soft
// bodies, the two lean in and bump shoulders into the Murmur mark, open their
// eyes, and Murmur introduces itself. Tap anywhere to skip.
//
// Murmur's own app opens on it too (src/features/native/), in its own words,
// and then leaves it the other way: everything but the mark fades, and the
// app's page takes the mark up into its lockup (`leaving`, `markRef`).

/** The mark's height here. */
const MARK = 88

type Stage = 'flock' | MurmurStage

const rise: Variants = {
  hidden: { opacity: 0, y: 14, filter: 'blur(6px)' },
  shown: (i: number) => ({
    opacity: 1,
    y: 0,
    filter: 'blur(0px)',
    transition: { duration: 0.7, ease: [0.16, 1, 0.3, 1], delay: i * 0.09 },
  }),
  // Making way for what comes next: up a touch and out, quicker than they came.
  gone: { opacity: 0, y: -6, filter: 'blur(0px)', transition: { duration: 0.2, ease: [0.16, 1, 0.3, 1] } },
}

export type WelcomeProps = {
  onContinue: () => void
  hue?: number
  settled?: boolean
  /** The line under "Meet Murmur", where it says something else (Murmur's own app). */
  line?: string
  /** The button's words, likewise. */
  action?: string
  /** The two have opened their eyes: the moment for a tick in the hand. */
  onAwake?: () => void
  /** On its way out: everything but the mark fades, the page under it shows through, and nothing takes a tap. */
  leaving?: boolean
  /** The mark, for whoever carries it on from here. */
  markRef?: Ref<HTMLDivElement>
  /** A quiet line under the button, above the signature (Murmur's own app: what continuing agrees to). */
  fine?: ReactNode
}

export function Welcome({ onContinue, hue = 278, settled = false, line, action, onAwake, leaving = false, markRef, fine }: WelcomeProps) {
  const reduced = usePrefersReducedMotion()
  // Coming back to it (browser back from the next step): already landed, no murmuration again.
  const still = reduced || settled
  const [stage, setStage] = useState<Stage>(still ? 'text' : 'flock')
  const canvas = useRef<HTMLCanvasElement>(null)
  const mark = useRef<HTMLDivElement>(null)
  const glow = useRef<HTMLDivElement>(null)
  const skip = useRef<() => void>(undefined)

  // Before paint, so the mark never shows for a frame ahead of the flock.
  useLayoutEffect(() => {
    const c = canvas.current
    const m = mark.current
    if (still || !c || !m) return setStage('text')
    let run: ReturnType<typeof startMurmuration> | undefined
    const start = () => {
      run = startMurmuration(c, { mark: m, glow: glow.current, onStage: setStage })
      skip.current = run.skip
    }
    // Opened where nobody can see it (a phone that went to sleep as it launched): the murmuration waits to be seen,
    // and plays the moment it is, before that frame is drawn.
    const onShow = () => {
      if (document.hidden) return
      document.removeEventListener('visibilitychange', onShow)
      start()
    }
    if (document.hidden) document.addEventListener('visibilitychange', onShow)
    else start()
    return () => {
      document.removeEventListener('visibilitychange', onShow)
      run?.stop()
    }
  }, [still])

  const shown = stage === 'text'
  const awake = useRef(onAwake)
  awake.current = onAwake
  useEffect(() => {
    if (stage === 'awake') awake.current?.()
  }, [stage])
  // (With reduced motion, whoever takes it away fades it whole: its words stay as they are until then.)
  const words = leaving && !reduced ? 'gone' : shown ? 'shown' : 'hidden'

  return (
    <main
      className={`welcome-page relative flex min-h-dvh flex-col overflow-hidden safe-top safe-x-centred-5 md:justify-center ${leaving ? 'pointer-events-none' : 'bg-bg'}`}
      style={{ '--hue': hue } as React.CSSProperties}
      onPointerDown={shown || leaving ? undefined : () => skip.current?.()}
      inert={leaving}
    >
      {/* Above the glow (so the buddies it draws aren't tinted by it), under the mark it hands over to. */}
      <canvas ref={canvas} className="pointer-events-none absolute inset-0 z-1 size-full" aria-hidden />

      <div className="welcome-stage relative flex flex-1 flex-col items-center justify-center px-5 pt-16 text-center md:flex-none md:pt-0">
        <div className="relative grid h-32 w-40 place-items-center">
          <div
            ref={glow}
            className={`pointer-events-none absolute size-96 rounded-full bg-[radial-gradient(closest-side,color-mix(in_oklch,var(--accent)_20%,transparent),transparent)] transition-opacity ${leaving && !reduced ? 'opacity-0! duration-200' : 'duration-500'}`}
            style={{ opacity: still ? 1 : 0 }}
            aria-hidden
          />
          {/* (Its own box, so it can be carried off while the murmuration still holds the mark inside it.) */}
          <div ref={markRef} className="relative z-2 flex">
            <div ref={mark} className="welcome-mark relative z-2 flex">
              <MurmurMark size={MARK} breathe />
            </div>
          </div>
        </div>

        <motion.h1
          className="mt-12 text-large font-semibold tracking-[-0.02em]"
          variants={rise}
          custom={0}
          initial={still ? false : 'hidden'}
          animate={words}
        >
          Meet Murmur
        </motion.h1>
        <motion.p
          className="mt-2 max-w-[18rem] text-body text-balance text-ink-2 md:max-w-sm"
          variants={rise}
          custom={1}
          initial={still ? false : 'hidden'}
          animate={words}
        >
          {line ?? 'A beautiful way to talk to your Hermes agents.'}
        </motion.p>
      </div>

      <motion.div
        className={`welcome-foot relative pt-8 pb-[max(24px,env(safe-area-inset-bottom))] md:pt-10 md:pb-0 ${STEP_COLUMN}`}
        variants={rise}
        custom={2.4}
        initial={still ? false : 'hidden'}
        animate={words}
        inert={!shown || leaving}
      >
        <Button size="lg" variant="accent" onClick={onContinue}>
          {action ?? 'Get started'}
        </Button>
        {fine}
        {/* (Closer under a line of fine print, so the button gives up as little room as it can.) */}
        <div className={`flex justify-center ${fine ? 'mt-3 md:mt-6' : 'mt-5 md:mt-8'}`}>
          <ByUmbrel />
        </div>
      </motion.div>
    </main>
  )
}
