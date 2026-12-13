import type { CSSProperties, ReactNode } from 'react'
import { AnimatePresence } from 'motion/react'
import { cn } from '@/lib/cn'
import type { useAgentActions } from './actions'
import type { Home } from './selection'
import { BuddyStrip } from './buddy-strip'
import { ListTitle } from './list-title'
import { SoloChats } from './solo'
import { AllChats, FeedSkeleton } from './all-chats'
import { AccessRequests, OutOfReach, Roster } from './roster'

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
    <div className={cn('isolate', picked && 'hue-scope')} style={picked ? { '--hue': picked.hue } as CSSProperties : undefined}>
      <BuddyStrip home={home} actions={actions} compact={compact} />
      <AccessRequests density={density} />
      {home.pending ? <FeedSkeleton compact={compact} /> :
        <AnimatePresence initial={false} presenceAffectsLayout={false}>
          {picked ? (
            <SoloChats key={picked.id} agent={picked} compact={compact} openChatId={openChatId}>
              {children}
            </SoloChats>
          ) : (
            <div key="everyone">
              <ListTitle view={view} choose={home.choose} compact={compact} />
              {view === 'all' ? (
                <AllChats compact={compact} selectedId={selectedId} openChatId={openChatId}>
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
