import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { Button } from './button'

/** What stands where something couldn’t be read, so nobody takes it for empty: what that is, and a way to ask again. */
export function CantLoad({ onRetry, className, children }: { onRetry: () => unknown; className?: string; children: ReactNode }) {
  return (
    <div className={cn('flex flex-col items-center px-6 py-10 text-center', className)}>
      <p className="max-w-80 text-subhead text-balance text-ink-2">{children}</p>
      <Button variant="secondary" size="sm" className="mt-4" onClick={() => void onRetry()}>
        Try again
      </Button>
    </div>
  )
}
