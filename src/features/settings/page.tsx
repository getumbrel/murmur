import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { PageBar } from '@/features/agent-page/page-bar'
import '@/ui/icons.css'

// Settings chrome: a large title that hands off to a small centred one once
// it has scrolled under, iOS style, under the same bar every page has
// (features/agent-page/page-bar.tsx): the way back is its round of soft glass,
// and the page dissolves before it reaches it.

export function Page({
  title,
  back,
  children,
}: {
  title: string
  /** `label` is where back goes ("Murmur", "Settings"): it's said after "Back to". */
  back?: { label?: string; onClick: () => void }
  children: ReactNode
}) {
  const page = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const [under, setUnder] = useState(false)
  // Measured against the bar itself, so the status bar's inset and a larger text size both count.
  const measure = useCallback(() => {
    const bar = page.current?.querySelector(':scope > header')
    if (bar && heading.current) setUnder(heading.current.getBoundingClientRect().bottom <= bar.getBoundingClientRect().bottom + 0.5)
  }, [])
  useLayoutEffect(measure, [measure])
  // Rotating a phone or resizing a window moves the title without a scroll.
  useEffect(() => {
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [measure])
  return (
    <div ref={page} className="h-dvh overflow-y-auto overscroll-contain bg-bg safe-x" onScroll={measure}>
      {/* The way back is the chevron alone, as everywhere; where it goes is said out loud. */}
      <PageBar title={title} under={under} back={back && { to: back.label, onClick: back.onClick }} />
      {/* The app's one page gutter (px-5), the same as Home and the sheets. */}
      <div className="mx-auto w-full max-w-[40rem] px-5 pb-[max(40px,env(safe-area-inset-bottom))]">
        <h1 ref={heading} className="pt-2 pb-6 text-large font-semibold tracking-[-0.02em] md:pt-6">
          {title}
        </h1>
        <div className="space-y-8">{children}</div>
      </div>
    </div>
  )
}

/**
 * The leading tile for a list row: a 29px lit chip (src/ui/icons.tsx) with a
 * 19px glyph, its 7px corners the same as the Umbrel and Murmur app icons it
 * sits among. Colour belongs to the agents, so Settings uses the app's accent
 * rather than a hue per row.
 */
export function Tile({ children }: { children: ReactNode }) {
  return (
    <span className="mi-chip size-[29px] rounded-[7px]" aria-hidden>
      {children}
    </span>
  )
}
