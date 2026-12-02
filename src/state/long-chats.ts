// Long chats stay light. Every step of a reply (each search, each page it
// reads, the answer itself) sends the whole chat to the model again, so what a
// chat holds is paid for over and over. Out of the box Hermes lets a chat grow
// to most of the model's window before it summarizes the earlier messages:
// three quarters of a window under 512K, half of a bigger one, and 85% for a
// ChatGPT plan's newest models, about 230K on every step. Until then, what
// the agent's tools brought back (a web page, a file, a search) rides along
// word for word too, trimmed only once a chat has sat idle for a while.
//
// So Murmur turns on two things Hermes has but leaves off, for every agent:
//
//   threshold_tokens        earlier messages are summarized by 128K at the
//                           latest, whatever the window (a smaller one keeps
//                           its own, earlier point)
//   proactive_prune_tokens  once a chat is past 48K, the agent's next step
//                           with a tool sends each older result bigger than
//                           8,000 characters as one line saying where the
//                           whole of it is kept, for the agent to read again
//                           if it needs it
//
// The person still has every message, and the chat's "This chat" sheet says
// when the agent has summarized (features/chat-screen/chat-info.tsx). A value
// someone set is theirs and stays. Where an agent has none, it takes its main
// agent's, so a new agent starts out working the way the main one does.
// state/toolsets.ts writes it with the rest of what Murmur sets on an agent.

/** What an agent gets where neither it nor its main agent has a value. */
export const LIGHT = { threshold_tokens: 128_000, proactive_prune_tokens: 48_000 } as const

type Key = keyof typeof LIGHT
export type Compression = Partial<Record<Key, number>>

const record = (value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined

/** A value someone chose. Hermes's own (none, null or 0: off) isn't one. */
function chosen(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
  return Number.isFinite(n) && n > 0 ? n : undefined
}

/**
 * What to set in an agent's compression settings so its long chats stay light,
 * or null when nothing. `current` is the agent's own (its config's
 * `compression`, without Hermes's defaults); `main` its main agent's, for any
 * other agent.
 */
export function murmurCompression(current: unknown, main?: unknown): Compression | null {
  const next: Compression = {}
  for (const key of Object.keys(LIGHT) as Key[]) {
    if (chosen(record(current)?.[key]) !== undefined) continue
    next[key] = chosen(record(main)?.[key]) ?? LIGHT[key]
  }
  return Object.keys(next).length ? next : null
}
