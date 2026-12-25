/**
 * When the limit that stopped a reply lifts (ms), from Hermes's error surface:
 * `resets_at` (epoch seconds, set only when the service named the time), or
 * `usage_limit.resets_at_ms` on a plan's own window.
 */
export function liftsAt(surface: unknown): number | undefined {
  const s = surface as { resets_at?: unknown; usage_limit?: { resets_at_ms?: unknown } | null } | null | undefined
  const ms = typeof s?.resets_at === 'number' ? s.resets_at * 1000 : s?.usage_limit?.resets_at_ms
  return typeof ms === 'number' && Number.isFinite(ms) ? ms : undefined
}
