import { AnimatePresence, MotionConfig, motion } from 'motion/react'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { Link, useLocation } from 'wouter'
import { ChevronRight, Plus, Settings, X } from 'lucide-react'
import { Button } from '@/ui/button'
import { BarFade, PageTop } from '@/ui/bar'
import { GlassButton } from '@/ui/glass'
import { Orb } from '@/ui/orb'
import { ByUmbrel, MurmurWordmark } from '@/ui/brand'
import { useAgents } from '@/state/agents'
import { useGroupSummaries } from '@/state/groups'
import { useAway } from '@/state/reach'
import { useAwayWords } from '@/features/connection/away-words'
import { useIsWide } from '@/lib/use-media'
import { arrivedBy } from '@/lib/transitions'
import { markPlace, pageTop, putBack, watchPosition } from '@/lib/restore'
import { cn } from '@/lib/cn'
import { useAgentActions } from '@/features/home/actions'
import { NewMenu } from '@/features/home/new-menu'
import { NewChatButton } from '@/features/home/new-chat'
import { NeedsYou, Roster } from '@/features/home/roster'
import { Suggestion } from '@/features/home/suggestion'
import { SectionTitle } from '@/features/home/section-title'
import { SoloChats, useSoloAgent, useSoloChatsArrived } from '@/features/home/solo'
import { SearchField } from '@/features/search/search-field'
import { SearchResults, resultHref, useFound, useResultKeys } from '@/features/search/search-results'
import { focusSearch, registerSearch } from '@/features/commands/shortcuts'
import { useKeyboardInset } from '@/features/chat/use-keyboard-inset'
import { searchActions, useChatSearch, useSearchStore } from '@/state/search'
import { InstallTip, useInstallTip } from '@/features/home/install-tip'
import { Rail } from '@/ui/rail'
import { WindowControlsGap } from '@/ui/titlebar'
import { AppBanner } from '@/features/get-app/offers'

// Home: everyone you can talk to. Phones get a full screen with a large
// title; wide screens keep the list in the sidebar and show a calm prompt.
//
// One grid line per surface. Phone: 20px. The lockup, the shelves' names, the
// cards and every row's words start there. What floats over the page (the two
// buttons at the top, the bar at the foot) is round, and stands 16px in from
// the screen's edges. Sidebar: containers (field, row highlights) at 8px,
// content (lockup, Buddies, footer) at 24px.
//
// On a phone nothing is a bar. Settings and "+" float at the top and Search
// and New chat at the foot, under the thumb, each a lifted thing of its own;
// the page runs on under them to the screen's edges and dissolves into the
// background as it gets there (no blur), so a row passing under a button is
// never legible beneath it or beside it, and never runs into the clock. The
// top is every screen's (src/ui/bar.tsx): the same row, the same dissolve,
// and Settings standing exactly where every other screen's way back does.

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
    const stop = putBack(document.documentElement, pageTop('/'))
    const unwatch = watchPosition(window, () => markPlace('/', { top: scrollY }))
    return () => {
      stop?.()
      unwatch()
    }
  }, [])
  const [, navigate] = useLocation()
  const actions = useAgentActions()
  const input = useRef<HTMLInputElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const { active, text } = useSearchStore()
  const search = useChatSearch(active ? text : '')
  const installTip = useInstallTip()
  const solo = useSoloAgent()
  // The list is in: everyone, or the one agent's chats, and whether there are groups (which decides
  // which of the two this is, and what the card under it suggests). Once it has been, it stays said.
  const everyone = !useAgents().isPending
  const chats = useSoloChatsArrived()
  const groups = !useGroupSummaries().isPending
  const arrived = useRef(false)
  if ((solo ? chats : everyone) && groups) arrived.current = true
  const listed = arrived.current
  // Whether it had to be waited for: then what was kept back fades in, and otherwise it's simply there.
  const waited = useRef(!listed)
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
      close()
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
      close()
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
      className={cn(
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
            className="pointer-events-none relative z-20 h-[calc(env(safe-area-inset-top)+var(--row))] [--row:3.5rem] desktop:[--row:var(--titlebar-h)] rail:[--row:2.25rem]"
            initial={returning ? { opacity: 0 } : false}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
            transition={{ duration: 0.24, ease: 'easeOut' }}
          >
            {/* The bar spans the screen, as every screen's does short of the sidebar's width, though the
                column under it is no wider than a phone's on a tablet: Settings stands 16px in from the
                screen's edge, where the way back will be on the screen it opens. So it's placed by the
                screen and not by the column (fixed: what the window is wide, less any scrollbar). */}
            <div className="fixed inset-x-0 top-0 safe-top safe-x">
              {/* What the page dissolves into, as under every screen's buttons. At rest: whole down to just
                  under them, then gone over the next 16px, which is where the lockup rests (10px under the
                  row), so it can't be seen. Once the page has scrolled: whole to the foot of the row and gone
                  over the next 40px, so no row is left half read beside a button or under one. */}
              <BarFade
                deepens
                className="inset-x-0 -z-10 [--foot:calc(env(safe-area-inset-top)+var(--row))] [--run:1rem] [--whole:calc(var(--foot)-0.375rem)]"
              />
              {/* The buttons are 44px in a 56px row, 16px in from each side: where every screen's way back stands. */}
              <div className="flex h-(--row) items-center justify-between px-4">
                <div className="flex items-center">
                  <WindowControlsGap side="start" />
                  <Rail foot>
                    <GlassButton label="Settings" className="pointer-events-auto" onClick={() => navigate('/settings')}>
                      <Settings size={20} strokeWidth={1.85} aria-hidden />
                    </GlassButton>
                  </Rail>
                </div>
                <div className="flex items-center">
                  <Rail>
                    <NewMenu
                      variant="glass"
                      className="pointer-events-auto"
                      onNewAgent={actions.newAgent}
                      onNewGroup={actions.newGroup}
                    />
                  </Rail>
                  <WindowControlsGap side="end" />
                </div>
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
            onScroll={(e) => (resultsAt = e.currentTarget.scrollTop)}
            // (A result lit from the keyboard is brought into view clear of the bar at the foot.)
            className="absolute inset-0 scroll-pt-4 scroll-pb-[calc(var(--foot)+1.5rem)] overflow-y-auto overscroll-contain pt-[calc(env(safe-area-inset-top)+0.75rem)] pb-[calc(var(--foot)+1.5rem)] safe-x desktop:pt-(--titlebar-h)"
          >
            <SearchResults search={search} text={text} density="roomy" activeIndex={keys.active} className="animate-fade" />
          </div>
          {/* They dissolve into the status bar as the page does. */}
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 z-10 h-[calc(env(safe-area-inset-top)+0.75rem)] bg-[linear-gradient(to_bottom,var(--bg)_env(safe-area-inset-top,0px),transparent)] desktop:h-(--titlebar-h)"
          />
        </>
      ) : (
        <>
          {/* In a phone's browser: Murmur's own app, one tap from its store (features/get-app). */}
          <AppBanner />

          {/* Back from search, the title settles in. */}
          <motion.div
            className="px-5 pt-2.5 pb-4"
            initial={returning ? { opacity: 0, y: -10 } : false}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: 'spring', duration: 0.38, bounce: 0 }}
          >
            {/* The lockup is the large title. */}
            <h1 className="flex">
              <MurmurWordmark size={31} />
            </h1>
          </motion.div>

          <div className={cn(returning && 'animate-fade')}>
            <InstallTip kind={installTip} />
            <NeedsYou density="roomy" title={<SectionTitle>Needs you</SectionTitle>} />
            {/* One agent: its chats, right here. More: everyone you can talk to. Either
                settles in when the other gives way (a second agent arriving, say). */}
            {/* (One at a time, so there's nobody beside it to tell that it's leaving: `presenceAffectsLayout`
                would only have the list inside, every row's wrapper with it, render whenever Home does.) */}
            <AnimatePresence mode="popLayout" initial={false} presenceAffectsLayout={false}>
              <motion.div
                key={solo ? 'solo' : 'roster'}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, transition: { duration: 0.14 } }}
                transition={{ type: 'spring', duration: 0.5, bounce: 0, delay: 0.06 }}
              >
                {solo ? (
                  <SoloChats agent={solo} />
                ) : (
                  <>
                    {/* Everyone you can talk to, as a gallery, one tap off the list. */}
                    <div className="flex items-baseline justify-between px-5">
                      <SectionTitle>Chats</SectionTitle>
                      <Link
                        href="/agents"
                        className="pressable -mr-2 -mb-1 flex h-9 items-center gap-0.5 rounded-full pr-1 pl-2.5 text-footnote font-medium text-accent hover:bg-fill-1"
                      >
                        All agents
                        <ChevronRight size={16} strokeWidth={2.25} aria-hidden />
                      </Link>
                    </div>
                    <Roster
                      density="roomy"
                      onEdit={actions.edit}
                      onDelete={actions.remove}
                      onRenameGroup={actions.renameGroup}
                      onDeleteGroup={actions.removeGroup}
                      sections={actions.sections}
                    />
                  </>
                )}
              </motion.div>
            </AnimatePresence>
            {/* What comes after the list waits for the list: put under its skeleton, the card and the footer
                would be on screen for a moment and then thrown down the page as the chats landed. */}
            {listed && (
              <div className={cn(waited.current && 'animate-fade')}>
                {/* One nudge at a time. */}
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
              </div>
            )}
          </div>
        </>
      )}

      {/* The foot: Search and New chat, under the thumb. One element throughout: it's fixed to the foot of the
          page, and while searching it's the foot of the screen itself, which ends where the keyboard begins. */}
      <div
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
        <div className="flex items-center gap-2 px-4 pb-[max(env(safe-area-inset-bottom)+0.5rem,0.75rem)] keyboard:pb-2">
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
                transition={{ type: 'spring', duration: 0.32, bounce: 0.15 }}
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

/** ⌘K / Ctrl+K (or "/" when not typing) begins a search, as it jumps to the sidebar's on a wide screen. */
function useFocusShortcut(ref: React.RefObject<HTMLInputElement | null>, begin: () => void) {
  const start = useRef(begin)
  start.current = begin
  useEffect(() => {
    const unregister = registerSearch(() => {
      start.current()
      ref.current?.focus()
      ref.current?.select()
    })
    const onKey = (e: globalThis.KeyboardEvent) => {
      const typing =
        e.target instanceof HTMLElement &&
        (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))
      if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') || (e.key === '/' && !typing)) {
        e.preventDefault()
        focusSearch()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      unregister()
      window.removeEventListener('keydown', onKey)
    }
  }, [ref])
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
          <Orb hue={hue} size={112} seed="home" state={away ? 'offline' : 'idle'} />
        </span>
      </div>
      <h1 className="mt-9 text-title font-semibold tracking-[-0.02em] text-balance">
        {words?.[0] ?? 'Pick an agent to start chatting'}
      </h1>
      <p className="mt-1.5 max-w-80 text-balance text-subhead text-ink-2">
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
