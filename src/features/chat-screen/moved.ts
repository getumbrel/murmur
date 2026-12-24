// What counts as "moved elsewhere" on the way back out of a chat or a group
// (elsewhere.tsx), kept apart from the hooks so it can be checked by itself.

import type { MaybeNew } from '@/state/whats-new'

/** The chats the way back can count: all but the one on screen, of one agent (`only`) when it leads to that agent's page. */
export function chatsElsewhere(chats: MaybeNew[], here: { id?: string; agent?: string }, only?: string) {
  return chats.filter((c) => (c.id !== here.id || c.agent !== here.agent) && (!only || c.agent === only))
}

/**
 * How many groups have something new: unread, and not one that's talking right now (its row says so
 * itself). Never the group on screen (`here`): what's in front of you isn't elsewhere.
 */
export function groupsMoved(groups: { id: string; unread: boolean; live: boolean }[] | undefined, here?: string) {
  return groups?.filter((g) => g.id !== here && g.unread && !g.live).length ?? 0
}
