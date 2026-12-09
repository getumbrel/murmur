import { useCallback, useEffect, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Check, Copy, RotateCw } from 'lucide-react'
import { Button } from '@/ui/button'
import { MurmurMark } from '@/ui/brand'
import { Grow } from '@/ui/grow'
import { Sheet } from '@/ui/sheet'
import { cn } from '@/lib/cn'
import { haptic } from '@/lib/haptics'
import { anywhereKey, newCode, useAnywhere, type Anywhere, type Code, type Phone } from '@/state/anywhere'
import { useCopy } from '@/features/chat/use-copy'
import { QrCode } from '@/features/telegram/qr-code'
import { useQueryClient } from '@tanstack/react-query'
import { arrived, codeWords } from './words'

// Add a phone: a code for a phone that's away from home, or has never opened
// Murmur there. It's asked for when the sheet opens, not before, and is good
// for ten minutes. The sheet watches for the phone it brings, and when it
// arrives its name takes the code's place with a check: shown, not told.

const ease = [0.16, 1, 0.3, 1] as const
/** While the code's out, how often to look for the phone. */
const WATCH_MS = 2000
/** Murmur's own violet, for the code's ink (the app's default hue). */
const HUE = 278
/** The code holds more than a link does, so it's drawn larger than Telegram's: each dot stays big enough for a camera across a desk, with the clear margin a camera needs around it. */
const QR_SIZE = 248

export function AddPhoneSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Add a phone" width={400}>
      <Adding onDone={() => onOpenChange(false)} />
    </Sheet>
  )
}

type Asked = { code?: Code; failed?: boolean }

/** Mounted with the sheet, so every opening starts with a code of its own. */
function Adding({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient()
  const phones = useAnywhere({ every: WATCH_MS }).data
  // Who was there when the sheet opened: anyone else is who the code brought.
  const [before] = useState<Phone[]>(() => known(qc.getQueryData<Anywhere>(anywhereKey)))
  const [asked, setAsked] = useState<Asked>({})
  const joined = arrived(before, known(phones))

  const getCode = useCallback(async () => {
    setAsked({})
    try {
      setAsked({ code: await newCode() })
    } catch {
      setAsked({ failed: true })
    }
  }, [])
  useEffect(() => void getCode(), [getCode])

  useEffect(() => {
    if (joined) haptic('success')
  }, [joined?.id])

  return (
    // The sheet settles to each view's height, rather than jumping, as the code gives way to the phone.
    <Grow>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={joined ? 'joined' : asked.failed ? 'failed' : 'code'}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6, transition: { duration: 0.16 } }}
          transition={{ duration: 0.32, ease }}
        >
          {joined ? <Joined phone={joined} onDone={onDone} /> : asked.failed ? <Failed onAgain={getCode} /> : <Waiting code={asked.code} onAgain={getCode} />}
        </motion.div>
      </AnimatePresence>
    </Grow>
  )
}

const known = (anywhere: Anywhere | undefined) => (anywhere?.available ? anywhere.phones : [])

/** A clock that only ticks while something's counting on it. */
function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [active])
  return now
}

function Waiting({ code, onAgain }: { code?: Code; onAgain: () => void }) {
  const { copied, copy } = useCopy()
  const works = codeWords(code?.expires ?? Infinity, useNow(!!code))
  const expired = !!code && !works

  return (
    <div className="pt-1 text-center">
      <div className="relative mx-auto w-fit rounded-[26px] p-2 shadow-[0_0_0_0.5px_var(--line-strong),0_12px_32px_-12px_hsl(var(--shadow-color)/0.25)]">
        {code ? (
          <QrCode
            value={code.code}
            size={QR_SIZE}
            hue={HUE}
            quiet={4}
            className={cn('transition-[filter,opacity] duration-300', expired && 'opacity-30 blur-[3px]')}
            center={
              <span className="flex items-center justify-center rounded-[22%] bg-white p-[3px]">
                <MurmurMark variant="glyph" size={34} still label="" />
              </span>
            }
          />
        ) : (
          <div className="animate-pulse rounded-[18px] bg-fill-2" style={{ width: QR_SIZE, height: QR_SIZE }} />
        )}
        {expired && (
          <div className="absolute inset-0 flex items-center justify-center">
            <Button variant="primary" size="sm" onClick={onAgain}>
              <RotateCw size={15} strokeWidth={2.25} aria-hidden />
              New code
            </Button>
          </div>
        )}
      </div>

      <p className="mx-auto mt-5 max-w-80 text-subhead text-balance text-ink-2">
        {expired ? 'That code expired. For your safety, codes only last a while.' : 'Scan this with your phone’s camera, or paste the code into Murmur on the phone.'}
      </p>

      <Button variant="secondary" size="lg" className="mt-6" disabled={!code || expired} onClick={() => code && void copy(code.code)}>
        {copied ? <Check size={17} strokeWidth={2.5} className="text-success" aria-hidden /> : <Copy size={16} strokeWidth={2} aria-hidden />}
        {copied ? 'Copied' : 'Copy code'}
      </Button>
      {/* A line box that's always there, so the sheet doesn't change height as the words do. */}
      <p className="mt-3 h-[18px] text-footnote text-ink-3 tabular-nums" aria-live="polite">
        {code && works}
      </p>
    </div>
  )
}

/** The phone the code brought: its name with a check, where the code was. */
function Joined({ phone, onDone }: { phone: Phone; onDone: () => void }) {
  const reduce = useReducedMotion()
  return (
    <div className="flex flex-col items-center pt-6 text-center">
      <motion.span
        className="grid size-16 place-items-center rounded-full bg-success/15 text-success"
        initial={reduce ? { opacity: 0 } : { scale: 0.4, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={reduce ? { duration: 0.15 } : { type: 'spring', duration: 0.45, bounce: 0.45, delay: 0.1 }}
      >
        <Check size={30} strokeWidth={2.5} aria-label="Added" />
      </motion.span>
      <h2 className="mt-5 max-w-full truncate text-title font-semibold tracking-[-0.02em]">{phone.name}</h2>
      <p className="mx-auto mt-1.5 max-w-80 text-subhead text-balance text-ink-2">It can use Murmur from anywhere now.</p>
      <Button variant="accent" size="lg" className="mt-8" onClick={onDone}>
        Done
      </Button>
    </div>
  )
}

function Failed({ onAgain }: { onAgain: () => void }) {
  return (
    <div className="pt-6 text-center">
      <h2 className="text-title font-semibold tracking-[-0.02em]">Couldn’t make a code</h2>
      <p className="mx-auto mt-1.5 max-w-80 text-subhead text-balance text-ink-2">Check that Murmur is online, then try again.</p>
      <Button variant="accent" size="lg" className="mt-8" onClick={onAgain}>
        Try again
      </Button>
    </div>
  )
}
