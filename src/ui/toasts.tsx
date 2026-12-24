import { useLayoutEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { Toaster } from 'sonner'

const icons = { close: <X size={15} strokeWidth={2} aria-hidden /> }

export function Toasts({ inset = 0 }: { inset?: number }) {
  const host = useRef<HTMLDivElement>(null)
  const previous = useRef<HTMLElement | null>(null)
  const focused = useRef<HTMLElement | null>(null)
  const [expanded, setExpanded] = useState(false)
  function restore() {
    setExpanded(false)
    previous.current?.focus({ preventScroll: true })
    previous.current = focused.current = null
  }

  useLayoutEffect(() => {
    const el = host.current!
    const update = () => {
      // Just the actions belong in the tab order. Alt+T can still focus the list.
      for (const toast of el.querySelectorAll<HTMLElement>('[data-sonner-toast]')) {
        toast.tabIndex = -1
        // Even expanded, Sonner only shows the newest few.
        const hidden = toast.dataset.visible === 'false' || toast.dataset.removed === 'true'
        if (hidden && toast.contains(document.activeElement)) restore()
        toast.inert = hidden
      }
      if (focused.current && !focused.current.isConnected && document.activeElement === document.body) restore()
    }
    update()
    const observer = new MutationObserver(update)
    observer.observe(el, { childList: true, subtree: true, attributeFilter: ['data-visible', 'data-removed'] })
    return () => observer.disconnect()
  }, [])

  return (
    <div
      ref={host}
      onFocusCapture={(event) => {
        // Sonner otherwise moves focus back to the entry point even on an ordinary Tab out.
        event.stopPropagation()
        // Keep the action in sight even if another notice arrives over it.
        setExpanded(true)
        if (!event.currentTarget.contains(event.relatedTarget)) {
          previous.current = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null
        }
        focused.current = event.target
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false)
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
          previous.current = focused.current = null
        }
      }}
      onKeyDownCapture={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          restore()
        }
      }}
    >
      <Toaster
        expand={expanded}
        position="top-center"
        icons={icons}
        toastOptions={{ className: 'murmur-toast', closeButtonAriaLabel: 'Dismiss' }}
        style={inset ? { left: `calc(${inset}px + var(--edge-left))` } : undefined}
      />
    </div>
  )
}
