// What a way back calls the place it goes to, said after "Back to"
// (src/ui/bar.tsx). A place has one name whichever screen is being left: Home
// is "Murmur", as its own title says, an agent's page is the agent.

/**
 * `path` is where back goes (upFrom, src/lib/transitions.ts) and `agent` the name of the agent whose
 * screen is being left, which is whose page, chats or work it goes back to. Nothing where it can't be
 * named yet: the way back is then simply "Back".
 */
export function backTo(path: string, agent?: string): string | undefined {
  if (path === '/') return 'Murmur'
  if (path === '/agents') return 'Agents'
  const kind = /^\/(agent|chats|made|chat)\//.exec(path)?.[1]
  // (An agent's page goes back to the chat it was opened from.)
  if (kind === 'chat') return 'the chat'
  if (!kind || !agent) return undefined
  return kind === 'agent' ? agent : kind === 'chats' ? `${agent}’s chats` : `Made by ${agent}`
}
