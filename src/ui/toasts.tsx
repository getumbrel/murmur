import { useLayoutEffect, useRef } from 'react'
import { Toaster } from 'sonner'

export function Toasts({ inset = 0 }: { inset?: number }) {
  const host = useRef<HTMLDivElement>(null)
  const previous = useRef<HTMLElement | null>(null)
  const focused = useRef<HTMLElement | null>(null)
  function restore() {
    previous.current?.focus({ preventScroll: true })
    previous.current = focused.current = null
  }

  useLayoutEffect(() => {
    const el = host.current!
    const update = () => {
      // Just the actions belong in the tab order. Alt+T can still focus the list.
      for (const toast of el.querySelectorAll<HTMLElement>('[data-sonner-toast]')) toast.tabIndex = -1
      if (focused.current && !focused.current.isConnected && document.activeElement === document.body) restore()
    }
    update()
    const observer = new MutationObserver(update)
    observer.observe(el, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [])

  return (
    <div
      ref={host}
      onFocusCapture={(event) => {
        // Sonner otherwise moves focus back to the entry point even on an ordinary Tab out.
        event.stopPropagation()
        if (!event.currentTarget.contains(event.relatedTarget)) {
          previous.current = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null
        }
        focused.current = event.target
      }}
      onBlurCapture={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
          previous.current = focused.current = null
        }
      }}
      onKeyDownCapture={(event) => {
        if (event.key === 'Escape') restore()
      }}
    >
      <Toaster
        position="top-center"
        toastOptions={{ className: 'murmur-toast' }}
        style={inset ? { left: `calc(${inset}px + var(--edge-left))` } : undefined}
      />
    </div>
  )
}
