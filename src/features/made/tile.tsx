import { useRef, type CSSProperties } from 'react'
import { cn } from '@/lib/cn'
import { kindName } from '@/features/media/blocks'
import type { Thing } from '@/state/made'
import { Face } from './face'

/** The corner of a tile, which a picture opening full screen grows out of. */
export const TILE_RADIUS = 14

export const keyOf = (thing: Thing) => `${thing.agentId}|${thing.path}`

/** What it is, in a word, for a screen reader: "picture", "page", "spreadsheet". */
export function kindOf(thing: Thing) {
  if (thing.face === 'picture') return 'picture'
  if (thing.face === 'video') return 'video'
  if (thing.face === 'audio') return 'recording'
  if (thing.face === 'page') return 'page'
  const kind = kindName(thing.path)
  return kind === kind.toUpperCase() ? kind : kind.toLowerCase()
}

type Props = {
  thing: Thing
  onOpen: (thing: Thing, face: HTMLElement) => void
  /** Its name under it. Off where the row is too small to hold one. */
  named?: boolean
  /** Its agent's colour, where things from several agents sit together. */
  hue?: number
  className?: string
}

/** Something an agent made: its face, its name under it, and a tap opens it. */
export function Tile({ thing, onOpen, named = true, hue, className }: Props) {
  const face = useRef<HTMLSpanElement>(null)
  return (
    <button
      type="button"
      data-thing={keyOf(thing)}
      onClick={() => face.current && onOpen(thing, face.current)}
      aria-label={`${thing.label}, ${kindOf(thing)}`}
      className={cn(
        'pressable group block w-full min-w-0 text-left outline-offset-4',
        hue != null && 'hue-scope',
        className,
      )}
      style={hue != null ? ({ '--hue': hue } as CSSProperties) : undefined}
    >
      <span
        ref={face}
        data-face
        className="relative block aspect-square overflow-hidden bg-fill-1 ring-[0.5px] ring-line transition-[filter] duration-150 group-hover:brightness-[0.96]"
        style={{ borderRadius: TILE_RADIUS }}
      >
        <Face thing={thing} />
      </span>
      {named && <span className="mt-1.5 block truncate px-0.5 text-footnote text-ink">{thing.label}</span>}
    </button>
  )
}
