import { useEffect, useEffectEvent, type RefObject } from 'react'
import { focusSearch, registerSearch } from '@/features/commands/shortcuts'

export function useFocusShortcut(ref: RefObject<HTMLInputElement | null>, begin?: () => void) {
  const focus = useEffectEvent(() => {
    begin?.()
    ref.current?.focus()
    ref.current?.select()
  })
  useEffect(() => {
    const unregister = registerSearch(() => focus())
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.shiftKey) return
      const mod = event.metaKey || event.ctrlKey
      const typing = event.target instanceof HTMLElement &&
        (event.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName))
      if (!(mod ? event.key.toLowerCase() === 'k' : event.key === '/' && !typing)) return
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return
      event.preventDefault()
      focusSearch()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      unregister()
      window.removeEventListener('keydown', onKey)
    }
  }, [])
}
