import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { animate, motion, useMotionValue, useReducedMotion, type PanInfo } from 'motion/react'
import { ArrowUpRight, ChevronLeft, ChevronRight } from 'lucide-react'
import { useLocation } from 'wouter'
import { create } from 'zustand'
import { Button, IconButton } from '@/ui/button'
import { Sheet, useAnySheet } from '@/ui/sheet'
import { cn } from '@/lib/cn'
import { isNative, native } from '@/lib/native'
import { desktop, isDesktop } from '@/lib/desktop'
import { SOURCE_URL } from '@/ui/brand'
import { haptic } from '@/lib/haptics'
import { useFinePointer, useIsRoomy, useIsWide } from '@/lib/use-media'
import { useAgents } from '@/state/agents'
import { useAnywhere } from '@/state/anywhere'
import { secureHere } from '@/state/apps'
import { useChats } from '@/state/chats'
import { useAnySince } from '@/state/connection'
import { useNews, useSeeNews } from '@/state/news'
import { useKeepsProjects } from '@/state/projects'
import { useTakesOver } from '@/state/screen'
import { useKeepsAnySiteCards } from '@/state/vault'
import { useTalk } from '@/features/talk/talk'
import { useSpeech } from '@/features/voice/speech'
import { useOffering } from '@/features/notifications/notify'
import { useDark } from '@/features/settings/theme'
import { openGetApp } from '@/features/get-app/get-app-sheet'
import { paired as isPaired } from '@/features/get-app/where'
import { APP_STORE_LINKS, feedbackLink, type AppStore } from '@shared/native-app'
import { ASKS_SINCE } from '@shared/routine-approval.ts'
import { lastButton, newsToShow, quiet, replayable, settled, type News, type Where } from './decide'
import { addedAt, askable, keepAsked, onComputer, readAsked, settledIn, type Answer } from './rate'
import { RateAsk } from './rate-ask'
import { pictureOf, RELEASES } from './releases'
import { rateWords, whatsNewWords } from './words'

// What's new in Murmur: after an update to a release with something to say,
// the first time Murmur is opened and left quiet on Home, a sheet rises with
// a few slides, each one picture, a headline and a sentence. It's seen once
// per Murmur, not per device: closing it, any way at all, tells Murmur's
// server (server/news.ts). It never interrupts: not over the first run, a
// reply on its way, a call, or another sheet; and not at all when the server
// can't be asked. Settings › About › What's new shows it again.
//
// In Murmur's own app, news read to the end can turn into one quiet question:
// whether to rate Murmur (rate.ts says when, rate-ask.tsx is the screen).

/** Home has to have been quiet this long before anything rises over it. */
const QUIET_MS = 1200
/** How long the pictures may take to arrive before the sheet rises without them. */
const PICTURES_MS = 4000
/** How long the device's rating question may take to come up before the sheet closes anyway. */
const RATE_MS = 3500
const VERSION = __MURMUR_VERSION__

/** `replay`: shown again from Settings, so it's only the news. `asking`: the news has given way to the rating ask. `rating`: Rate Murmur was pressed. */
type Showing = { news: News | null; open: boolean; replay: boolean; asking: boolean; rating: boolean }
const useShowing = create<Showing>(() => ({ news: null, open: false, replay: false, asking: false, rating: false }))

/** The pictures, fetched and decoded, so the sheet rises whole. A picture that doesn't come leaves its box empty, never a jump. */
function decodePictures(news: News, dark: boolean, wide: boolean) {
  const all = news.slides.map((slide) => {
    const img = new Image()
    img.src = pictureOf(news.version, slide, dark, wide)
    return img.decode().catch(() => {})
  })
  return Promise.race([Promise.all(all), new Promise((r) => setTimeout(r, PICTURES_MS))])
}

/** Where this page is, as the news is filtered by it. */
function useWhere(): Where & { paired: boolean | undefined } {
  const anywhere = useAnywhere().data
  const agents = useAgents().data
  return {
    current: VERSION,
    native: isNative,
    platform: native?.platform,
    devices: anywhere?.available,
    projects: useKeepsProjects(),
    suggests: useAnySince(ASKS_SINCE),
    hands: useTakesOver(),
    cards: useKeepsAnySiteCards(),
    apps: agents && secureHere() && agents.some((a) => !a.isDefault),
    paired: isPaired(anywhere),
  }
}

let replaying = false

/** Settings' row: the newest release with something to show here, or null (then there's no row). */
export function useReplay() {
  const where = useWhere()
  const dark = useDark()
  const wide = useIsRoomy()
  const news = settled(where) ? replayable(RELEASES, where) : null
  return (
    news &&
    (() => {
      if (replaying || useShowing.getState().open) return
      replaying = true
      void decodePictures(news, dark, wide)
        .then(() => useShowing.setState({ news, open: true, replay: true, asking: false, rating: false }))
        .finally(() => {
          replaying = false
        })
    })
  )
}

/** Mounted once Murmur is in (not over the splash or the first run): rises when there's news and Home is quiet. */
export function WhatsNewHost() {
  const where = useWhere()
  const anywhere = useAnywhere().data
  const dark = useDark()
  const wide = useIsRoomy()
  const showing = useShowing()
  const { shape } = useLayout(showing.news)
  const ready = settled(where)
  const record = useNews({ enabled: ready })
  const seeNews = useSeeNews()
  const due = record.data && ready ? newsToShow(RELEASES, record.data, where) : null

  // A brand-new Murmur: it's all new, so the release it started on is marked seen, quietly.
  const fresh = record.data?.fresh
  useEffect(() => {
    if (fresh) void seeNews(VERSION)
  }, [fresh])

  // Rises once Home has been quiet a moment, with its pictures ready.
  const calm = useQuietHome()
  const asked = useRef(new Set<string>())
  const version = due?.version
  useEffect(() => {
    if (!due || !calm || !version || asked.current.has(version) || showing.open) return
    let live = true
    const t = setTimeout(() => {
      void decodePictures(due, dark, wide).then(() => {
        if (!live || useShowing.getState().open) return
        asked.current.add(version)
        useShowing.setState({ news: due, open: true, replay: false, asking: false, rating: false })
      })
    }, QUIET_MS)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [version, calm, dark, wide, showing.open])

  // Clear `showing.news` once the closing animation finishes so a later opening with fewer slides starts clean.
  useEffect(() => {
    if (showing.open || !showing.news) return
    const t = setTimeout(() => {
      if (!useShowing.getState().open) useShowing.setState({ news: null })
    }, 350)
    return () => clearTimeout(t)
  }, [showing.open, showing.news])

  const waiting = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => waiting.current?.(), [])
  const close = () => {
    waiting.current?.()
    const { news, asking } = useShowing.getState()
    useShowing.setState({ open: false })
    if (news && !asking) void seeNews(news.version)
  }

  // The news, read to the end in Murmur's own app: it may turn into the rating ask. Asked is asked, however it's
  // answered: closing it any way is "not now".
  const store: AppStore | undefined = native?.rate ? native.platform : undefined
  const added = addedAt(anywhere, native?.anywhere?.id)
  // On a computer there's no store: the ask is for a star on GitHub. The news only comes to a Murmur that was updated,
  // so whoever reads it to the end there has had it a while. In a phone's browser, nothing.
  const github = !isNative && onComputer(isDesktop)
  const done = () => {
    const { news, replay } = useShowing.getState()
    const now = Date.now()
    const due = askable(readAsked(), now) && (store ? settledIn(added, now) : github)
    if (!news || replay || !due) return close()
    void seeNews(news.version)
    keepAsked({ at: now, answer: 'later' })
    useShowing.setState({ asking: true })
  }
  const answer = (answer: Answer) => keepAsked({ at: Date.now(), answer })
  // Rate Murmur: the device's own question is put (or its store opens), and the sheet steps out of its way.
  const star = () => {
    answer('rate')
    window.open(SOURCE_URL, '_blank', 'noopener')
    close()
  }
  const rate = () => {
    if (useShowing.getState().rating || !native?.rate) return
    answer('rate')
    haptic('success')
    useShowing.setState({ rating: true })
    const t = setTimeout(close, RATE_MS)
    window.addEventListener('murmur:rate', close)
    waiting.current = () => {
      clearTimeout(t)
      window.removeEventListener('murmur:rate', close)
      waiting.current = undefined
    }
    native.rate()
  }

  if (!showing.news) return null
  return (
    <WhatsNewSheet
      news={showing.news}
      open={showing.open}
      paired={where.paired !== false}
      onClose={close}
      onDone={done}
      askTitle={store ? undefined : rateWords.starTitle}
      ask={
        showing.asking && (store || github) ? (
          <RateAsk
            store={store}
            feedback={feedbackLink({ murmur: VERSION, app: store ? native?.version : desktop?.version, platform: store })}
            rating={showing.rating}
            shape={shape}
            onRate={store ? rate : star}
            onLater={close}
            onFeedback={() => {
              answer('feedback')
              close()
            }}
          />
        ) : undefined
      }
      onGetApp={() => {
        close()
        openGetApp()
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

/**
 * How the news is laid out. Murmur as it is on a computer is a wide picture, so where there's room the sheet that
 * shows one is wider, and no taller for it.
 */
function useLayout(news: News | null) {
  const wide = useIsRoomy() && !!news?.slides.some((s) => s.wide)
  return wide ? { wide, card: 520, shape: 'aspect-[16/10]' } : { wide, card: 440, shape: 'aspect-[4/3]' }
}

function WhatsNewSheet({
  news,
  open,
  paired,
  onClose,
  onDone = onClose,
  onGetApp,
  ask,
  askTitle,
}: {
  news: News
  open: boolean
  /** A device has been added (or it isn't known): then there's no app to offer. */
  paired: boolean
  onClose: () => void
  /** The last slide's Done: the news was read to the end. Closes it, unless something follows. */
  onDone?: () => void
  onGetApp: () => void
  /** What the news gives way to once it's done (the rating ask), in the same sheet. */
  ask?: ReactNode
  /** The sheet's name while it asks, for a screen reader, when it isn't for a rating. */
  askTitle?: string
}) {
  const reduce = useReducedMotion()
  const fine = useFinePointer()
  const dark = useDark()
  const { wide, card, shape } = useLayout(news)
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
  /** The news as it stood when it was done: what follows keeps its height, so the sheet doesn't move. */
  const body = useRef<HTMLDivElement>(null)
  const held = useRef(0)
  const next = () => {
    if (safeIndex < count - 1) return go(safeIndex + 1)
    held.current = body.current ? parseFloat(getComputedStyle(body.current).height) : 0
    onDone()
  }

  // Arrow keys, while it's open (Escape is the sheet's own).
  useEffect(() => {
    if (!open || ask) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') go(safeIndex + 1)
      else if (e.key === 'ArrowLeft') go(safeIndex - 1)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, ask, safeIndex, count])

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
  const button = lastButton(slide, { last: safeIndex === count - 1, paired, native: isNative })

  if (ask)
    return (
      <Sheet open={open} onOpenChange={(next) => !next && onClose()} title={askTitle ?? rateWords.title} hideTitle width={card}>
        <div className="flex flex-col" style={{ minHeight: held.current || undefined }}>
          {ask}
        </div>
      </Sheet>
    )

  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()} title={whatsNewWords.title} width={card}>
      <div ref={body}>
        {/* To the sheet's edges, so a slide passes out of sight there, not short of them. */}
        <div className="-mr-(--sheet-r) -ml-(--sheet-l) overflow-hidden" aria-roledescription="carousel">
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
                  className={cn('relative w-full overflow-hidden rounded-xl bg-fill-1 ring-[0.5px] ring-line ring-inset', shape)}
                  onClick={onTap}
                >
                  <img
                    src={pictureOf(news.version, s, dark, wide)}
                    alt={(wide && s.wide) || s.alt}
                    draggable={false}
                    decoding="async"
                    className="pointer-events-none absolute inset-0 size-full object-cover"
                  />
                </div>
                <h2 className="mt-6 text-title font-semibold tracking-[-0.02em] text-balance">{s.title}</h2>
                <p className={cn('mx-auto mt-1.5 text-subhead text-balance text-ink-2', !wide && 'max-w-80')}>{s.body}</p>
                {s.action === 'get-app' && (
                  <div className="mt-2 flex justify-center gap-5 text-subhead font-medium text-accent">
                    {(['ios', 'android'] as const).map((store) => (
                      <a
                        key={store}
                        href={APP_STORE_LINKS[store]}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="touch-target relative inline-flex items-center gap-0.5 hover:underline"
                      >
                        {store === 'ios' ? 'App Store' : 'Google Play'}
                        <ArrowUpRight size={14} aria-hidden />
                      </a>
                    ))}
                  </div>
                )}
              </section>
            ))}
          </motion.div>
        </div>

        {/* Where you are, and (with a pointer) the way back and on. */}
        <div className="mt-5 flex min-h-4 items-center justify-center gap-1">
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
      </div>
    </Sheet>
  )
}
