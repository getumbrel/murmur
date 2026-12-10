import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Check, Copy, RotateCw } from 'lucide-react'
import { Button } from '@/ui/button'
import { MurmurMark } from '@/ui/brand'
import { Grow } from '@/ui/grow'
import { Sheet } from '@/ui/sheet'
import { haptic } from '@/lib/haptics'
import { isNative } from '@/lib/native'
import { useFinePointer } from '@/lib/use-media'
import { anywhereKey, newCode, useAnywhere, type Anywhere, type Code, type Phone } from '@/state/anywhere'
import { useCopy } from '@/features/chat/use-copy'
import { useQueryClient } from '@tanstack/react-query'
import { layout, type Layout } from './code-art'
import { CodeTile } from './flock-code'
import { createFlight, type Beat, type Flight } from './flight'
import { momentFor, typedForm, useVisible, watchEvery, type Moment } from './moment'
import { arrived, codeWords } from './words'

// Add a device: a code for a phone that's away from home, or has never opened
// Murmur there. It's asked for when the sheet opens, not before, and is good
// for ten minutes. The sheet watches for the phone it brings, and when it
// arrives the code itself carries the news: it lifts off as a flock and pours
// into the two buddies, who land happy over its name. Shown, not told.
//
// The code is a flock that lands (docs/MOTION.md, "The code"): birds wheel in
// the tile while it's on its way and take their seats when it comes; then
// nothing in it moves but the buddies in the middle while it can be scanned.

const ease = [0.16, 1, 0.3, 1] as const
/** The code's side: each dot big enough for a camera across a desk. Smaller where Murmur's app on this very phone is the main way, so it all fits a narrow column. */
export const CODE_SIZE = 236
const CODE_SIZE_HERE = 204

export function AddPhoneSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Add a device" width={400}>
      <Adding onDone={() => onOpenChange(false)} />
    </Sheet>
  )
}

/** The code that's out. While a new one's asked for in place of one that ran out, the old one stays, asleep (`renewing`), so its birds can take the new one's seats. */
type Asked = { code?: Code; failed?: boolean; renewing?: boolean }

/** What the flock lifts off from: the drawn code's parts, as they are on screen. */
type Parts = { tile: HTMLDivElement | null; ink: SVGSVGElement | null; paper: HTMLDivElement | null; small: HTMLDivElement | null; art: Layout | null }

/** Mounted with the sheet, so every opening starts with a code of its own. (Also the second step of Get the app, features/get-app.) */
export function Adding({ onDone, heading }: { onDone: () => void; /** Its name over the code, where the sheet's own title is given to a way back. */ heading?: ReactNode }) {
  const qc = useQueryClient()
  const reduced = !!useReducedMotion()
  const visible = useVisible()
  const [asked, setAsked] = useState<Asked>({})
  const now = useNow(!!asked.code)
  const live = !!asked.code && !asked.renewing && asked.code.expires > now
  // Looked for every half second while a live code is on screen and the page is in front, so the moment comes as soon as it can.
  const phones = useAnywhere({ every: watchEvery({ live, visible }) }).data
  // Who was there when the sheet opened: null until the list is known so a cold cache never triggers a false arrival.
  const [before, setBefore] = useState<Phone[] | null>(() => {
    const cached = qc.getQueryData<Anywhere>(anywhereKey)
    return cached ? known(cached) : null
  })
  useEffect(() => {
    if (before === null && phones) setBefore(known(phones))
  }, [before, phones])
  const joined = before && phones ? arrived(before, known(phones)) : undefined

  // Only the latest code asked for is shown: making one cancels the last, so an earlier answer arriving late is stale.
  const asking = useRef(0)
  const getCode = useCallback(async () => {
    const mine = ++asking.current
    setAsked((a) => (a.code ? { code: a.code, renewing: true } : {}))
    try {
      const code = await newCode()
      if (mine === asking.current) setAsked({ code })
    } catch {
      if (mine === asking.current) setAsked({ failed: true })
    }
  }, [])
  useEffect(() => void getCode(), [getCode])

  // One flock for the sheet's whole life, so the same birds land, reseat and lift off. (Made with the sheet, before
  // the code's own effects ask for it; it touches nothing until something flies.)
  const [made] = useState(createFlight)
  const flight = useRef<Flight | null>(made)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      made.dispose()
    }
  }, [made])
  const parts = useRef<Parts>({ tile: null, ink: null, paper: null, small: null, art: null })

  // ── The moment ──
  // Known while the page is away, it waits until it's back, and plays a shorter version.
  const [moment, setMoment] = useState<Moment>()
  const missed = useRef(false)
  useEffect(() => {
    if (!joined || moment) return
    if (!visible) {
      missed.current = true
      return
    }
    setMoment(momentFor({ reduced, missed: missed.current }))
  }, [joined?.id, visible])
  // 'code' until the flock has lifted off and the view changes under it ('joined'); 'clear' once the paper has gone
  // from where it was, so the new view's controls can come up; 'landed' once the buddies have.
  const [stage, setStage] = useState<Stage>('code')
  const reached = (s: Stage) => STAGES.indexOf(stage) >= STAGES.indexOf(s)
  const [wide, setWide] = useState(false)
  const bigMark = useRef<HTMLDivElement>(null)
  const buzzed = useRef(false)
  useEffect(() => {
    if (!moment) return
    const { tile, ink, paper, small, art } = parts.current
    if (moment === 'still' || !tile || !ink || !paper || !art || !flight.current) {
      // Under reduced motion (or with nothing drawn to lift): a short cross-fade to the buddies, happy, and the name.
      setStage('landed')
      haptic('success')
      return
    }
    const reach = (s: Stage) => setStage((now) => (STAGES.indexOf(now) >= STAGES.indexOf(s) ? now : s))
    flight.current.lift(tile, art, {
      ink,
      paper,
      small,
      mark: () => bigMark.current,
      short: moment === 'short',
      onBeat: (beat: Beat) => {
        if (beat === 'wide') setWide(true)
        if (beat === 'swap') reach('joined')
        if (beat === 'clear') reach('clear')
        // The buzz on the landing beat, once.
        if (beat === 'landed' && !buzzed.current) {
          buzzed.current = true
          reach('landed')
          if (mounted.current) haptic('success')
        }
      },
    })
  }, [moment])
  // Done is there from the start of the moment, and skips to its end.
  const finish = () => {
    flight.current?.stop()
    onDone()
  }

  const showJoined = !!joined && reached('joined')
  const flying = !!moment && moment !== 'still'
  return (
    // The sheet settles to each view's height, rather than jumping, as the code gives way to the phone.
    <Grow>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={showJoined ? 'joined' : asked.failed ? 'failed' : 'code'}
          // (As the flock takes over, the code's view goes at once and the device's is there under it: the birds are the transition.)
          initial={flying && showJoined ? false : { opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: flying ? 0 : -6, transition: { duration: flying ? 0.08 : 0.16 } }}
          transition={{ duration: moment === 'still' ? 0.2 : 0.32, ease }}
        >
          {!showJoined && heading}
          {showJoined ? (
            <Joined phone={joined!} clear={reached('clear')} landed={reached('landed')} still={moment === 'still'} markRef={bigMark} onDone={finish} />
          ) : asked.failed ? (
            <Failed onAgain={getCode} />
          ) : (
            <Waiting asked={asked} now={now} flight={flight} parts={parts} wide={wide} lifting={!!moment} reduced={reduced} onAgain={getCode} />
          )}
        </motion.div>
      </AnimatePresence>
    </Grow>
  )
}

const STAGES = ['code', 'joined', 'clear', 'landed'] as const
type Stage = (typeof STAGES)[number]

const known = (anywhere: Anywhere | undefined) => (anywhere?.available ? anywhere.phones : [])

/** A clock that only ticks while something's counting on it. */
function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    // (From now, not from whenever it was last asked: a code that took a while to come says ten minutes, not eleven.)
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [active])
  return now
}

function Waiting({
  asked,
  now,
  flight,
  parts,
  wide,
  lifting,
  reduced,
  onAgain,
}: {
  asked: Asked
  now: number
  flight: RefObject<Flight | null>
  parts: RefObject<Parts>
  wide: boolean
  lifting: boolean
  reduced: boolean
  onAgain: () => void
}) {
  const { code, renewing } = asked
  const { copied, copy } = useCopy()
  const works = codeWords(code?.expires ?? Infinity, now)
  const expired = !!code && (!works || !!renewing)
  // Murmur open in the browser of the very phone that's being added: its camera can't scan its own screen, so the
  // code is handed straight to Murmur's app there. (Only a phone or tablet has that app; and inside it there's nothing to hand over.)
  const here = !useFinePointer() && !isNative
  const art = useMemo(() => (code ? layout(code.code) : null), [code?.code])

  const tile = useRef<HTMLDivElement>(null)
  const ink = useRef<SVGSVGElement>(null)
  const paper = useRef<HTMLDivElement>(null)
  const small = useRef<HTMLDivElement>(null)
  const landed = useRef<Layout | null>(null)
  useLayoutEffect(() => {
    parts.current = { tile: tile.current, ink: ink.current, paper: paper.current, small: small.current, art }
  })
  // On its way, the birds wheel in the tile; when it comes they take their seats (for a new code, the old one's birds
  // take the new one's). Under reduced motion it simply fades in.
  useLayoutEffect(() => {
    const f = flight.current
    if (!f || !tile.current || reduced || lifting) return
    if (!art) {
      if (!renewing && !f.flying) f.wheel(tile.current, 1)
      return
    }
    if (!ink.current) return
    const from = landed.current
    landed.current = art
    if (!from) f.land(tile.current, art, { ink: ink.current, mark: small.current })
    else if (from.text !== art.text) f.reseat(tile.current, from, art, { ink: ink.current, mark: small.current })
  }, [art, reduced])

  return (
    <div className="pt-3 text-center">
      <div className="relative mx-auto w-fit">
        <CodeTile
          ref={tile}
          art={art}
          size={here ? CODE_SIZE_HERE : CODE_SIZE}
          expired={expired}
          expression={wide ? 'wide' : undefined}
          inkRef={ink}
          paperRef={paper}
          markRef={small}
          className={reduced && art ? 'animate-fade' : undefined}
        />
        {expired && !renewing && (
          <div className="absolute inset-0 flex items-center justify-center">
            <Button variant="primary" size="sm" onClick={onAgain}>
              <RotateCw size={15} strokeWidth={2.25} aria-hidden />
              New code
            </Button>
          </div>
        )}
      </div>

      {/* As the device is known, what was for the code steps back at once, leaving the code alone to lift off. */}
      <div
        className="transition-opacity duration-200 ease-out"
        style={lifting ? { opacity: 0, pointerEvents: 'none' } : undefined}
        aria-hidden={lifting || undefined}
      >
        <p className="mx-auto mt-6 max-w-80 text-subhead text-balance text-ink-2">
          {expired && !renewing ? 'That code expired. For your safety, codes only last a while.' : here ? 'Open it in Murmur’s app here, or scan it with another device’s camera.' : 'Scan this with your device’s camera, or paste the code into Murmur’s app.'}
        </p>

        {here && code && !expired && (
          // The phone opens the code's own link, which is Murmur's app's to take: nothing happens if it isn't on this one.
          <Button variant="accent" size="lg" className="mt-6" onClick={() => void (location.href = typedForm(code.code))}>
            Open in Murmur’s app
          </Button>
        )}
        <Button variant="secondary" size="lg" className={here && code && !expired ? 'mt-2' : 'mt-6'} disabled={!code || expired} onClick={() => code && void copy(typedForm(code.code))}>
          {copied ? <Check size={17} strokeWidth={2.5} className="text-success" aria-hidden /> : <Copy size={16} strokeWidth={2} aria-hidden />}
          {copied ? 'Copied' : 'Copy code'}
        </Button>
        {/* A line box that's always there, so the sheet doesn't change height as the words do. */}
        <p className="mt-3 h-[18px] text-footnote text-ink-3 tabular-nums" aria-live="polite">
          {code && !renewing && works}
        </p>
      </div>
    </div>
  )
}

/** The device the code brought: the flock lands as the buddies, happy, over its name. */
function Joined({
  phone,
  clear,
  landed,
  still,
  markRef,
  onDone,
}: {
  phone: Phone
  /** The code's paper has gone from where it was: Done can come up. */
  clear: boolean
  landed: boolean
  still: boolean
  markRef: RefObject<HTMLDivElement | null>
  onDone: () => void
}) {
  // The name rises once the buddies have landed, then the line under it.
  const rise = (delay: number) => ({
    initial: { opacity: 0, y: still ? 0 : 8 },
    animate: landed ? { opacity: 1, y: 0 } : { opacity: 0, y: still ? 0 : 8 },
    transition: { duration: still ? 0.2 : 0.32, ease, delay: landed && !still ? delay : 0 },
  })
  return (
    <div className="flex flex-col items-center pt-6 text-center">
      {/* The flock pours into this one. It's there, unseen, from the start, so the birds know where to go. */}
      <motion.div initial={still ? { opacity: 0 } : false} animate={{ opacity: 1 }} transition={{ duration: 0.2 }}>
        <div ref={markRef} className={landed && !still ? 'flock-hop' : undefined} style={landed || still ? undefined : { opacity: 0 }}>
          {/* Happy before it shows: it comes up under the flock's buddies, so their shut eyes open straight into it. */}
          <MurmurMark size={64} expression="happy" label="Added" />
        </div>
      </motion.div>
      <motion.h2 {...rise(0.04)} className="mt-5 max-w-full truncate text-title font-semibold tracking-[-0.02em]">
        {phone.name}
      </motion.h2>
      <motion.p {...rise(0.12)} className="mx-auto mt-1.5 max-w-80 text-subhead text-balance text-ink-2">
        It can use Murmur from anywhere now.
      </motion.p>
      {/* Nothing new comes up behind the paper as it folds away: Done follows once it's gone, and works from then on. */}
      <motion.div
        className="mt-8 w-full"
        initial={still ? false : { opacity: 0, y: 6 }}
        animate={clear || still ? { opacity: 1, y: 0 } : { opacity: 0, y: 6 }}
        transition={{ duration: 0.28, ease }}
        style={clear || still ? undefined : { pointerEvents: 'none' }}
      >
        <Button variant="accent" size="lg" onClick={onDone}>
          Done
        </Button>
      </motion.div>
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
