// Groups as roster rows, from the groups store (state/groups).

import { useAgentsAsTheyAre, type Agent } from '@/state/agents'
import { byHermes, hermesOf } from '@/hermes/instance'
import { useCallback, useMemo } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useLocation } from 'wouter'
import { useSameRows } from './keep-same'
import { createGroup as create, deleteGroup, foldGroups, newGroupChat, NewChatProblem, useGroupHosts, useGroupSummaries } from '@/state/groups'
import { passGroupPlace } from '@/state/sections'

export type GroupChatRow = {
  id: string
  /** How it opened; empty for a chat nothing's been said in. */
  title: string
  at: number
  createdAt: number
  line?: string
  live: boolean
  unread: boolean
}

export type GroupRow = {
  id: string
  name: string
  memberHues: number[]
  memberIds: string[]
  memberNames: string[]
  /** "Atlas: Sounds good"; empty for a brand-new group. */
  subtitle?: string
  /** Last activity, ms. */
  at: number
  /** A round is running. */
  live: boolean
  /** Someone said something since you last looked. */
  unread: boolean
  /** The chat its row opens. */
  lead: string
  /** Every chat with the group, newest first. */
  chats: GroupChatRow[]
}

export function useGroupRows(): GroupRow[] {
  const { data } = useGroupSummaries()
  // A group that's as it was is handed back as the very row it was (the summaries are made again each time
  // any agent's chats move): the roster's rows are told apart by which they're given, and one that's given
  // the same doesn't render.
  const rows = useMemo(() =>
    foldGroups(data ?? []).filter((g) => g.chats.length).map((g): GroupRow => {
      // The chat that wants you speaks for the group, and is where its row leads: one with something
      // new, else one at work, else the last one anything was said in.
      const lead =
        g.chats.find((c) => c.unread && !c.live) ??
        g.chats.find((c) => c.live) ??
        g.chats.find((c) => c.lastLine) ??
        g.chats[0]
      return {
        id: g.id,
        name: g.name,
        memberHues: g.memberHues,
        memberIds: g.memberIds,
        memberNames: g.memberNames,
        subtitle: lead.lastLine || undefined,
        at: lead.lastActivityAt,
        live: g.chats.some((c) => c.live),
        unread: g.chats.some((c) => c.unread && !c.live),
        lead: lead.id,
        chats: g.chats.map((c) => ({
          id: c.id,
          title: c.title,
          at: c.lastActivityAt,
          createdAt: c.createdAt,
          line: c.lastLine,
          live: c.live,
          unread: c.unread,
        })),
      }
    }), [data])
  return useSameRows(rows)!
}

/** Starts a new chat with the group `id` is a chat with, and goes to it. */
export function useNewGroupChat() {
  const [, navigate] = useLocation()
  return useCallback((id: string) =>
    newGroupChat(id).then(
      (next) => navigate(`/group/${next}`),
      (error) =>
        error instanceof NewChatProblem ? toast(error.message) : toast.error('Couldn’t start a new chat. Try again.'),
    ), [navigate])
}

/** Deletes one of a group's chats. The group lives on in the others, and keeps its place in the list. */
export async function deleteGroupChat(qc: QueryClient, id: string, chats: { id: string; createdAt: number }[]) {
  await deleteGroup(id)
  const rest = chats.filter((c) => c.id !== id)
  if (!rest.length) return
  const first = rest.reduce((a, b) => (b.createdAt < a.createdAt ? b : a))
  void passGroupPlace(qc, id, first.id).catch(() => {})
}

/**
 * The agents a new group could have: those on a Hermes that can host groups
 * and has two of them to put in one (a group's agents all live on one Hermes).
 */
export function useGroupCandidates(): Agent[] {
  const hosts = useGroupHosts()
  const agents = useAgentsAsTheyAre()
  return useMemo(() => {
    const on = byHermes((agents ?? []).map((a) => a.id))
    return (agents ?? []).filter((a) => {
      const hermes = hermesOf(a.id)
      return hosts.includes(hermes) && (on.get(hermes)?.length ?? 0) >= 2
    })
  }, [agents, hosts])
}

/** Whether "New group" makes sense here: a Hermes can host groups, and has two agents to put in one. */
export const useCanMakeGroups = () => useGroupCandidates().length >= 2

export async function createGroup(group: { name?: string; memberIds: string[] }): Promise<string | null> {
  return create(group)
}
