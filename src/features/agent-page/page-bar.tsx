import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { Back, BarFade, PageTop } from '@/ui/bar'
import { useIsWide } from '@/lib/use-media'
import { Rail } from '@/ui/rail'
import { WindowControlsGap } from '@/ui/titlebar'

// The bar over a page that scrolls: an agent's page, All agents, an agent's
// chats, Made, and Settings. Like a chat's header it isn't a bar at all.
// Nothing spans the screen: the way back and the page's buttons float as
// soft glass, and the page dissolves into its own top before it reaches them
// (BarFade). Once the large title has gone under, a small one stands between
// them, on ground that's whole there.
//
// One place. Short of the sidebar's width the row spans the screen, whatever
// column the page under it keeps: the way back 16px in from the leading edge
// and the page's buttons 16px in from the trailing one, in a row as tall as a
// chat's (56px, the round 6px down), with the small title in the middle of
// the screen. So from one screen to the next the way back never moves, on a
// phone or on a tablet held upright. Beside the sidebar there's no walking
// from screen to screen, and the row is the page's own column (40rem unless
// the page says otherwise), the buttons 4px outside its 20px text line.
//
// Its buttons that are icons are `GlassButton`s (several: one `GlassGroup`);
// one that's a word is a `GlassWord`. On an iPhone that folds the icons stand
// at the side of the screen (src/ui/rail.tsx), and a bar left with nothing in
// its row is shorter; one with a word in it (Edit) keeps its height.

export function PageBar({
  title,
  under,
  back,
  trailing,
  words,
  light,
  column = 640,
}: {
  title: string
  /** The large title has gone under the bar. */
  under: boolean
  /** The way back: a place (`href`) or something to do (`onClick`). `to` is where, said after "Back to". */
  back?: { to?: string } & ({ href: string; onClick?: never } | { href?: never; onClick: () => void })
  /** The bar's buttons that are icons. */
  trailing?: ReactNode
  /** A button that's a word (Edit), after them. */
  words?: ReactNode
  /**
   * Whatever light the page has behind its top, as the page lays it out under the bar: the dissolve is the
   * top of that page drawn again, so at rest it can't be told from the page itself.
   */
  light?: ReactNode
  /** The width of the page's column at the default text size, where it isn't 40rem: 960 for one of 60rem. */
  column?: 640 | 960
}) {
  // (Spanning the screen, the row leaves the window's own buttons all the room they ask for; in a column
  // beside the sidebar, only what the column's margin doesn't already leave.)
  const gapColumn = useIsWide() ? column : undefined
  // What the page's light looks like under the bar, laid out as the page is, within its sides and from
  // where the row ends, so what's drawn lands exactly on what it's a copy of.
  const ground = light && (
    <div className="safe-top safe-x">
      <div className="h-(--row)" />
      {light}
    </div>
  )
  return (
    <>
      <PageTop />
      {/* Only the row takes touches; the dissolve below it lets them through to the page.
          (--row is the row's height: the desktop app's is its title bar's, and with the buttons at the side
          and nothing left in it, it's only the small title's.) */}
      <header
        className={cn(
          'pointer-events-none sticky top-0 z-20 safe-top @container [--row:3.5rem] desktop:[--row:var(--titlebar-h)]',
          !words && 'rail:[--row:2.25rem]',
        )}
      >
        {/* At rest: whole behind the buttons, then gone by where the page's first line rests, 8px under the
            row (a 20px run), so it can't be seen. Once the page has scrolled, a chat's: whole to the foot of
            the row, where the small title stands, and gone over the next 40px, so nothing that passes is
            left half read under a button. Edge to edge, past the sides the page itself keeps clear of. */}
        <BarFade
          deepens
          className="-z-10 right-[calc(-1*var(--edge-right))] left-[calc(-1*var(--edge-left))] [--foot:calc(env(safe-area-inset-top)+var(--row))] [--run:1.25rem] [--whole:calc(var(--foot)-0.375rem)]"
        >
          {ground}
        </BarFade>
        <div
          className={cn(
            'pointer-events-auto relative mx-auto flex h-(--row) items-center gap-2 px-4',
            // (All agents' text line is 32px in beside the sidebar.)
            column === 960 ? 'wide:max-w-[60rem] wide:px-7' : 'wide:max-w-[40rem]',
          )}
        >
          {/* The two sides take equal shares, so the title is in the middle of the screen for as long as it
              fits there, and has all the room between them when it doesn't. */}
          <div className="flex flex-1 basis-0 items-center">
            <WindowControlsGap side="start" column={gapColumn} />
            {back && (
              <Rail lead>
                <Back {...back} />
              </Rail>
            )}
          </div>
          <span
            aria-hidden
            className={cn(
              'pointer-events-none min-w-0 truncate text-center text-body font-semibold tracking-[-0.015em]',
              // It rises into place as the large one goes under. (`translate`, which is what translate-y-1
              // sets: it isn't `transform`. Under reduced motion styles.css cuts every transition short, so
              // it's simply there.)
              'transition-[opacity,translate] duration-300 ease-[var(--ease-out)]',
              under ? 'translate-y-0 opacity-100' : 'translate-y-1 opacity-0',
            )}
          >
            {title}
          </span>
          {/* (The gap is only there between two things that are in the row.) */}
          <div className="flex flex-1 basis-0 items-center justify-end gap-2">
            <Rail>{trailing}</Rail>
            {words && <span className="flex flex-none">{words}</span>}
            <WindowControlsGap side="end" column={gapColumn} flexGap={8} />
          </div>
        </div>
      </header>
    </>
  )
}
