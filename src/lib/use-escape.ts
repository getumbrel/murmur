import { useEffect } from 'react'

const BACK = 'BrowserBack'

/** Android's Back (src/lib/back.ts), as the Escape it is to whatever's open. */
export const backKey = () => new KeyboardEvent('keydown', { key: 'Escape', code: BACK, bubbles: true, cancelable: true })

/** Whether an Escape is really Android's Back, for where the two part ways. */
export const isBack = (e: { code: string }) => e.code === BACK

/** Escape leaves what's open or being edited, not the sheet or the screen it's in: caught before they hear it. */
export function useEscape(leave?: () => void) {
  useEffect(() => {
    if (!leave) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.stopPropagation()
      e.preventDefault()
      leave()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [leave])
}

/** Escape goes back a step, as the step's Back pill does, unless something over the step takes it first. */
export function useEscapeBack(back?: () => void) {
  useEffect(() => {
    if (!back) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      back()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [back])
}
