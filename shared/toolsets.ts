// Toolsets switched off for every agent, by the app (src/state/toolsets.ts)
// and, for the built-in Hermes's agents, by Murmur's server (server/discovery.ts).

/** What only Hermes Desktop can show: desktop projects, and installing plugins and skills through a card of its own. */
export const HIDDEN_TOOLSETS = ['catalog', 'project']
/** Hermes's manage_connections: off until the person agrees to apps through Nous. */
export const HOSTED_TOOLSET = 'connections'

/**
 * An agent's disabled toolsets the way Murmur wants them, or null when they're
 * in step already: Murmur's added, and `connections` off while apps through
 * Nous aren't allowed (`hosted` false), back on once they are (true), untouched
 * when that isn't known (null). Leaves anything else switched off as it is.
 */
export function withHiddenToolsets(current: unknown, hosted: boolean | null): string[] | null {
  const list = Array.isArray(current)
    ? current.map(String)
    : typeof current === 'string' && current.trim()
      ? [current.trim()]
      : []
  const kept = hosted === true ? list.filter((t) => t !== HOSTED_TOOLSET) : list
  const wanted = hosted === false ? [...HIDDEN_TOOLSETS, HOSTED_TOOLSET] : HIDDEN_TOOLSETS
  const missing = wanted.filter((t) => !kept.includes(t))
  return missing.length || kept.length !== list.length ? [...kept, ...missing] : null
}
