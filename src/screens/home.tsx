import { AnimatePresence, MotionConfig, motion } from 'motion/react'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { useLocation } from 'wouter'
import { Plus, Settings, X } from 'lucide-react'
import { Button } from '@/ui/button'
import { BarFade, PageTop } from '@/ui/bar'
import { GlassButton } from '@/ui/glass'
import { Buddy } from '@/ui/buddy'
import { ByUmbrel, MurmurWordmark } from '@/ui/brand'
import { useAgents } from '@/state/agents'
import { useAway } from '@/state/reach'
import { useAwayWords } from '@/features/connection/away-words'
import { isBack } from '@/lib/use-escape'
import { useIsWide, usePrefersReducedMotion } from '@/lib/use-media'
import { arrivedBy } from '@/lib/transitions'
import { pageTop, watchPage } from '@/lib/restore'
import { cn } from '@/lib/cn'
import { useAgentActions } from '@/features/home/actions'
import { NewChatButton } from '@/features/home/new-chat'
import { Suggestion } from '@/features/home/suggestion'
import { useHome, useSoloAgent } from '@/features/home/selection'
import { HomeList } from '@/features/home/home-list'
import { useFocusShortcut } from '@/features/home/focus-shortcut'
import { SearchField } from '@/features/search/search-field'
import { SearchResults, resultHref, useFound, useResultKeys } from '@/features/search/search-results'
import { useKeyboardInset } from '@/features/chat/use-keyboard-inset'
import { searchActions, useChatSearch, useSearchStore } from '@/state/search'
import { InstallTip, useInstallTip } from '@/features/home/install-tip'
import { Rail } from '@/ui/rail'
import { WindowControlsGap } from '@/ui/titlebar'
import { HomeBanner } from '@/features/get-app/offers'

export function HomeScreen() {
  const wide = useIsWide()
  return <MotionConfig reducedMotion="user">{wide ? <WideEmpty /> : <PhoneHome />}</MotionConfig>
}

// The page dissolving behind the bar at the foot. The stops are measured from the layer's top, which is 56px
// above the capsule: clear there, nearly the background by the capsule's top edge, all of it by its middle.
const FOOT_FADE =
  'linear-gradient(to bottom, transparent, color-mix(in srgb, var(--bg) 20%, transparent) 1.25rem, color-mix(in srgb, var(--bg) 62%, transparent) 2.5rem, color-mix(in srgb, var(--bg) 90%, transparent) 3.5rem, var(--bg) 4.75rem)'

/** Where the results were scrolled to, for coming back to them from a chat one of them opened. */
let resultsAt = 0
/**
 * Where Home was when the search began: it's there again afterwards. Kept out here with the results' place,
 * so it's still known after a result has been opened and come back from (Home is a new one by then).
 */
let leftAt = 0

function PhoneHome() {
  useLayoutEffect(() => {
    if (location.pathname !== '/') return
    return watchPage(document.documentElement, '/', pageTop('/'))
  }, [])
  const [, navigate] = useLocation()
  const actions = useAgentActions()
  const input = useRef<HTMLInputElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const { active, text } = useSearchStore()
  const search = useChatSearch(active ? text : '')
  const installTip = useInstallTip()
  const home = useHome()
  const solo = home.picked
  const calm = usePrefersReducedMotion()
  // Home settles back in after a search, not on every visit.
  const [returning, setReturning] = useState(false)
  // With a keyboard, ↓ and ↑ walk the results from the field and Return opens the lit one, as in the sidebar.
  const keys = useResultKeys(useFound(search, active ? text : '').results, (r) => navigate(resultHref(r)))

  // A search begins when the field is pressed, typed into, or reached by ⌘K or "/". Not when Tab merely lands
  // on it: that's on the way to New chat, which comes after it.
  const startSearch = () => {
    if (useSearchStore.getState().active) return
    leftAt = window.scrollY
    resultsAt = 0
    searchActions.open()
  }
  useFocusShortcut(input, startSearch)
  // Focus goes back to the field, so a keyboard is never left on nothing, and the search stays closed until
  // the field is used again. Closed by a finger, it's let go instead: the keyboard leaves with the search.
  const close = (by?: 'touch') => {
    if (by === 'touch') input.current?.blur()
    else input.current?.focus({ preventScroll: true })
    setReturning(true)
    searchActions.close()
  }
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!active) {
      if (e.key === 'Enter') startSearch()
      return
    }
    if (e.key === 'Escape') {
      // (Ours: nothing behind it should hear this one too.)
      e.preventDefault()
      close(isBack(e) ? 'touch' : undefined)
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || (e.key === 'Enter' && keys.active >= 0)) {
      keys.onKeyDown(e)
      return
    }
    // With no result lit, the keyboard's Search key just tucks the keyboard away to show them.
    if (e.key === 'Enter') input.current?.blur()
  }
  // Whether the ✕ was pressed by a finger.
  const touched = useRef(false)
  // Escape is the way out wherever focus is (the keyboard's Search key took it off the field).
  useEffect(() => {
    if (!active) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      // A menu or a sheet over the results takes it first.
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return
      e.preventDefault()
      close(isBack(e) ? 'touch' : undefined)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active])

  // The results scroll inside the screen (below), so the page's own scroll can't be what brings them back.
  useLayoutEffect(() => {
    if (active && arrivedBy() === 'pop' && results.current) results.current.scrollTop = resultsAt
    // Only on arriving: a search begun here starts at the top.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // New results start at their top.
  const shown = useRef(search.query)
  useEffect(() => {
    if (shown.current === search.query) return
    shown.current = search.query
    results.current?.scrollTo({ top: 0 })
  }, [search.query])
  useLayoutEffect(() => {
    if (!active && returning) window.scrollTo(0, leftAt)
  }, [active, returning])

  return (
    // Tablets keep a phone-width column rather than stretching rows edge to edge.
    <div
      data-phone-home=""
      style={solo ? ({ '--hue': solo.hue } as CSSProperties) : undefined}
      className={cn(
        solo && 'hue-scope',
        'relative mx-auto max-w-[40rem] bg-bg safe-x',
        // The bar's share of the foot of the screen: the room under it, and itself.
        '[--foot:calc(max(env(safe-area-inset-bottom)+0.5rem,0.75rem)+3.25rem)] keyboard:[--foot:3.75rem]',
        active
          ? // While searching, the screen is what's left above the keyboard, as a chat is, and the results scroll
            // inside it: a page no taller than that can't be scrolled out from under the field (use-keyboard-inset.ts).
            'h-dvh overflow-hidden keyboard:h-[calc(100dvh-var(--keyboard))]'
          : // The last row and the signature clear the bar.
            'min-h-dvh pb-[calc(var(--foot)+1.25rem)]',
      )}
    >
      {active && <OnTheKeyboard />}
      {/* The screen's heading while the lockup is away. */}
      {active && <h1 className="sr-only">Search</h1>}
      {/* Where the page begins, for the dissolve to know when it has left its top (src/ui/bar.tsx). */}
      <PageTop />
      <AnimatePresence initial={false}>
        {!active && (
          // Nothing to press but the buttons: a touch between them goes to the page under it.
          // (Opacity only, coming and going: on an iPhone that folds its buttons are fixed to the side of the
          // screen, and a box that moves holds what's fixed inside it.)
          // (--row is the row's height, every screen's: the desktop app's is its title bar's, and with the
          // buttons at the side of a folding iPhone and nothing left in it, it's shorter.)
          <motion.header
            key="top"
            // In the column it only holds the row's place: the bar itself is the screen's (below).
            className="pointer-events-none relative z-20 h-[calc(var(--bar-top)+var(--row))] [--row:3.25rem] desktop:[--row:var(--titlebar-h)] rail:[--row:2.25rem]"
            initial={returning ? { opacity: 0 } : false}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
            transition={{ duration: calm ? 0.12 : 0.24, ease: 'easeOut' }}
          >
            <div className="fixed inset-x-0 top-0 pt-(--bar-top) safe-x">
              <BarFade
                deepens
                className="inset-x-0 -z-10 [--foot:calc(var(--bar-top)+var(--row))] [--run:1rem] [--whole:calc(var(--foot)-0.375rem)]"
              />
              <div className="mx-auto flex h-(--row) max-w-[40rem] items-center justify-between ps-5 pe-4">
                <WindowControlsGap side="start" />
                <h1 className="flex flex-1"><MurmurWordmark size={28} /></h1>
                <Rail foot>
                  <GlassButton label="Settings" className="pointer-events-auto" onClick={() => navigate('/settings')}>
                    <Settings size={20} strokeWidth={1.85} aria-hidden />
                  </GlassButton>
                </Rail>
                <WindowControlsGap side="end" />
              </div>
            </div>
          </motion.header>
        )}
      </AnimatePresence>

      {active ? (
        <>
          {/* Results take the screen from the top down, and run on under the bar at the foot. */}
          <div
            ref={results}
            data-over=""
            onScroll={(e) => (resultsAt = e.currentTarget.scrollTop)}
            // (A result lit from the keyboard is brought into view clear of the bar at the foot.)
            className="absolute inset-0 scroll-pt-4 scroll-pb-[calc(var(--foot)+1.5rem)] overflow-y-auto overscroll-contain pt-[calc(var(--bar-top)+0.75rem)] pb-[calc(var(--foot)+1.5rem)] safe-x desktop:pt-(--titlebar-h)"
          >
            <SearchResults search={search} text={text} density="roomy" activeIndex={keys.active} className="animate-fade" />
          </div>
          {/* They dissolve into the status bar as the page does. */}
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 z-10 h-[calc(var(--bar-top)+0.75rem)] bg-[linear-gradient(to_bottom,var(--bg)_var(--bar-top),transparent)] desktop:h-(--titlebar-h)"
          />
        </>
      ) : (
        <>
          {/* A newer Murmur in the Umbrel's App Store, else in a phone's browser Murmur's own app (features/get-app). */}
          <HomeBanner />

          <div
            className={cn('isolate', returning && 'animate-fade')}
            onFocusCapture={({ target }) => {
              const page = target.closest('[data-phone-home]')
              if (!page || !target.matches(':focus-visible')) return
              const bounds = target.getBoundingClientRect()
              const top = page.querySelector('header')?.clientHeight ?? 56
              const bottom = page.querySelector('[data-home-foot]')?.getBoundingClientRect().top ?? innerHeight
              if (bounds.top < top) window.scrollBy(0, bounds.top - top - 12)
              else if (bounds.bottom > bottom) window.scrollBy(0, bounds.bottom - bottom + 12)
            }}
          >
            <InstallTip kind={installTip} />
            <HomeList home={home} actions={actions}>
              {!installTip && (
                <Suggestion
                  density="roomy"
                  onNewAgent={actions.newAgent}
                  onNewGroup={actions.newGroup}
                  onNewSection={() => actions.sections.create()}
                />
              )}
              <footer className="flex justify-center px-5 pt-12 pb-2">
                <ByUmbrel />
              </footer>
            </HomeList>
          </div>
        </>
      )}

      {/* The foot: Search and New chat, under the thumb. One element throughout: it's fixed to the foot of the
          page, and while searching it's the foot of the screen itself, which ends where the keyboard begins. */}
      <div data-home-foot=""
        className={cn(
          // The page's own box either way: its column, in from the device's sides as far as the page is.
          'pointer-events-none inset-x-0 bottom-0 z-30 safe-x',
          active ? 'absolute' : 'fixed mx-auto max-w-[40rem]',
          // The accent's home: with one agent it's theirs.
          solo && 'hue-scope',
        )}
        style={solo ? ({ '--hue': solo.hue } as CSSProperties) : undefined}
      >
        {/* (Over the column only: a device's own side, and the buttons standing there, stay clear of it.) */}
        <div
          aria-hidden
          className="absolute bottom-0 -z-10 h-[calc(var(--foot)+3.5rem)] inset-x-safe"
          style={{ backgroundImage: FOOT_FADE }}
        />
        <div className="flex items-center gap-2.5 px-4 pb-[max(env(safe-area-inset-bottom)+0.5rem,0.75rem)] keyboard:pb-2">
          {/* One field throughout: the capsule is the field, so a tap is all it takes, and focus and the
              keyboard never drop on the way into a search. (The press begins it, before focus arrives; the
              click is for what presses without a pointer.) Focused and not searching, which only a keyboard
              does, the capsule wears the app's focus ring: the glass has none of its own. */}
          <SearchField
            ref={input}
            look="glass"
            placeholder="Search"
            aria-label="Search chats"
            className={cn(
              'pointer-events-auto rounded-full',
              !active && 'has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-accent',
            )}
            value={text}
            onValueChange={(value) => {
              startSearch()
              searchActions.set(value)
            }}
            onMouseDown={startSearch}
            onClick={startSearch}
            onKeyDown={onKeyDown}
            busy={active && search.searching}
          />
          {/* While searching, New chat gives way to the way out: the same size, in the same place. */}
          <span className="pointer-events-auto relative size-13 flex-none">
            <AnimatePresence initial={false}>
              <motion.span
                key={active ? 'close' : 'new'}
                className="absolute inset-0"
                initial={{ opacity: 0, scale: 0.8 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.8, transition: { duration: 0.12 } }}
                transition={calm ? { duration: 0.12 } : { type: 'spring', duration: 0.32, bounce: 0.15 }}
              >
                {active ? (
                  <GlassButton
                    size="lg"
                    label="Close search"
                    onClick={() => {
                      close(touched.current ? 'touch' : undefined)
                      touched.current = false
                    }}
                    // Keep focus in the field until the tap lands: letting the keyboard go first would move the button.
                    onPointerDown={(e) => {
                      e.preventDefault()
                      touched.current = e.pointerType === 'touch'
                    }}
                  >
                    <X size={22} strokeWidth={1.9} aria-hidden />
                  </GlassButton>
                ) : (
                  <NewChatButton solo={solo} />
                )}
              </motion.span>
            </AnimatePresence>
          </span>
        </div>
      </div>
      {actions.sheets}
    </div>
  )
}

/**
 * While searching, the screen ends where the keyboard begins and the bar at its foot rides on it. Only then: the
 * rest of the time Home is a page that scrolls, and the keyboard's arrival mustn't send it back to its top
 * (use-keyboard-inset.ts does, for screens that are one screen tall).
 */
function OnTheKeyboard() {
  useKeyboardInset()
  return null
}

function WideEmpty() {
  const actions = useAgentActions()
  const { data: agents } = useAgents()
  const [, navigate] = useLocation()
  // With one agent there's no one to pick: the pane is a new chat with it,
  // its other chats folded open beside it in the sidebar.
  const solo = useSoloAgent()
  useEffect(() => {
    if (solo) navigate(`/chat/${solo.id}/new`, { replace: true })
  }, [solo, navigate])
  const hue = agents?.find((a) => a.isDefault)?.hue ?? 278
  // Nobody to pick while they're out of reach: it says so here for as long as it lasts.
  const away = useAway()
  const words = useAwayWords(away)
  if (solo) return null
  return (
    <div
      className="hue-scope flex h-full flex-col items-center justify-center safe-px-8 pb-[8vh] text-center"
      style={{ '--hue': hue } as CSSProperties}
    >
      <div className="relative grid place-items-center">
        <span
          aria-hidden
          className="pointer-events-none absolute -inset-16 rounded-full bg-[radial-gradient(closest-side,var(--accent-soft),transparent)]"
        />
        <span>
          <Buddy hue={hue} size={112} seed="home" state={away ? 'offline' : 'idle'} />
        </span>
      </div>
      <h1 className="mt-9 text-title font-semibold tracking-[-0.02em] text-balance">
        {words?.[0] ?? 'Pick an agent to start chatting'}
      </h1>
      <p className="mt-1.5 max-w-80 text-balance wrap-anywhere text-subhead text-ink-2">
        {words?.[1] ?? 'Or make a new one for something you do often.'}
      </p>
      {!away && (
        <Button variant="secondary" className="mt-7" onClick={actions.newAgent}>
          <Plus size={18} strokeWidth={2} className="-ml-1" />
          New agent
        </Button>
      )}
      {actions.sheets}
    </div>
  )
}
