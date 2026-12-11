// What counts as "moved elsewhere" on the way back out of a chat or a group
// (elsewhere.tsx), kept apart from the hooks so it can be checked by itself.

/**
 * How many groups have something new: unread, and not one that's talking right now (its row says so
 * itself). Never the group on screen (`here`): what's in front of you isn't elsewhere.
 */
export function groupsMoved(groups: { id: string; unread: boolean; live: boolean }[] | undefined, here?: string) {
  return groups?.filter((g) => g.id !== here && g.unread && !g.live).length ?? 0
}
