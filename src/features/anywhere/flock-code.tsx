import { forwardRef, type CSSProperties, type Ref } from 'react'
import { MurmurMark } from '@/ui/brand'
import { INK, QUIET, type Layout } from './code-art'
import './flock-code.css'

// The code, still: what a camera reads (code-art.ts has the plan, flight.ts
// the flock that lands it and lifts it off). A paper tile in both themes, on a
// soft halo that breathes outside the quiet zone; the ink; and the two buddies
// in the cleared middle, blinking and glancing about. Nothing inside the tile
// moves but them.

export type CodeTileProps = {
  /** The code's plan; none while it's on its way (the paper alone, the birds wheeling over it). */
  art?: Layout | null
  /** The tile's side, in px. */
  size: number
  /** Run out: the ink drains to grey and blurs, so it can't be scanned, and the buddies doze. */
  expired?: boolean
  /** The buddies in the middle: `wide` as a device arrives. */
  expression?: 'wide' | 'happy' | 'asleep'
  /** No breathing halo, no blinking (exports, the scan gate's own stills). */
  still?: boolean
  inkRef?: Ref<SVGSVGElement>
  paperRef?: Ref<HTMLDivElement>
  markRef?: Ref<HTMLDivElement>
  className?: string
  style?: CSSProperties
}

export const CodeTile = forwardRef<HTMLDivElement, CodeTileProps>(function CodeTile(
  { art, size, expired, expression, still, inkRef, paperRef, markRef, className, style },
  ref,
) {
  const units = art ? art.n + QUIET * 2 : 53
  const u = size / units
  const hole = art?.hole
  // The mark fills the hole less a module of clear space all round.
  const room = hole ? { w: (hole.w - 2) * u, h: (hole.h - 2) * u } : null
  const markHeight = room ? Math.min(room.h, room.w / 1.431) : 0
  return (
    <div
      ref={ref}
      className={['flock-code', className].filter(Boolean).join(' ')}
      data-expired={expired || undefined}
      data-still={still || undefined}
      style={{ width: size, height: size, '--code-radius': `${Math.round(size * 0.09)}px`, ...style } as CSSProperties}
    >
      <div className="flock-code-halo" aria-hidden />
      <div ref={paperRef} className="flock-code-paper" aria-hidden />
      {art && (
        <svg
          ref={inkRef}
          className="flock-code-ink"
          viewBox={`${-QUIET} ${-QUIET} ${units} ${units}`}
          width={size}
          height={size}
          role="img"
          aria-label="A code"
          shapeRendering="geometricPrecision"
        >
          <path d={art.ink} fill={INK} />
          <path d={art.finders} fill={INK} fillRule="evenodd" />
        </svg>
      )}
      {art && hole && room && (
        <div
          ref={markRef}
          className="flock-code-mark"
          style={{ left: (QUIET + hole.x + 1) * u, top: (QUIET + hole.y + 1) * u, width: room.w, height: room.h }}
        >
          <MurmurMark size={markHeight} theme="light" still={still} glance={!still && !expired} expression={expired ? 'asleep' : expression} label="" />
        </div>
      )}
    </div>
  )
})
