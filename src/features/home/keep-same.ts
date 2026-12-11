// A list is made again whenever anything that goes into it changes, and comes out as new objects even
// when it says just what it said before. Its rows are told apart by which object they're handed, so that
// alone would draw every one of them again: because one chat moved, or because Hermes was asked again
// and gave the same answer.

/**
 * `next`, with every item that's as it was in `prev` being the very one from `prev`, and `prev` itself
 * when nothing has changed at all. Items are known by their `id`, wherever in the list they are now.
 */
export function keepSame<T extends { id: string }>(prev: readonly T[] | undefined, next: T[]): T[] {
  if (!prev) return next
  const was = new Map(prev.map((c) => [c.id, c]))
  let moved = prev.length !== next.length
  const kept = next.map((c, i) => {
    const before = was.get(c.id)
    const same = before && sameFields(before, c) ? before : c
    if (same !== prev[i]) moved = true
    return same
  })
  return moved ? kept : (prev as T[])
}

const sameFields = (a: object, b: object) => {
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>]
  const keys = Object.keys(x)
  return keys.length === Object.keys(y).length && keys.every((k) => x[k] === y[k])
}
