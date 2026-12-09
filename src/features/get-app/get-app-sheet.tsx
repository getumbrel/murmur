import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useReducedMotion } from 'motion/react'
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
import { phoneStore, storesOpen } from './where'
import { PHONES, getAppWords, murmurFor } from './words'

// Get the app: one sheet that does the whole job, one thing per step. First
// the app itself: a code that takes a phone's camera to where the app is got,
// for an iPhone or an Android phone (a phone itself never sees this: there,
// asking for the app goes straight to where it's got). Then, with "Next", Add a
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

export function GetAppSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const reduce = !!useReducedMotion()
  const anywhere = useAnywhere().data
  const stores = storesOpen(anywhere)
  const { turn } = useAnywhereActions()
  const [step, setStep] = useState<Step>('app')
  // The step being left stays, laid over the one arriving, until it has handed the tile over.
  const [leaving, setLeaving] = useState<Step | null>(null)
  const [starting, setStarting] = useState(false)
  const go = (next: Step) => {
    if (next === step) return
    setLeaving(step)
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

  const app = useRef<HTMLDivElement>(null)
  const add = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!leaving) return
    const from = (leaving === 'app' ? app : add).current
    const to = (step === 'app' ? app : add).current
    if (!from || !to) return void setLeaving(null)
    return handOver(from, to, reduce, () => setLeaving(null))
  }, [step, leaving])

  // Both steps are kept in one place: the one arriving in the sheet's flow, the one leaving over it, out of the way.
  const layer = (s: Step) => (leaving === s ? 'pointer-events-none absolute inset-x-0 top-0 z-10' : undefined)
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
        <div className="relative">
          {(step === 'app' || leaving === 'app') && (
            <div key="app" ref={app} className={layer('app')} inert={leaving === 'app'}>
              <TheApp stores={stores} onHave={() => void have()} starting={starting} />
            </div>
          )}
          {(step === 'add' || leaving === 'add') && (
            <div key="add" ref={add} className={layer('add')} inert={leaving === 'add'}>
              <Adding
                onDone={() => onOpenChange(false)}
                // In the place the phone switch has on the first step, so the code is where it was.
                heading={
                  <h2 aria-hidden className="mt-1 mb-3 flex h-10 items-center text-title font-semibold tracking-[-0.02em]">
                    {getAppWords.add}
                  </h2>
                }
              />
            </div>
          )}
        </div>
      </Grow>
    </Sheet>
  )
}

// ── Next, and back ──
// The two steps are one paper tile whose code is redrawn: laid out alike (the switch's row or the heading, the tile,
// a line, a button, a line under it), so the tile is at the same place on both and the sheet keeps its height. Across
// the step, the tile never moves or fades: what's around it cross-fades, the old ink fades over the paper as the
// switch's does, and the Buddies stay until the new code's land in their place. Under reduced motion, the old code
// stays whole until the new one is there, then the two cross-fade.

/** The row over the tile on both steps (h-10, as Add a device's name is given below): the phone switch on the first, Add a device's name on the second. */
const TOP = 'flex h-10 items-center justify-center'
const EASE = 'cubic-bezier(.16,1,.3,1)'
/** Where an interrupted hand-over left each thing, so turning back carries on from there rather than jumping. */
const held = new WeakMap<Element, number>()

/** Everything in `root` but the tile and what holds it: what changes between the steps. */
function around(root: Element, tile: Element) {
  const out: Element[] = []
  for (let el = tile; el !== root && el.parentElement; el = el.parentElement)
    for (const other of el.parentElement.children) if (other !== el) out.push(other)
  return out
}

/** How much of `el` shows, as far as `root`. */
function shown(el: Element, root: Element) {
  let o = 1
  for (let e: Element | null = el; e && e !== root.parentElement; e = e.parentElement) o *= Number(getComputedStyle(e).opacity)
  return o
}

/** Lays one step over the other and hands the tile across; answers how to stop part way. */
function handOver(from: HTMLElement, to: HTMLElement, reduce: boolean, done: () => void) {
  const touched: { el: Element; a: Animation }[] = []
  let frame = 0
  let over = false
  const fade = (el: Element | null, target: 0 | 1, ms: number, delay = 0) => {
    if (!el) return Promise.resolve()
    const start = held.get(el) ?? (target ? 0 : Number(getComputedStyle(el).opacity))
    held.delete(el)
    const a = el.animate({ opacity: [start, target] }, { duration: ms, delay, easing: EASE, fill: 'both' })
    touched.push({ el, a })
    return a.finished.catch(() => {})
  }
  const finish = () => {
    over = true
    done()
  }
  const out = reduce ? 150 : 160
  const into = reduce ? 150 : 280

  const a = from.querySelector('.flock-code')
  const b = to.querySelector('.flock-code')
  const ra = a?.getBoundingClientRect()
  const rb = b?.getBoundingClientRect()
  if (!a || !b || !ra || !rb || Math.abs(ra.top - rb.top) > 0.5 || Math.abs(ra.left - rb.left) > 0.5 || Math.abs(ra.width - rb.width) > 0.5) {
    // No shared tile (a code that couldn't be made, a device that's arrived): a plain cross-fade.
    void Promise.all([fade(from, 0, out), fade(to, 1, into)]).then(() => !over && finish())
  } else {
    const leavingWords = Promise.all(around(from, a).map((el) => fade(el, 0, out)))
    for (const el of around(to, b)) void fade(el, 1, into, reduce ? 0 : 80)
    const halo = [a.querySelector('.flock-code-halo'), b.querySelector('.flock-code-halo')] as const
    const mark = a.querySelector<HTMLElement>('.flock-code-mark')
    const inks = [...a.querySelectorAll('svg')].filter((s) => !s.closest('.flock-code-mark'))
    const ready = () => !!b.isConnected && !!b.querySelector('.flock-code-ink') && shown(b, to) > 0.999

    if (reduce) {
      // The old code, whole, over the new paper until the new code is drawn; then the one gives way to the other.
      void fade(halo[1], 0, 0)
      const wait = () => {
        if (over) return
        if (!ready() && b.isConnected) return void (frame = requestAnimationFrame(wait))
        void Promise.all([leavingWords, fade(a, 0, 150), fade(halo[1], 1, 150)]).then(() => !over && finish())
      }
      wait()
    } else {
      // The new paper is the old one's twin, under it: the old goes at once, its halo's breath carried on in the new.
      void fade(a.querySelector('.flock-code-paper'), 0, 0)
      void fade(halo[0], 0, 0)
      const breath = [halo[0]?.getAnimations()[0], halo[1]?.getAnimations()[0]]
      if (breath[0] && breath[1] && breath[0].currentTime !== null) breath[1].currentTime = breath[0].currentTime
      const inkGone = Promise.all(inks.map((ink) => fade(ink, 0, 280)))
      // The Buddies stay until the new code's are there to take over, showing as they show (the flock lands them).
      const theirs = () => b.querySelector('.flock-code-mark')
      const already = theirs() && shown(theirs()!, to) > 0.999
      const buddies = already
        ? fade(mark, 0, 280)
        : new Promise<void>((resolve) => {
            const follow = () => {
              if (over) return
              const other = theirs()
              const k = other ? shown(other, to) : 0
              // (Going late, over the new ones, so the pair never dims between them; and only ever on the new paper,
              // which goes itself where no code comes.)
              const paper = b.isConnected ? shown(b, to) : 0
              if (mark) mark.style.opacity = String((1 - k ** 3) * paper)
              if (k > 0.999 || paper < 0.001) return resolve()
              frame = requestAnimationFrame(follow)
            }
            follow()
          })
      void Promise.all([leavingWords, inkGone, buddies]).then(() => !over && finish())
    }
  }

  return () => {
    cancelAnimationFrame(frame)
    const stopped = !over
    over = true
    for (const { el, a: anim } of touched) {
      if (stopped) held.set(el, Number(getComputedStyle(el).opacity))
      anim.cancel()
    }
    const mark = from.querySelector<HTMLElement>('.flock-code-mark')
    if (mark) mark.style.opacity = ''
  }
}

/** The first step: a code to where the app is got, for the phone chosen (or the one phone it's for yet). */
function TheApp({ stores, onHave, starting }: { stores: AppStore[]; onHave: () => void; starting: boolean }) {
  const [chosen, setStore] = useState<AppStore>(stores[0] ?? 'ios')
  // (A store that opens while the sheet is up joins the switch; the one chosen stays.)
  const store = stores.includes(chosen) || !stores.length ? chosen : stores[0]
  const art = useMemo(() => storeArt(store), [store])

  // Choosing the other phone, one code gives way to the other on the same paper, the buddies staying put: the new ink
  // comes up as the old fades over it, so whatever is dark in both never dims.
  const ink = useRef<SVGSVGElement>(null)
  // (Known while rendering, so the old ink is there in the very frame the new one starts from nothing.)
  const [shown, setShown] = useState<Layout>(art)
  const [leaving, setLeaving] = useState<{ art: Layout; n: number } | null>(null)
  if (shown !== art) {
    setShown(art)
    setLeaving((l) => ({ art: shown, n: (l?.n ?? 0) + 1 }))
  }
  const old = useRef<SVGSVGElement>(null)
  const first = useRef(true)
  useLayoutEffect(() => {
    if (first.current) return void (first.current = false)
    const easing = 'cubic-bezier(.16,1,.3,1)'
    ink.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing })
    const n = leaving?.n
    const out = old.current?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 280, easing, fill: 'forwards' })
    if (out) out.onfinish = () => setLeaving((l) => (l?.n === n ? null : l))
  }, [art])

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
        {leaving && (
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

      <p className="mx-auto mt-6 max-w-72 text-subhead text-balance text-ink-2">{getAppWords.scan(store)}</p>

      <Button variant="accent" size="lg" className="mt-6" loading={starting} onClick={onHave}>
        {getAppWords.have}
      </Button>
      {/* Where Add a device says how long its code lasts: kept here too, so both steps stand the same height. */}
      <div aria-hidden className="mt-3 h-[18px]" />
    </div>
  )
}
