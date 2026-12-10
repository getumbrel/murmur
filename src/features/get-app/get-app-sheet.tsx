import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { toast } from 'sonner'
import { create } from 'zustand'
import { Button } from '@/ui/button'
import { Grow } from '@/ui/grow'
import { Segmented } from '@/ui/segmented'
import { Sheet } from '@/ui/sheet'
import { useAnywhere, useAnywhereActions } from '@/state/anywhere'
import { Adding, CODE_SIZE } from '@/features/anywhere/add-phone-sheet'
import { INK, QUIET, type Layout } from '@/features/anywhere/code-art'
import { CodeTile } from '@/features/anywhere/flock-code'
import { APP_STORE_LINKS, type AppStore } from '@shared/native-app'
import { storeArt } from './store-code'
import { phoneStore, storesOpen, tabletStore } from './where'
import { PHONES, getAppWords, murmurFor } from './words'

// Get the app: one sheet that does the whole job, one thing per step. First
// the app itself: a code that takes a phone's camera to where the app is got,
// for an iPhone or an Android phone (a phone itself never sees this: there,
// asking for the app goes straight to where it's got; a tablet gets a direct
// button too, since it can't scan its own screen). Then, with "Next", Add a
// device, the very sheet Settings › Devices has (it turns Devices on first,
// as Add a device does there). Opened from the sidebar's "Murmur in your
// pocket" and from What's new. Only the stores the app can be got from yet
// are offered (where.ts): with one, there's no switch, just its name.

export const useGetApp = create<{ open: boolean }>(() => ({ open: false }))
/** On a phone whose store has the app, straight there; anywhere else, the sheet with a code for a phone's camera. */
export const openGetApp = (open: readonly AppStore[]) => {
  const own = phoneStore(navigator.userAgent)
  if (own && open.includes(own)) window.open(APP_STORE_LINKS[own], '_blank', 'noopener,noreferrer')
  else useGetApp.setState({ open: true })
}

/** Mounted once, wherever Murmur is: the sheet opens from anywhere that asks. */
export function GetAppHost() {
  const open = useGetApp((s) => s.open)
  // Every opening starts at the first step.
  const [opening, setOpening] = useState(0)
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setOpening((n) => n + 1)
  }
  return <GetAppSheet key={opening} open={open} onOpenChange={(next) => useGetApp.setState({ open: next })} />
}

type Step = 'app' | 'add'

const ease = [0.16, 1, 0.3, 1] as const

export function GetAppSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const reduce = !!useReducedMotion()
  const anywhere = useAnywhere().data
  const stores = storesOpen(anywhere)
  const { turn } = useAnywhereActions()
  const [step, setStep] = useState<Step>('app')
  // Every entry to Add a device mounts `<Adding>` afresh, with its own code and arrival state.
  const [addKey, setAddKey] = useState(0)
  const [starting, setStarting] = useState(false)
  const go = (next: Step) => {
    if (next === step) return
    if (next === 'add') setAddKey((n) => n + 1)
    setStep(next)
  }

  /** On to Add a device: where Devices isn't on yet, the same tap turns it on, as Add a device does in Settings. */
  const have = async () => {
    if (starting) return
    if (anywhere?.available && !anywhere.on) {
      setStarting(true)
      try {
        await turn.mutateAsync(true)
      } catch {
        toast.error(getAppWords.failed)
        return
      } finally {
        setStarting(false)
      }
    }
    go('add')
  }

  const transition = {
    initial: reduce ? { opacity: 0 } : { opacity: 0, y: 6 },
    animate: { opacity: 1, y: 0 },
    exit: reduce ? { opacity: 0, transition: { duration: 0.12 } } : { opacity: 0, y: -6, transition: { duration: 0.14 } },
    transition: { duration: reduce ? 0.15 : 0.22, ease },
  }

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={step === 'app' ? getAppWords.title : getAppWords.add}
      // With one phone to offer, its name stands where the switch would, as Add a device's does on the next step.
      hideTitle={step === 'app' && stores.length === 1}
      back={step === 'add' ? { label: getAppWords.back, onBack: () => go('app') } : undefined}
      width={400}
    >
      <Grow>
        <AnimatePresence mode="wait" initial={false}>
          {step === 'app' ? (
            <motion.div key="app" {...transition}>
              <TheApp stores={stores} onHave={() => void have()} starting={starting} />
            </motion.div>
          ) : (
            <motion.div key={`add-${addKey}`} {...transition}>
              <Adding
                onDone={() => onOpenChange(false)}
                // In the place the phone switch has on the first step, so the code is where it was.
                heading={
                  <h2 aria-hidden className="mt-1 mb-3 flex h-10 items-center text-title font-semibold tracking-[-0.02em]">
                    {getAppWords.add}
                  </h2>
                }
              />
            </motion.div>
          )}
        </AnimatePresence>
      </Grow>
    </Sheet>
  )
}

/** The row over the tile on both steps (h-10, as Add a device's name is given below): the phone switch on the first, Add a device's name on the second. */
const TOP = 'flex h-10 items-center justify-center'

/** The first step: a code to where the app is got, for the phone chosen (or the one phone it's for yet). */
function TheApp({ stores, onHave, starting }: { stores: AppStore[]; onHave: () => void; starting: boolean }) {
  const reduce = !!useReducedMotion()
  const tablet = typeof navigator !== 'undefined' ? tabletStore(navigator.userAgent, navigator.maxTouchPoints ?? 0) : null
  const [chosen, setStore] = useState<AppStore>(() => (tablet && stores.includes(tablet) ? tablet : (stores[0] ?? 'ios')))
  // (A store that opens while the sheet is up joins the switch; the one chosen stays.)
  const store = stores.includes(chosen) || !stores.length ? chosen : stores[0]
  const art = useMemo(() => storeArt(store), [store])
  const directHere = !!tablet && store === tablet

  // Choosing the other phone, one code gives way to the other on the same paper, the buddies staying put: the new ink
  // comes up as the old fades over it, so whatever is dark in both never dims. Under reduced motion it swaps cleanly.
  const ink = useRef<SVGSVGElement>(null)
  // (Known while rendering, so the old ink is there in the very frame the new one starts from nothing.)
  const [shown, setShown] = useState<Layout>(art)
  const [leaving, setLeaving] = useState<{ art: Layout; n: number } | null>(null)
  if (shown !== art) {
    setShown(art)
    if (reduce) {
      if (leaving) setLeaving(null)
    } else {
      setLeaving((l) => ({ art: shown, n: (l?.n ?? 0) + 1 }))
    }
  }
  const old = useRef<SVGSVGElement>(null)
  const first = useRef(true)
  useLayoutEffect(() => {
    if (first.current) return void (first.current = false)
    if (reduce) return
    const easing = 'cubic-bezier(.16,1,.3,1)'
    ink.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing })
    const n = leaving?.n
    const out = old.current?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 280, easing, fill: 'forwards' })
    if (out) out.onfinish = () => setLeaving((l) => (l?.n === n ? null : l))
  }, [art, reduce])

  return (
    <div className="pt-1 text-center">
      <div className={TOP}>
        {stores.length > 1 ? (
          <Segmented<AppStore>
            label={getAppWords.which}
            value={store}
            onChange={setStore}
            className="w-full max-w-60"
            options={stores.map((value) => ({ value, label: PHONES[value] }))}
          />
        ) : (
          <h2 className="text-title font-semibold tracking-[-0.02em]">{murmurFor([store])}</h2>
        )}
      </div>
      <div className="relative mx-auto mt-6 w-fit">
        <CodeTile art={art} size={CODE_SIZE} inkRef={ink} />
        {!reduce && leaving && (
          <svg
            ref={old}
            key={leaving.n}
            aria-hidden
            className="pointer-events-none absolute inset-0"
            viewBox={`${-QUIET} ${-QUIET} ${leaving.art.n + QUIET * 2} ${leaving.art.n + QUIET * 2}`}
            width={CODE_SIZE}
            height={CODE_SIZE}
          >
            <path d={leaving.art.ink} fill={INK} />
            <path d={leaving.art.finders} fill={INK} fillRule="evenodd" />
          </svg>
        )}
      </div>

      <p className="mx-auto mt-6 max-w-72 text-subhead text-balance text-ink-2">
        {directHere ? 'Get Murmur’s app on this device, or scan this with your phone’s camera.' : getAppWords.scan(store)}
      </p>

      {directHere && (
        <Button
          variant="accent"
          size="lg"
          className="mt-6"
          onClick={() => window.open(APP_STORE_LINKS[tablet], '_blank', 'noopener,noreferrer')}
        >
          {tablet === 'ios' ? 'Get Murmur on the App Store' : 'Get Murmur on Google Play'}
        </Button>
      )}
      <Button variant={directHere ? 'secondary' : 'accent'} size="lg" className={directHere ? 'mt-2' : 'mt-6'} loading={starting} onClick={onHave}>
        {getAppWords.have}
      </Button>
      {/* Where Add a device says how long its code lasts: kept here too, so both steps stand the same height. */}
      <div aria-hidden className="mt-3 h-[18px]" />
    </div>
  )
}
