import { useSyncExternalStore } from 'react'

/**
 * A choice that's this browser's, not any one Hermes's, so it's kept under a
 * shared key: `apply` puts it to work, here and when another tab changes it.
 * What it is until someone chooses (`usual`) isn't kept. index.html applies
 * each before the first paint (keep the two in step).
 */
export function deviceChoice<T extends string>(key: string, choices: readonly T[], usual: T, apply: (choice: T) => void) {
  const read = () => {
    try {
      const kept = localStorage.getItem(key)
      return choices.find((c) => c === kept) ?? usual
    } catch {
      return usual
    }
  }
  let current = read()
  const listeners = new Set<() => void>()
  const change = (next: T) => {
    if (next === current) return
    current = next
    apply(next)
    listeners.forEach((l) => l())
  }
  const choose = (next: T) => {
    try {
      if (next === usual) localStorage.removeItem(key)
      else localStorage.setItem(key, next)
    } catch {
      // Private mode: it holds for this visit.
    }
    change(next)
  }
  // Another tab changed it: follow along.
  if (typeof window !== 'undefined')
    window.addEventListener('storage', (e) => {
      if (e.key === key || e.key === null) change(read())
    })
  const subscribe = (l: () => void) => {
    listeners.add(l)
    return () => listeners.delete(l)
  }
  return (): [T, (next: T) => void] => [useSyncExternalStore(subscribe, () => current), choose]
}
