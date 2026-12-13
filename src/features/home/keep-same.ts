import { replaceEqualDeep } from '@tanstack/react-query'
import { useLayoutEffect, useMemo, useRef } from 'react'

// A list is made again whenever anything that goes into it changes, and comes out as new objects even
// when it says just what it said before. Its rows are told apart by which object they're handed, so that
// alone would draw every one of them again: because one chat moved, or because Hermes was asked again
// and gave the same answer.

/**
 * `next`, with every item that's as it was in `prev` being the very one from `prev`, and `prev` itself
 * when nothing has changed at all. Items are known by their `id`, wherever in the list they are now.
 */
export function rowKey(row: { id: string; agent?: string; group?: string }) {
  if (row.agent) return 'chat/' + row.agent + '/' + row.id
  if (row.group) return 'group/' + row.group + '/' + row.id
  return row.id
}

export function keepSame<T extends { id: string }>(prev: readonly T[] | undefined, next: T[]): T[] {
  if (!prev) return next
  const was = new Map(prev.map((c) => [rowKey(c), c]))
  let moved = prev.length !== next.length
  const kept = next.map((c, i) => {
    const before = was.get(rowKey(c))
    const same = before && replaceEqualDeep(before, c) === before ? before : c
    if (same !== prev[i]) moved = true
    return same
  })
  return moved ? kept : (prev as T[])
}

/** Compare with the last committed list. An interrupted render must never replace it. */
export function useSameRows<T extends { id: string }>(rows: T[] | undefined) {
  const previous = useRef<T[]>(undefined)
  const kept = useMemo(() => rows && keepSame(previous.current, rows), [rows])
  useLayoutEffect(() => { previous.current = kept }, [kept])
  return kept
}
