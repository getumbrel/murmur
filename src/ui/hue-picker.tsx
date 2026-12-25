import type { ReactNode } from 'react'
import { HUES } from '@shared/hues.ts'
import { cn } from '@/lib/cn'

/** What each hue is called, for screen readers. */
const COLOUR_NAMES: Record<number, string> = {
  278: 'Violet',
  250: 'Blue',
  222: 'Sky',
  192: 'Teal',
  160: 'Green',
  128: 'Lime',
  82: 'Yellow',
  52: 'Orange',
  28: 'Red',
  4: 'Rose',
  338: 'Pink',
  308: 'Purple',
}

/** Murmur's colours, one to pick, each shown as what it would be the colour of. */
export function HuePicker({ hue: picked, onPick, children }: { hue: number; onPick: (hue: number) => void; children: (hue: number) => ReactNode }) {
  return (
    <div
      role="radiogroup"
      aria-label="Colour"
      className="grid grid-cols-6 justify-items-center gap-y-1 rounded-xl bg-fill-1 px-2 py-2"
    >
      {HUES.map((hue) => (
        <button
          key={hue}
          type="button"
          role="radio"
          aria-checked={hue === picked}
          aria-label={COLOUR_NAMES[hue] ?? 'Colour'}
          onClick={() => onPick(hue)}
          className="pressable relative grid size-11 place-items-center rounded-full [&_.buddy]:animate-none"
        >
          <span
            className={cn(
              // (`scale`, which is what scale-75 sets: it isn't `transform`.)
              'absolute inset-[5px] rounded-full border-2 transition-[opacity,scale] duration-300 ease-[var(--ease-out)]',
              hue === picked ? 'scale-100 opacity-100' : 'scale-75 opacity-0',
            )}
            style={{ borderColor: `oklch(0.66 0.17 ${hue})` }}
          />
          {children(hue)}
        </button>
      ))}
    </div>
  )
}
