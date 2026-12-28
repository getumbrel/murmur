import type { ReactNode } from 'react'
import { Check, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/cn'
import { haptic } from '@/lib/haptics'

// Grouped inset lists, the way Settings does it. Separators are inset to
// where the text starts (past the icon, when a row has one), so the left
// edge reads as one clean column and icons sit in their own gutter. Titles and
// footers sit 16px in, on the rows' text column; field Labels match.

export function ListGroup({
  title,
  footer,
  children,
  className,
}: {
  title?: string
  footer?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={cn('space-y-2', className)}>
      {title && <h3 className="px-4 text-footnote font-medium text-ink-2">{title}</h3>}
      <div className="list-group overflow-hidden rounded-xl bg-fill-1">{children}</div>
      {footer && <p className="px-4 text-footnote text-ink-3">{footer}</p>}
    </section>
  )
}

type RowProps = {
  icon?: ReactNode
  title: ReactNode
  subtitle?: ReactNode
  /** What it's set to, in words. A long one is cut short, never the title. */
  detail?: ReactNode
  /** What a tap does, in a word or two that are never cut. */
  action?: string
  onClick?: () => void
  chevron?: boolean
  destructive?: boolean
  trailing?: ReactNode
  className?: string
}

// Beside a detail, a title keeps its words, up to 5rem of them ("Username" is 4.7). With flex-1, a width isn't
// the size: it's how small the title may get, or its words when they're shorter.
const besideDetail = 'w-20 flex-1'

export function ListRow({ icon, title, subtitle, detail, action, onClick, chevron, destructive, trailing, className }: RowProps) {
  const Comp = onClick ? 'button' : 'div'
  return (
    <Comp
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      title={typeof title === 'string' ? title : undefined}
      data-has-icon={icon ? '' : undefined}
      className={cn(
        'flex min-h-13 w-full items-center gap-3 px-4 py-2.5 text-left',
        // The group clips its corners, so the focus ring sits inside the row.
        onClick && 'transition-colors select-none hover:bg-fill-1 focus-visible:-outline-offset-2 active:bg-fill-2',
        className,
      )}
    >
      {icon && <span className="flex size-7 flex-none items-center justify-center">{icon}</span>}
      <span className={detail ? besideDetail : 'min-w-0 flex-1'}>
        <span className={cn('block truncate text-body', destructive && 'text-danger')}>{title}</span>
        {subtitle && <span className="block truncate text-footnote text-ink-2">{subtitle}</span>}
      </span>
      {detail && <span className="truncate text-subhead text-ink-2">{detail}</span>}
      {action && <span className="flex-none text-subhead text-ink-2">{action}</span>}
      {trailing}
      {/* The glyph sits inside its box; nudge it so its stroke, not its box, meets the edge. */}
      {chevron && <ChevronRight size={18} className="-mr-1.5 flex-none text-ink-3" />}
    </Comp>
  )
}

/** A row you tick: a face, a name, where it is now if that matters, and a round check. */
export function CheckRow({
  on,
  onToggle,
  icon,
  title,
  subtitle,
  detail,
  disabled,
}: {
  on: boolean
  onToggle: () => void
  icon: ReactNode
  title: string
  subtitle?: ReactNode
  detail?: ReactNode
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      disabled={disabled}
      onClick={() => {
        haptic('select')
        onToggle()
      }}
      data-has-icon=""
      className="flex min-h-13 w-full items-center gap-3 px-4 py-2.5 text-left transition-colors select-none focus-visible:-outline-offset-2 enabled:hover:bg-fill-1 enabled:active:bg-fill-2 disabled:cursor-default"
    >
      <span className="flex size-7 flex-none items-center justify-center">{icon}</span>
      <span className={detail ? besideDetail : 'min-w-0 flex-1'}>
        <span className={cn('block truncate text-body', disabled && 'text-ink-3')}>{title}</span>
        {subtitle && <span className="block truncate text-footnote text-ink-2">{subtitle}</span>}
      </span>
      {detail && <span className="truncate text-footnote text-ink-3">{detail}</span>}
      <span
        className={cn(
          'grid size-6 flex-none place-items-center rounded-full transition-[background-color,box-shadow] duration-200',
          on ? 'bg-accent text-accent-ink' : 'ring-[1.5px] ring-line-strong ring-inset',
        )}
      >
        {on && <Check size={14} strokeWidth={3} className="animate-pop" />}
      </span>
    </button>
  )
}
