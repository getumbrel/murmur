import type { CSSProperties, ReactNode } from 'react'
import { AnimatePresence } from 'motion/react'
import { Skeleton } from '@/ui/skeleton'
import { LinesSkeleton } from '@/features/agent-page/chat-list'
import { cn } from '@/lib/cn'
import type { useAgentActions } from './actions'
import type { Home } from './selection'
import { BuddyStrip } from './buddy-strip'
import { ListTitle } from './list-title'
import { ProjectShelf } from '@/features/projects/shelf'
import { SoloChats } from './solo'
import { AllChats, FeedSkeleton } from './all-chats'
import { AccessRequests, OutOfReach, Roster, RosterSkeleton } from './roster'

export function HomeList({
  home, actions, compact = false, selectedId, openChatId, children,
}: {
  home: Home
  actions: ReturnType<typeof useAgentActions>
  compact?: boolean
  selectedId?: string
  openChatId?: string
  children?: ReactNode
}) {
  const density = compact ? 'compact' : 'roomy'
  const { picked, view } = home
  if (home.failed && !home.agents) return <OutOfReach density={density} />
  return (
    // (Nothing here is words to copy: holding a row is for its menu, and Android would select the nearest that can be.)
    <div className={cn('isolate select-none', picked && 'hue-scope')} style={picked ? { '--hue': picked.hue } as CSSProperties : undefined}>
      <BuddyStrip home={home} actions={actions} compact={compact} />
      <AccessRequests density={density} />
      {home.pending ? (
        home.wantsCard ? <>
          <div className={compact ? 'px-2 pt-3' : 'px-4 pt-5'}>
            <Skeleton className={compact ? 'h-[60px] rounded-[18px]' : 'h-[68px] rounded-[24px]'} />
          </div>
          <div className={compact ? 'px-4 pt-4' : 'px-5 pt-5'}>
            <LinesSkeleton plain compact={compact} />
          </div>
        </> : <>
          <ListTitle view={view} choose={home.choose} compact={compact} />
          {view === 'all' ? <FeedSkeleton compact={compact} /> :
            <div className={compact ? 'pt-2' : 'pt-3'}><RosterSkeleton density={density} /></div>}
        </>
      ) :
        <AnimatePresence initial={false} presenceAffectsLayout={false}>
          {picked ? (
            <SoloChats key={picked.id} agent={picked} compact={compact} openChatId={selectedId === picked.id ? openChatId : undefined}>
              {children}
            </SoloChats>
          ) : (
            <div key="everyone">
              <ProjectShelf compact={compact} openChatId={openChatId} />
              <ListTitle view={view} choose={home.choose} compact={compact} />
              {view === 'all' ? (
                <AllChats actions={actions} compact={compact} selectedId={selectedId} openChatId={openChatId}>
                  {children}
                </AllChats>
              ) : (
                <div className={compact ? 'pt-2' : 'pt-3'}>
                  <Roster
                    density={density}
                    selectedId={selectedId}
                    openChatId={openChatId}
                    onEdit={actions.edit}
                    onDelete={actions.remove}
                    onRenameGroup={actions.renameGroup}
                    onDeleteGroup={actions.removeGroup}
                    sections={actions.sections}
                  />
                  {children}
                </div>
              )}
            </div>
          )}
        </AnimatePresence>}
    </div>
  )
}
