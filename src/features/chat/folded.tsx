import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/cn'

/** Words on a card, as they're written. Long ones fold after a few `lines` ("line-clamp-4"), with Show more. */
export function Folded({ as: Tag = 'p', lines, className, children }: { as?: 'p' | 'pre'; lines: string; className: string; children: ReactNode }) {
  const ref = useRef<HTMLParagraphElement & HTMLPreElement>(null)
  const [open, setOpen] = useState(false)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (el && !open) setClipped(el.scrollHeight > el.clientHeight + 1)
  }, [children, open])
  return (
    <>
      <Tag ref={ref} className={cn('whitespace-pre-wrap', className, !open && lines)}>
        {children}
      </Tag>
      {(clipped || open) && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="relative mt-1 text-footnote font-medium text-ink-2 select-none hover:text-ink after:absolute after:-inset-x-2 after:-inset-y-3"
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </>
  )
}
