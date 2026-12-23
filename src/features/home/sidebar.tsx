import { MotionConfig, motion } from 'motion/react'
import { useEffect, useRef, type KeyboardEvent } from 'react'
import { useLocation, useRoute } from 'wouter'
import { Settings } from 'lucide-react'
import { watchSidebar } from '@/lib/restore'
import { IconButton } from '@/ui/button'
import { ByUmbrel, MurmurVersion, MurmurWordmark } from '@/ui/brand'
import { cn } from '@/lib/cn'
import { SearchField } from '@/features/search/search-field'
import { SearchResults, resultHref, useFound, useResultKeys } from '@/features/search/search-results'
import { searchActions, useChatSearch, useSearchStore } from '@/state/search'
import { useFocusShortcut } from './focus-shortcut'
import { WindowControlsGap } from '@/ui/titlebar'
import { SidebarOffer } from '@/features/get-app/offers'
import { useAgentActions } from './actions'
import { NewChatButton } from './new-chat'
import { HomeList } from './home-list'
import { useHome } from './selection'
import { Suggestion } from './suggestion'

// The sidebar: everyone you can talk to, beside the conversation on wide
// screens. One grid line: containers (field, row highlights) at 8px, content
// (lockup, Buddies, footer) at 24px.

/** The list of agents beside the conversation on wide screens. */
export function Sidebar() {
  const [path, navigate] = useLocation()
  const [, chat] = useRoute<{ agent: string; chat?: string }>('/chat/:agent/:chat?/:project?')
  const [, agentPage] = useRoute('/agent/:agent')
  const [, chatsPage] = useRoute('/chats/:agent')
  const [, group] = useRoute('/group/:group')
  const [inSettings] = useRoute('/settings/:section?')
  const actions = useAgentActions()
  const input = useRef<HTMLInputElement>(null)
  const { text } = useSearchStore()
  const search = useChatSearch(text)
  // (What the list shows: the chats found, or the ones found by name here while the search can't be asked.)
  const keys = useResultKeys(useFound(search, text).results, (r) => navigate(resultHref(r)))
  const searching = text.trim().length > 0
  const home = useHome(true)
  const list = useRef<HTMLDivElement>(null)
  useFocusShortcut(input)
  useEdgeFade(list)
  useEffect(() => {
    if (list.current && !searching) return watchSidebar(list.current, path)
  }, [path, searching])

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      searchActions.close()
      if (!text) input.current?.blur()
      return
    }
    keys.onKeyDown(e)
  }

  return (
    <MotionConfig reducedMotion="user">
      {/* As wide as ever, and clear of a side that isn't the page's (a phone on its side, a folded one's buttons),
          and of a tablet's status bar, which the pane's own bars already mind. */}
      <aside data-sidebar="" className="box-content flex h-[calc(100dvh-env(safe-area-inset-top))] w-[308px] flex-none flex-col bg-bg safe-top safe-x">
        {/* On a Mac the traffic lights come first, and the lockup follows them. */}
        <div className="flex h-14 flex-none items-center gap-0.5 pointer-coarse:gap-[max(0.875rem,46px-2rem)] pe-2 ps-6 desktop:h-(--titlebar-h) mac:pl-3">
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
          <NewChatButton compact solo={home.picked} />
        </div>
        <div className="flex-none px-2 pb-2">
          <SearchField
            ref={input}
            size="sm"
            value={text}
            onValueChange={(value) => value ? searchActions.set(value) : searchActions.close()}
            onKeyDown={onKeyDown}
            busy={search.searching}
          />
        </div>
        {/* With one agent, its chats fill this down to the foot (features/home/nested-chats.tsx). */}
        <motion.div
          ref={list}
          layoutScroll
          data-sidebar-list=""
          className="isolate min-h-0 flex-1 overflow-y-auto pt-1 pb-4"
          style={{ maskImage: EDGE_FADE, WebkitMaskImage: EDGE_FADE }}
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
            <HomeList
              home={home}
              compact
              actions={actions}
              selectedId={group ? `group:${group.group}` : (chat?.agent ?? agentPage?.agent ?? chatsPage?.agent)}
              openChatId={chat?.chat}
            >
              {/* The empty main pane already offers this; beside a conversation it's the only nudge. */}
              {(chat || group) && (
                <Suggestion
                  density="compact"
                  onNewAgent={actions.newAgent}
                  onNewGroup={actions.newGroup}
                  onNewSection={() => actions.sections.create()}
                />
              )}
            </HomeList>
          )}
        </motion.div>
        {/* A newer Murmur in the Umbrel's App Store, else Murmur's own app until a device has been added (features/get-app). */}
        <SidebarOffer />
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
