import { useEffect, useMemo, useRef, type CSSProperties } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { toast } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
import { useLocation } from 'wouter'
import { Buddy, BuddyStack } from '@/ui/buddy'
import { cn } from '@/lib/cn'
import { useAgents, type Agent } from '@/state/agents'
import { useChats } from '@/state/chats'
import { useGroupLive, useGroupSummaries } from '@/state/groups'
import { useAway } from '@/state/reach'
import { useActivityHeard, useNeedsYou, useStatus, useUnreadAgents, useUnreadCount } from '@/state/status'
import { useMaybeNew } from '@/state/whats-new'
import { useAgentChatList } from '@/features/agent-page/chats'
import { useHeard } from '@/features/notifications/heard'
import { chatsElsewhere, groupsMoved } from './moved'

// Inside a chat, the rest of Murmur is out of sight. Two quiet signals keep it
// in mind, the way Messages does: the way back counts the chats that moved
// since you looked (with an amber dot when an agent is waiting on you), and a
// small toast drops in the moment another agent or group starts waiting.

type Waiting = {
  /** Unique per request, so each one is announced once. */
  key: string
  href: string
  name: string
  hue: number
  seed: string
  /** A group's faces, instead of one buddy. */
  group?: { hues: number[]; seeds: string[] }
  ask: 'approval' | 'question' | 'unknown'
}

const NONE: Agent[] = []

/** Agents and groups waiting on you, other than the chat (or the group) on screen. */
function useWaitingElsewhere(chatId: string | undefined, owner?: string): Waiting[] {
  const agents = useAgents().data
  const groups = useGroupSummaries().data
  const needs = useNeedsYou()
  // Groups only know about approvals while they're being watched (recently open).
  const groupAsks = useGroupLive(
    useShallow((s) =>
      Object.entries(s.rooms).flatMap(([id, room]) =>
        room.approvals.filter((a) => a.status === 'pending').map((a) => `${id}|${a.requestId}`),
      ),
    ),
  )
  return useMemo(() => {
    const { chats } = useChats.getState()
    const out: Waiting[] = []
    for (const n of needs) {
      if (n.chatId === chatId && n.agentId === owner) continue
      const agent = agents?.find((a) => a.id === n.agentId)
      if (!agent) continue
      const here = chats[n.chatId]
      const pending = (here?.profile === n.agentId ? here : undefined)?.items.findLast(
        (i) => (i.kind === 'approval' || i.kind === 'clarify' || i.kind === 'secret') && i.status === 'pending',
      )
      out.push({
        key: `${n.agentId}:${n.chatId}:${pending && 'requestId' in pending ? pending.requestId : n.text}`,
        href: `/chat/${agent.id}/${n.chatId}`,
        name: agent.name,
        hue: agent.hue,
        seed: agent.id,
        ask: pending?.kind === 'approval' ? 'approval' : pending?.kind === 'clarify' ? 'question' : 'unknown',
      })
    }
    for (const entry of groupAsks) {
      const [id, requestId] = entry.split('|')
      if (!owner && id === chatId) continue
      const group = groups?.find((g) => g.id === id)
      if (!group) continue
      out.push({
        key: `${id}:${requestId}`,
        href: `/group/${id}`,
        name: group.name,
        hue: group.memberHues[0] ?? 278,
        seed: group.memberIds[0] ?? id,
        group: { hues: group.memberHues, seeds: group.memberIds },
        ask: 'approval',
      })
    }
    return out
  }, [needs, groupAsks, agents, groups, chatId, owner])
}

/**
 * What the way back carries: chats that moved elsewhere, and whether
 * anyone is waiting. It counts only what the page Back leads to shows: all of
 * Home, or (`agentId`) just that agent's page. Arrivals are announced either way,
 * from the agents this device hears from (Settings, Notifications).
 * A group's screen asks the same way, with its own id for the chat's.
 */
export function useElsewhere(chatId: string | undefined, agentId?: string, owner?: string) {
  const chats = useMaybeNew(useAgents().data ?? NONE)
  const groups = useGroupSummaries().data
  const others = useMemo(() => chatsElsewhere(chats, { id: chatId, agent: owner }, agentId), [chats, chatId, owner, agentId])
  const groupsUnread = agentId ? 0 : groupsMoved(groups, chatId)
  // On a page just opened, a chat that's still being answered would count for a moment, as it has moved
  // since you left it. So the count waits to hear which are, unless there's nobody to say.
  const heard = useActivityHeard()
  const away = useAway()
  const unread = useUnreadCount(others) + groupsUnread
  const waiting = useWaitingElsewhere(chatId, owner)
  useAnnounce(waiting)
  const there = agentId ? waiting.filter((w) => w.href.startsWith(`/chat/${agentId}/`)) : waiting
  return { unread: heard || away ? unread : 0, waiting: there.length > 0 }
}

/**
 * While a chat fills a phone, no list is on screen to say what else is new, and the roster names only
 * each agent's newest chat. So an agent that has just finished something has its list read, and one with
 * something new has it kept fresh until you've seen it all: otherwise nothing is asked. (`here` is the
 * one whose list the chat reads already.)
 */
export function WhatElse({ here }: { here?: string }) {
  const done = useStatus(useShallow((s) => Object.keys(s.finished)))
  const who = useUnreadAgents(useMaybeNew(useAgents().data ?? NONE))
  return [...new Set([...done, ...who])].map((id) => id !== here && <Rest key={id} agent={id} />)
}

function Rest({ agent }: { agent: string }) {
  useAgentChatList(agent, { browsing: false })
  return null
}

// Announced requests, across chats: moving from one chat to another never repeats one.
const announced = new Set<string>()

const TITLE: Record<Waiting['ask'], string> = {
  approval: 'needs your OK',
  question: 'has a question',
  unknown: 'needs you',
}

/** A toast the moment someone new starts waiting. What was already waiting is left to the dot. */
function useAnnounce(waiting: Waiting[]) {
  const { hears } = useHeard()
  const [, navigate] = useLocation()
  const go = useRef(navigate)
  go.current = navigate
  const primed = useRef(false)
  useEffect(() => {
    const now = new Set(waiting.map((w) => w.key))
    // Answered ones can be announced again if they come back.
    for (const key of announced) if (!now.has(key)) announced.delete(key)
    const fresh = waiting.filter((w) => !announced.has(w.key))
    fresh.forEach((w) => announced.add(w.key))
    if (!primed.current) {
      primed.current = true
      return
    }
    for (const w of fresh) {
      if (!hears(w.group?.seeds ?? [w.seed])) continue
      toast(`${w.name} ${TITLE[w.ask]}`, {
        id: `needs-${w.key}`,
        duration: 5000,
        icon: w.group ? (
          <BuddyStack hues={w.group.hues} seeds={w.group.seeds} size={20} />
        ) : (
          <Buddy hue={w.hue} size={20} seed={w.seed} state="waiting" />
        ),
        action: { label: 'View', onClick: () => go.current(w.href) },
        // The button takes the colour of whoever is asking.
        className: 'murmur-toast hue-scope',
        style: { '--hue': w.hue } as CSSProperties,
      })
    }
  }, [waiting, hears])
}

/**
 * What rides on the corner of the way back: the count of chats that moved, iOS Messages style, and an
 * amber dot when another agent is waiting on you (on the count's shoulder when there are both). Each
 * wears a ring of the page's colour, so it reads on the glass and on whatever passes beneath. Nothing of
 * either, ring included, is above the top of the window, wherever the round stands under it: 6px down in a
 * browser's tab with no status bar over it, 4px and 2px in the desktop app's title bars.
 */
export function BackBadge({ unread, waiting }: { unread: number; waiting: boolean }) {
  const label = unread > 99 ? '99+' : String(unread)
  return (
    // (In the desktop app the round stands close under the window's top edge, so there it keeps level with
    // the round's top, not above it.)
    <span className="pointer-events-none absolute -top-1 -right-1 flex h-4.5 items-center justify-end desktop:top-0">
      <AnimatePresence initial={false}>
        {unread > 0 && (
          <motion.span
            key="count"
            initial={{ opacity: 0, scale: 0.6 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.6, transition: { duration: 0.16 } }}
            transition={{ type: 'spring', duration: 0.36, bounce: 0.25 }}
            className="flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-accent px-1 text-[0.6875rem] leading-none font-semibold text-accent-ink tabular-nums ring-2 ring-bg"
          >
            {/* A new count swaps in place: no motion on a number that ticks. */}
            {label}
          </motion.span>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {waiting && (
          <motion.span
            key="dot"
            initial={{ opacity: 0, scale: 0.4 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.4, transition: { duration: 0.16 } }}
            transition={{ type: 'spring', duration: 0.36, bounce: 0.3 }}
            className={cn(
              'rounded-full bg-warning ring-2 ring-bg',
              // By itself it sits where the count would, a little in so it rests on the round's edge. With
              // the count it's on the count's shoulder, level with its top and never above it (the count is
              // already as high as the window lets anything go), and far enough out to leave its digits whole.
              unread > 0 ? 'absolute top-0 -right-2 size-2.5' : 'mt-1.5 mr-1 size-3',
            )}
          />
        )}
      </AnimatePresence>
    </span>
  )
}

export function backHint(unread: number, waiting: boolean) {
  const parts = [unread ? `${unread} unread` : '', waiting ? 'someone needs you' : ''].filter(Boolean)
  return parts.length ? `, ${parts.join(', ')}` : ''
}
