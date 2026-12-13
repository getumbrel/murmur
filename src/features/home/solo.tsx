import { memo, type ReactNode } from 'react'
import { motion } from 'motion/react'
import { Link } from 'wouter'
import { ChevronRight } from 'lucide-react'
import { CallAgent } from '@/features/talk/call-button'
import { cn } from '@/lib/cn'
import { usePrefersReducedMotion } from '@/lib/use-media'
import type { Agent } from '@/state/agents'
import { useAgentStatus } from '@/state/status'
import { useAwayOn } from '@/state/reach'
import { hermesOf } from '@/hermes/instance'
import { ChatList } from '@/features/agent-page/chat-list'
import { useAgentChatList } from '@/features/agent-page/chats'
import { useServerTags } from '@/features/connection/tag'

export const SoloChats = memo(function SoloChats({
  agent, compact, openChatId, children,
}: { agent: Agent; compact: boolean; openChatId?: string; children: ReactNode }) {
  const chats = useAgentChatList(agent)
  return (
    <>
      <AgentCard agent={agent} compact={compact} />
      <div className={compact ? 'px-4 pt-4' : 'px-5 pt-5'}>
        <ChatList
          agent={agent}
          chats={chats.data}
          paging={chats.paging}
          pending={chats.isPending}
          failed={chats.isError}
          onRetry={chats.refetch}
          filing={chats.filing}
          heading={false}
          plain
          compact={compact}
          openChatId={openChatId}
        />
      </div>
      {!chats.isPending && children}
    </>
  )
})

function AgentCard({ agent, compact }: { agent: Agent; compact: boolean }) {
  const status = useAgentStatus(agent.id)
  const tag = useServerTags()(agent.id)
  const calm = usePrefersReducedMotion()
  const busy = status.activity && status.state !== 'idle' && status.state !== 'done'
  const away = useAwayOn(hermesOf(agent.id))
  const asleep = away === 'offline' ? 'Asleep while you’re offline' : away ? 'Out of reach right now' : undefined
  const line = asleep ?? (busy ? status.activity : agent.role || (agent.isDefault ? 'Your main agent' : 'Your agent'))
  return (
    <div className={compact ? 'px-2 pt-3' : 'px-4 pt-5'}>
      <motion.div
        initial={calm ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={calm ? { duration: 0.12 } : { type: 'spring', stiffness: 420, damping: 34, opacity: { duration: 0.15 } }}
        className={cn(
          'relative flex items-center gap-2.5 overflow-hidden bg-fill-1 select-none has-[a:hover]:bg-fill-2 has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-accent',
          compact ? 'rounded-[18px] py-2 ps-3 pe-2' : 'rounded-[24px] py-3 ps-[18px] pe-3',
        )}
      >
        <span aria-hidden className="pointer-events-none absolute top-1/2 -start-16 size-56 -translate-y-1/2 rounded-full bg-[radial-gradient(closest-side,var(--accent-soft),transparent)]" />
        <Link href={`/agent/${agent.id}`} className="min-w-0 flex-1 outline-none after:absolute after:inset-0">
          <span className={cn('relative flex items-center gap-0.5 leading-[22px] font-semibold tracking-[-0.015em]', compact ? 'text-subhead' : 'text-[1.0625rem]')}>
            <span className="truncate">{agent.name}</span>
            {tag && <span className="truncate text-caption font-normal text-ink-2">{tag}</span>}
            <ChevronRight size={15} strokeWidth={2.4} aria-hidden className="mt-px flex-none text-ink-3 rtl:rotate-180" />
          </span>
          <span className={cn('relative block truncate', compact ? 'text-footnote' : 'text-subhead leading-[21px]',
            asleep || !busy ? 'text-ink-2' : status.state === 'waiting' ? 'font-medium text-accent' : 'text-shimmer')}>
            {line}
          </span>
        </Link>
        <CallAgent agent={agent} round="card" />
      </motion.div>
    </div>
  )
}
