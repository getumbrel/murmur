/** The page may have changed while the removal was on its way. */
export function belongsTo(path: string, agent: string) {
  const owner = /^\/(?:chat|chats|agent|made)\/([^/]+)(?:\/|$)/.exec(path)?.[1]
  try {
    return !!owner && decodeURIComponent(owner) === agent
  } catch {
    return false
  }
}

export const memberCount = (n: number) => n === 1 ? '1 agent' : n + ' agents'
