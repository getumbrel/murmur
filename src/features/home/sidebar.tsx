import { MotionConfig, motion } from 'motion/react'
import { useEffect, useRef, type KeyboardEvent } from 'react'
import { Link, useLocation, useRoute } from 'wouter'
import { Settings } from 'lucide-react'
import { AgentsIcon } from '@/ui/icons'
import { IconButton } from '@/ui/button'
import { ByUmbrel, MurmurVersion, MurmurWordmark } from '@/ui/brand'
import { cn } from '@/lib/cn'
import { SearchField } from '@/features/search/search-field'
import { SearchResults, resultHref, useFound, useResultKeys } from '@/features/search/search-results'
import { searchActions, useChatSearch, useSearchStore } from '@/state/search'
import { focusSearch, registerSearch } from '@/features/commands/shortcuts'
import { WindowControlsGap } from '@/ui/titlebar'
import { PocketCard } from '@/features/get-app/offers'
import { useAgentActions } from './actions'
import { NewMenu } from './new-menu'
import { NeedsYou, Roster } from './roster'
import { SectionTitle } from './section-title'
import { useSoloAgent } from './solo'
import { Suggestion } from './suggestion'

// The sidebar: everyone you can talk to, beside the conversation on wide
// screens. One grid line: containers (field, row highlights) at 8px, content
// (lockup, Buddies, footer) at 24px.

/** The list of agents beside the conversation on wide screens. */
export function Sidebar() {
  const [, navigate] = useLocation()
  const [, chat] = useRoute('/chat/:agent/:chat?')
  const [, agentPage] = useRoute('/agent/:agent')
  const [, chatsPage] = useRoute('/chats/:agent')
  const [, group] = useRoute('/group/:group')
  const [inSettings] = useRoute('/settings/:section?')
  const [inAgents] = useRoute('/agents')
  const actions = useAgentActions()
  const input = useRef<HTMLInputElement>(null)
  const { text } = useSearchStore()
  const search = useChatSearch(text)
  // (What the list shows: the chats found, or the ones found by name here while the search can't be asked.)
  const keys = useResultKeys(useFound(search, text).results, (r) => navigate(resultHref(r)))
  const searching = text.trim().length > 0
  const solo = useSoloAgent()
  const list = useRef<HTMLDivElement>(null)
  useFocusShortcut(input)
  useEdgeFade(list)

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      if (text) searchActions.set('')
      else input.current?.blur()
      return
    }
    keys.onKeyDown(e)
  }

  return (
    <MotionConfig reducedMotion="user">
      {/* As wide as ever, and clear of a side that isn't the page's (a phone on its side, a folded one's buttons),
          and of a tablet's status bar, which the pane's own bars already mind. */}
      <aside data-sidebar="" className="box-content flex h-[calc(100dvh-env(safe-area-inset-top))] w-[308px] flex-none flex-col bg-bg safe-top safe-x">
        {/* Gear before plus, as on the phone, so + is always the trailing control.
            The plus's glyph ends where the rows' times do (8px container + 10px row inset). */}
        {/* On a Mac the traffic lights come first, and the lockup follows them. */}
        <div className="flex h-14 flex-none items-center gap-0.5 pr-2 pl-6 desktop:h-(--titlebar-h) mac:pl-3">
          <WindowControlsGap side="start" flexGap={2} />
          <h1 className="flex flex-1">
            <MurmurWordmark size={24} />
          </h1>
          <IconButton
            size="sm"
            label="Settings"
            onClick={() => navigate('/settings')}
            className={cn(inSettings && 'bg-fill-2 text-ink')}
          >
            <Settings size={18} strokeWidth={1.85} />
          </IconButton>
          <NewMenu size="sm" variant="plain" onNewAgent={actions.newAgent} onNewGroup={actions.newGroup} />
        </div>
        <div className="flex-none px-2 pb-2">
          <SearchField
            ref={input}
            size="sm"
            value={text}
            onValueChange={searchActions.set}
            onKeyDown={onKeyDown}
            busy={search.searching}
          />
        </div>
        {/* With one agent, its chats fill this down to the foot (features/home/nested-chats.tsx). */}
        <motion.div
          ref={list}
          layoutScroll
          data-sidebar-list=""
          className="min-h-0 flex-1 overflow-y-auto pt-1 pb-4"
          style={{ maskImage: EDGE_FADE }}
        >
          {searching ? (
            <SearchResults
              key="results"
              search={search}
              text={text}
              density="compact"
              activeIndex={keys.active}
              selectedChatId={chat?.chat}
              className="animate-fade"
            />
          ) : (
            <div key="roster" className="animate-fade">
              {/* A gallery of one is no way to anywhere. */}
              {!solo && <AllAgentsLink active={inAgents} />}
              <NeedsYou
                density="compact"
                openChatId={chat?.chat}
                title={
                  <SectionTitle className="px-4" compact>
                    Needs you
                  </SectionTitle>
                }
              />
              <Roster
                density="compact"
                selectedId={group ? `group:${group.group}` : (chat?.agent ?? agentPage?.agent ?? chatsPage?.agent)}
                openChatId={chat?.chat}
                onEdit={actions.edit}
                onDelete={actions.remove}
                onRenameGroup={actions.renameGroup}
                onDeleteGroup={actions.removeGroup}
                sections={actions.sections}
              />
              {/* The empty main pane already offers this; beside a conversation it's the only nudge. */}
              {(chat || group) && (
                <Suggestion
                  density="compact"
                  onNewAgent={actions.newAgent}
                  onNewGroup={actions.newGroup}
                  onNewSection={() => actions.sections.create()}
                />
              )}
            </div>
          )}
        </motion.div>
        {/* Murmur's own app, offered until a device has been added (features/get-app). */}
        <PocketCard />
        {/* Signed, quietly, at the foot of the list, with the version across from it. */}
        <footer className="flex flex-none items-baseline justify-between gap-3 px-6 pt-2 pb-4">
          <ByUmbrel />
          <MurmurVersion />
        </footer>
        {actions.sheets}
      </aside>
    </MotionConfig>
  )
}

/** The sidebar's way to the gallery of agents: a quiet nav row above the list. */
function AllAgentsLink({ active }: { active: boolean }) {
  return (
    <div className="px-2 pb-2">
      <Link
        href="/agents"
        aria-current={active ? 'page' : undefined}
        className={cn(
          'flex h-11 items-center gap-3 rounded-lg px-2.5 text-subhead text-ink select-none',
          'transition-colors duration-150 active:bg-fill-2',
          // Open, it's lit the way an open agent or chat is below it (in Murmur's own colour: it's nobody's).
          active ? 'bg-accent-soft font-medium' : 'hover:bg-fill-1',
        )}
      >
        {/* Centred on the Buddies' 40px column. */}
        <span className="grid w-10 flex-none place-items-center">
          <AgentsIcon size={21} />
        </span>
        All agents
      </Link>
    </div>
  )
}

/** ⌘K / Ctrl+K (or "/" when not typing) jumps to search. */
function useFocusShortcut(ref: React.RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    const unregister = registerSearch(() => {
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

// Where the sidebar's list runs on past an edge, that edge fades, as the quotes
// above the message box do (features/chat/quote.tsx): a row or the tip under the
// foot is on its way, not cut off by it. As deep as it's scrolled, up to 24px.
const EDGE_FADE =
  'linear-gradient(to bottom, transparent, #000 var(--fade-top, 0px), #000 calc(100% - var(--fade-bottom, 0px)), transparent)'

function useEdgeFade(ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const fade = () => {
      const below = el.scrollHeight - el.clientHeight - el.scrollTop
      el.style.setProperty('--fade-top', `${Math.min(Math.max(el.scrollTop, 0), 24)}px`)
      el.style.setProperty('--fade-bottom', `${Math.min(Math.max(below, 0), 24)}px`)
    }
    // The list grows and shrinks without scrolling too: chats unfolding, the tip arriving, the window.
    const resize = new ResizeObserver(fade)
    const watch = () => {
      resize.disconnect()
      resize.observe(el)
      for (const child of el.children) resize.observe(child)
    }
    // (The roster and search results take turns in it.)
    const swap = new MutationObserver(watch)
    watch()
    fade()
    el.addEventListener('scroll', fade, { passive: true })
    swap.observe(el, { childList: true })
    return () => {
      el.removeEventListener('scroll', fade)
      resize.disconnect()
      swap.disconnect()
    }
  }, [ref])
}
