import { useSyncExternalStore } from 'react'

const follow = (changed: () => void) => {
  document.addEventListener('visibilitychange', changed)
  return () => document.removeEventListener('visibilitychange', changed)
}

/** Whether the page is in front, kept up to date. */
export const useVisible = () => useSyncExternalStore(follow, () => !document.hidden, () => true)
