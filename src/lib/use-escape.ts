import { useEffect } from 'react'

/** Escape leaves what's being edited, not the sheet it's in: caught before the dialog hears it. */
export function useEscape(leave: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      e.preventDefault()
      leave()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [leave])
}
