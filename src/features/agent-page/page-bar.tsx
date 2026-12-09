import type { ReactNode } from 'react'
import { Link } from 'wouter'
import { ChevronLeft } from 'lucide-react'
import { cn } from '@/lib/cn'
import { Rail } from '@/ui/rail'
import { WindowControlsGap } from '@/ui/titlebar'

// The bar over an agent's page and over All agents: a back chevron on phones,
// frosted glass once anything scrolls under it (the status bar's strip on a
// home-screen iPhone included), and a small centred title that takes over
// once the big one has gone under too, iOS style. On an iPhone that folds its
// buttons stand at the side of the screen (src/ui/rail.tsx), and a bar left
// with nothing in its row is shorter; one with a word in it (Edit) keeps its height.

export function PageBar({
  title,
  scrolled,
  under,
  back,
  trailing,
  words,
}: {
  title: string
  /** Something has scrolled under the bar. */
  scrolled: boolean
  /** The large title has gone under the bar. */
  under: boolean
  /** Where back goes (phones only). */
  back?: { href: string; label: string }
  /** The bar's buttons that are icons. */
  trailing?: ReactNode
  /** A button that's a word (Edit), after them: the small title keeps clear of both, on both sides. */
  words?: ReactNode
}) {
  return (
    <header className="sticky top-0 z-20 safe-top @container">
      {/* The glass is a layer behind the row, not the bar's own: a frosted box holds what's fixed inside it,
          and the bar's buttons are fixed to the side of the screen on an iPhone that folds. */}
      <div
        aria-hidden
        className={cn(
          'absolute inset-0 -z-10 transition-[background-color,box-shadow] duration-300',
          scrolled ? 'glass hairline-b' : 'bg-transparent',
        )}
      />
      {/* The chevron's stroke sits on the page's 20px line, its 44px button around it. */}
      <div
        className={cn(
          'relative mx-auto flex h-13 max-w-[46rem] items-center justify-between px-1.5 desktop:h-(--titlebar-h)',
          !words && 'rail:h-9',
        )}
      >
        <div className="flex items-center">
          <WindowControlsGap side="start" column={736} />
          {back ? (
            <Rail lead>
              <Link
                href={back.href}
                aria-label={back.label}
                className="pressable relative z-10 flex size-11 flex-none items-center rounded-full pl-1.5 text-accent hover:bg-fill-1"
              >
                <ChevronLeft size={26} strokeWidth={2} aria-hidden />
              </Link>
            </Rail>
          ) : (
            <span className="size-11 rail:hidden" />
          )}
        </div>
        <span
          aria-hidden
          className={cn(
            'pointer-events-none absolute truncate text-center text-body font-semibold tracking-[-0.015em]',
            words ? 'inset-x-27' : 'inset-x-16',
            'transition-[opacity,transform] duration-300 ease-[var(--ease-out)]',
            under ? 'translate-y-0 opacity-100' : 'translate-y-1 opacity-0',
          )}
        >
          {title}
        </span>
        <div className="relative z-10 flex min-w-11 items-center justify-end">
          <Rail>{trailing}</Rail>
          {words}
          <WindowControlsGap side="end" column={736} />
        </div>
      </div>
    </header>
  )
}
