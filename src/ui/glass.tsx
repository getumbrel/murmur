import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { cn } from '@/lib/cn'

// Controls that float. A bar that spans the screen is a strip of frost over
// everything under it; these are single lifted things, so what's being read
// runs on beneath them to the edge of the screen. One surface (`soft-glass`,
// styles.css) in three tones:
//   glass   the way to somewhere (back, settings, search)
//   tint    something to do with this agent, in its colour (call)
//   accent  the one thing the screen is for (new chat)
//
// One in a bar is 44px. The desktop app's title bar can be shorter than a
// phone's row, so there `--bar-control` says what it has room for
// (styles.css, "Desktop window chrome"); it's unset everywhere else.

/** As tall as a bar's controls are. */
export const BAR_H = 'h-[var(--bar-control,2.75rem)]'
/** A bar's round: as wide as it's tall. */
export const BAR_ROUND = 'size-[var(--bar-control,2.75rem)]'

export type GlassTone = 'glass' | 'tint' | 'accent'

const tones: Record<GlassTone, string> = {
  // Under a pointer each steps a little toward the ink (darker in light, lighter in dark), as fills do.
  glass: 'soft-glass text-ink hover:bg-[color-mix(in_oklab,var(--glass-soft),var(--ink)_6%)]',
  // (`keeps-tone`: at the side of a folding iPhone, where a bar's buttons stand as plain rounds, one in a
  // colour keeps it. styles.css, "The shape of the window".)
  tint: 'keeps-tone bg-accent-soft text-accent hover:bg-[color-mix(in_oklab,var(--accent-soft),var(--accent)_8%)]',
  accent:
    'keeps-tone bg-accent text-accent-ink shadow-[0_1px_2px_hsl(var(--shadow-color)/0.1),0_8px_20px_-8px_var(--accent)] hover:brightness-105 active:brightness-95',
}

/** The classes of a floating round control, for a link or anything else that isn't a `GlassButton`. */
export const glassControl = (tone: GlassTone = 'glass', className?: string) =>
  cn(
    'pressable touch-target relative inline-flex flex-none items-center justify-center rounded-full select-none',
    'disabled:pointer-events-none disabled:opacity-40',
    tones[tone],
    className,
  )

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string
  tone?: GlassTone
  /** 44px in a bar, 40px inside a card, 52px for the one at the foot of a screen. */
  size?: 'sm' | 'md' | 'lg'
}

/** A round button that floats: 44px unless said otherwise. */
export const GlassButton = forwardRef<HTMLButtonElement, Props>(function GlassButton(
  { label, tone = 'glass', size = 'md', className, children, ...props },
  ref,
) {
  return (
    <button
      type="button"
      ref={ref}
      aria-label={label}
      title={label}
      className={glassControl(tone, cn(size === 'sm' && 'size-10', size === 'md' && BAR_ROUND, size === 'lg' && 'size-13', className))}
      {...props}
    >
      {children}
    </button>
  )
})

/**
 * A bar's button that's a word (Edit): a capsule of the same soft glass, as tall as the round buttons it
 * sits beside, its word in the ink as their glyphs are.
 */
export const GlassWord = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(function GlassWord(
  { className, children, ...props },
  ref,
) {
  return (
    <button
      type="button"
      ref={ref}
      className={glassControl('glass', cn(BAR_H, 'px-4 text-subhead font-medium tracking-[-0.01em]', className))}
      {...props}
    >
      {children}
    </button>
  )
})

/**
 * Two or three buttons in one floating capsule (a chat's Call and New chat). Its children are plain
 * `IconButton`s at their 44px; the capsule is the surface, so they bring no fill of their own until pressed.
 * At the side of a folding iPhone the capsule comes apart and each stands as its own round (styles.css).
 */
export function GlassGroup({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'soft-glass flex flex-none items-center rounded-full text-ink',
        BAR_H,
        // Its 44px buttons are as tall as it is, wherever a bar is shorter.
        '[&>.size-11]:size-[var(--bar-control,2.75rem)]',
        // (The smallest phone at the largest text: they stand closer, never under 44px, so a name beside them keeps its room.)
        '@max-[17rem]:[&>.size-11]:w-[max(2.25rem,44px)]',
        className,
      )}
    >
      {children}
    </div>
  )
}
