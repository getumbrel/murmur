import { cn } from '@/lib/cn'

/** A list's name on Home and in the sidebar: "Needs you", "Chats". */
export function SectionTitle({ children, className, compact }: { children: string; className?: string; compact?: boolean }) {
  return (
    <h2 className={cn('font-semibold text-ink-2', compact ? 'pb-1.5 text-caption' : 'pb-2 text-footnote', className)}>
      {children}
    </h2>
  )
}
