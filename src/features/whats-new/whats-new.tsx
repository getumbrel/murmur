import { useCallback, useEffect, useRef, useState } from 'react'
import { animate, motion, useMotionValue, useReducedMotion, type PanInfo } from 'motion/react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useLocation } from 'wouter'
import { create } from 'zustand'
import { Button, IconButton } from '@/ui/button'
import { Sheet, useAnySheet } from '@/ui/sheet'
import { cn } from '@/lib/cn'
import { isNative } from '@/lib/native'
import { useFinePointer, useIsWide } from '@/lib/use-media'
import { useAnywhere } from '@/state/anywhere'
import { useChats } from '@/state/chats'
import { useNews, useSeeNews } from '@/state/news'
import { useAnnounce, useStores } from '@/state/stores'
import { useTalk } from '@/features/talk/talk'
import { useSpeech } from '@/features/voice/speech'
import { useOffering } from '@/features/notifications/notify'
import { useDark } from '@/features/settings/theme'
import { openGetApp } from '@/features/get-app/get-app-sheet'
import { getAppHere, paired as isPaired, phoneStore, storesOpen } from '@/features/get-app/where'
import { APP_STORE_LINKS, type AppStore } from '@shared/native-app'
import { appsNews, lastButton, newsToShow, quiet, replayable, type News, type Where } from './decide'
import { pictureOf, RELEASES } from './releases'
import { whatsNewWords } from './words'

// What's new in Murmur: after an update to a release with something to say,
// the first time Murmur is opened and left quiet on Home, a sheet rises with
// a few slides, each one picture, a headline and a sentence. It's seen once
// per Murmur, not per device: closing it, any way at all, tells Murmur's
// server (server/news.ts). It never interrupts: not over the first run, a
// reply on its way, a call, or another sheet; and not at all when the server
// can't be asked. Settings › About › What's new shows it again.
//
// Murmur's own apps are news of their own: not with the release that brings
// them, but once one of the stores has the app (server/stores.ts), on the
// first quiet Home after that, also once per Murmur (decide.ts, `appsNews`).

/** Home has to have been quiet this long before anything rises over it. */
const QUIET_MS = 1200
/** How long the pictures may take to arrive before the sheet rises without them. */
const PICTURES_MS = 4000
const VERSION = __MURMUR_VERSION__

const useShowing = create<{ news: News | null; open: boolean }>(() => ({ news: null, open: false }))

/** The pictures, fetched and decoded, so the sheet rises whole. A picture that doesn't come leaves its box empty, never a jump. */
function decodePictures(news: News, dark: boolean) {
  const all = news.slides.map((slide) => {
    const img = new Image()
    img.src = pictureOf(news.version, slide, dark)
    return img.decode().catch(() => {})
  })
  return Promise.race([Promise.all(all), new Promise((r) => setTimeout(r, PICTURES_MS))])
}

/** Where this page is, as the news is filtered by it: and which stores have the app, and whether it can be got from here. */
function useWhere(): Where & { paired: boolean | undefined; open: AppStore[]; offer: boolean; phone: AppStore | null } {
  const anywhere = useAnywhere().data
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  return {
    current: VERSION,
    native: isNative,
    devices: anywhere?.available,
    paired: isPaired(anywhere),
    open: storesOpen(anywhere),
    offer: getAppHere(anywhere, ua),
    phone: phoneStore(ua),
  }
}

const STORES = Object.keys(APP_STORE_LINKS) as AppStore[]
let replaying = false

/** Settings' row: the newest release with something to show here, or null (then there's no row). */
export function useReplay() {
  const where = useWhere()
  const dark = useDark()
  const news = where.devices === undefined ? null : replayable(RELEASES, where, where.open)
  return (
    news &&
    (() => {
      if (replaying || useShowing.getState().open) return
      replaying = true
      void decodePictures(news, dark)
        .then(() => useShowing.setState({ news, open: true }))
        .finally(() => {
          replaying = false
        })
    })
  )
}

/** Mounted once Murmur is in (not over the splash or the first run): rises when there's news and Home is quiet. */
export function WhatsNewHost() {
  const where = useWhere()
  const dark = useDark()
  const showing = useShowing()
  // (Asked once Devices has said, which the slides depend on.)
  const record = useNews({ enabled: where.devices !== undefined })
  const seeNews = useSeeNews()
  // Which arrivals have been announced: asked only once a store has the app, so a Murmur before then asks nothing.
  const stores = useStores({ enabled: where.devices === true && where.open.length > 0 })
  const announce = useAnnounce()
  const apps = stores.data ? appsNews({ open: where.open, announced: STORES.filter((s) => stores.data.announced[s]) }, where) : null
  const release = record.data && where.devices !== undefined ? newsToShow(RELEASES, record.data, where) : null
  // A release's news first, should both be due; the apps' arrival on another visit.
  const due = release ?? (apps && 'slides' in apps ? apps : null)

  // A second store, where a device is already here: marked, not announced.
  const quietly = apps && 'quietly' in apps ? apps.quietly.join() : ''
  useEffect(() => {
    if (quietly) void announce(quietly.split(',') as AppStore[])
  }, [quietly])

  // A brand-new Murmur: it's all new, so the release it started on is marked seen, quietly.
  const fresh = record.data?.fresh
  useEffect(() => {
    if (fresh) void seeNews(VERSION)
  }, [fresh])

  // Rises once Home has been quiet a moment, with its pictures ready.
  const calm = useQuietHome()
  const asked = useRef(new Set<string>())
  const dueKey = due ? `${due.version}:${due.stores?.join(',') ?? ''}` : ''
  useEffect(() => {
    if (!due || !calm || !dueKey || asked.current.has(dueKey) || showing.open) return
    let live = true
    const t = setTimeout(() => {
      void decodePictures(due, dark).then(() => {
        if (!live || useShowing.getState().open) return
        asked.current.add(dueKey)
        useShowing.setState({ news: due, open: true })
      })
    }, QUIET_MS)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [dueKey, calm, dark, showing.open])

  // Clear `showing.news` once the closing animation finishes so a later opening with fewer slides starts clean.
  useEffect(() => {
    if (showing.open || !showing.news) return
    const t = setTimeout(() => {
      if (!useShowing.getState().open) useShowing.setState({ news: null })
    }, 350)
    return () => clearTimeout(t)
  }, [showing.open, showing.news])

  const close = () => {
    const news = useShowing.getState().news
    useShowing.setState({ open: false })
    // However it closes, it's been seen: the apps' arrival as announced, a release's news as seen.
    if (news?.stores) void announce(news.stores)
    else if (news) void seeNews(news.version)
  }

  if (!showing.news) return null
  return (
    <WhatsNewSheet
      news={showing.news}
      open={showing.open}
      paired={where.paired !== false}
      offer={where.offer}
      onClose={close}
      onGetApp={() => {
        close()
        openGetApp(where.open)
      }}
    />
  )
}

/** Home, and nothing going on there: no reply on its way, no call, no sheet or offer up. */
function useQuietHome() {
  const [location] = useLocation()
  const wide = useIsWide()
  // A wide screen with one agent has a new chat for its Home.
  const home = location === '/' || (wide && /^\/chat\/[^/]+\/new$/.test(location))
  const busy = useChats((s) => Object.values(s.chats).some((c) => c.status !== 'idle' && c.status !== 'error'))
  const calling = useTalk((s) => s.open)
  const reading = useSpeech((s) => !!s.key)
  const sheet = useAnySheet()
  const offer = useOffering()
  return quiet({ home, busy, talking: calling || reading, covered: sheet || offer })
}

// ── The sheet ───────────────────────────────────────────────────────────────

const settle = { type: 'spring', stiffness: 380, damping: 40, mass: 0.9 } as const

export function WhatsNewSheet({
  news,
  open,
  paired,
  offer,
  onClose,
  onGetApp,
}: {
  news: News
  open: boolean
  /** A device has been added (or it isn't known): then there's no app to offer. */
  paired: boolean
  /** Whether the app can be got from here (get-app/where.ts): not on a phone whose store hasn't got it yet. */
  offer: boolean
  onClose: () => void
  onGetApp: () => void
}) {
  const reduce = useReducedMotion()
  const fine = useFinePointer()
  const dark = useDark()
  const count = news.slides.length
  const [index, setIndex] = useState(0)
  const safeIndex = Math.min(index, Math.max(0, count - 1))
  /** The width the track was last put in place for: until it's been placed, it jumps rather than springs. */
  const placed = useRef(0)
  // Every opening (or new announcement) starts at the first slide.
  useEffect(() => {
    if (!open) return
    setIndex(0)
    placed.current = 0
  }, [open, news])

  // The track: one slide wide, moved by index, and by a finger in between.
  // (Measured once the sheet has put it on screen, and whenever the sheet changes width.)
  const [width, setWidth] = useState(0)
  const x = useMotionValue(0)
  const observer = useRef<ResizeObserver | null>(null)
  const track = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect()
    observer.current = null
    const frame = el?.parentElement
    if (!frame) return
    const measure = () => setWidth(frame.clientWidth)
    observer.current = new ResizeObserver(measure)
    observer.current.observe(frame)
    measure()
  }, [])
  const at = (i: number) => -i * width
  // A new width (or opening) puts the track straight where it belongs; a new slide springs there.
  useEffect(() => {
    if (!width) return
    if (reduce || placed.current !== width) {
      placed.current = width
      x.jump(at(safeIndex))
    } else {
      const controls = animate(x, at(safeIndex), settle)
      return () => controls.stop()
    }
  }, [safeIndex, width, reduce])

  const go = (i: number) => setIndex(Math.max(0, Math.min(count - 1, i)))
  const next = () => (safeIndex < count - 1 ? go(safeIndex + 1) : onClose())

  // Arrow keys, while it's open (Escape is the sheet's own).
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') go(safeIndex + 1)
      else if (e.key === 'ArrowLeft') go(safeIndex - 1)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, safeIndex, count])

  // A finger (or a pointer) drags the track, giving at the ends, and a flick or half a slide goes on.
  const panned = useRef(false)
  const onPan = (_: unknown, info: PanInfo) => {
    panned.current = true
    const pull = info.offset.x
    const edge = (safeIndex === 0 && pull > 0) || (safeIndex === count - 1 && pull < 0)
    x.set(at(safeIndex) + (edge ? pull * 0.25 : pull))
  }
  const onPanEnd = (_: unknown, info: PanInfo) => {
    const { offset, velocity } = info
    const step = offset.x < -width / 3 || velocity.x < -400 ? 1 : offset.x > width / 3 || velocity.x > 400 ? -1 : 0
    const to = Math.max(0, Math.min(count - 1, safeIndex + step))
    if (to === safeIndex) void animate(x, at(safeIndex), settle)
    else setIndex(to)
    // (The click a drag ends in isn't a tap.)
    setTimeout(() => (panned.current = false), 0)
  }
  /** A click on a picture's right half goes on, on its left half back. */
  const onTap = (e: React.MouseEvent<HTMLElement>) => {
    if (panned.current) return
    const box = e.currentTarget.getBoundingClientRect()
    go(e.clientX - box.left > box.width / 2 ? safeIndex + 1 : safeIndex - 1)
  }

  const slide = news.slides[safeIndex]
  if (!slide) return null
  const button = lastButton(slide, { last: safeIndex === count - 1, paired, native: isNative, offer })

  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()} title={whatsNewWords.title} hideTitle width={440}>
      {/* To the sheet's edges, so a slide passes out of sight there, not short of them. */}
      <div className="-mt-2 -mr-(--sheet-r) -ml-(--sheet-l) overflow-hidden" aria-roledescription="carousel">
        <motion.div
          ref={track}
          className="flex touch-pan-y select-none"
          style={{ x }}
          onPan={onPan}
          onPanEnd={onPanEnd}
        >
          {news.slides.map((s, i) => (
            <section
              key={s.picture}
              className={cn('w-full flex-none pr-(--sheet-r) pl-(--sheet-l) text-center', reduce && i === safeIndex && 'animate-fade')}
              aria-roledescription="slide"
              aria-label={whatsNewWords.position(i, count)}
              aria-hidden={i !== safeIndex}
              inert={i !== safeIndex}
            >
              <div
                className="relative aspect-[4/3] w-full overflow-hidden rounded-xl bg-fill-1 ring-[0.5px] ring-line ring-inset"
                onClick={onTap}
              >
                <img
                  src={pictureOf(news.version, s, dark)}
                  alt={s.alt}
                  draggable={false}
                  decoding="async"
                  className="pointer-events-none absolute inset-0 size-full object-cover"
                />
              </div>
              <h2 className="mt-6 text-title font-semibold tracking-[-0.02em] text-balance">{s.title}</h2>
              <p className="mx-auto mt-1.5 max-w-80 text-subhead text-balance text-ink-2">{s.body}</p>
            </section>
          ))}
        </motion.div>
      </div>

      {/* Where you are, and (with a pointer) the way back and on. */}
      <div className="mt-5 flex items-center justify-center gap-1">
        {fine && count > 1 && (
          <IconButton size="sm" label={whatsNewWords.showPrevious} onClick={() => go(safeIndex - 1)} disabled={safeIndex === 0} className="text-ink-2 disabled:opacity-0">
            <ChevronLeft size={17} strokeWidth={2.25} />
          </IconButton>
        )}
        {count > 1 && (
          <div className="flex items-center gap-1.5 px-1.5">
            {news.slides.map((s, i) => (
              <button
                key={s.picture}
                type="button"
                aria-label={whatsNewWords.position(i, count)}
                aria-current={i === safeIndex ? 'step' : undefined}
                onClick={() => go(i)}
                className="touch-target relative grid h-4 place-items-center"
              >
                <span
                  className={cn(
                    'block h-[7px] rounded-full transition-[width,background-color] duration-300 ease-[var(--ease-out)]',
                    i === safeIndex ? 'w-[18px] bg-accent' : 'w-[7px] bg-fill-3',
                  )}
                />
              </button>
            ))}
          </div>
        )}
        {fine && count > 1 && (
          <IconButton size="sm" label={whatsNewWords.showNext} onClick={() => go(safeIndex + 1)} disabled={safeIndex === count - 1} className="text-ink-2 disabled:opacity-0">
            <ChevronRight size={17} strokeWidth={2.25} />
          </IconButton>
        )}
      </div>

      <div className="mt-5 flex gap-2">
        {button === 'get-app' && (
          <Button variant="secondary" size="lg" className="flex-1" onClick={next}>
            {safeIndex === count - 1 ? whatsNewWords.done : whatsNewWords.next}
          </Button>
        )}
        <Button variant="accent" size="lg" className="flex-1" onClick={button === 'get-app' ? onGetApp : next}>
          {button === 'get-app' ? whatsNewWords.getApp : button === 'done' ? whatsNewWords.done : whatsNewWords.next}
        </Button>
      </div>
    </Sheet>
  )
}
