import { Fragment } from 'react'
import { Check, Copy } from 'lucide-react'
import { cn } from '@/lib/cn'
import { useCopy } from './use-copy'

/** A command to run elsewhere, with a way to copy it. */
export function CopyLine({ text, className }: { text: string; className?: string }) {
  const { copied, copy } = useCopy()
  return (
    <div className={cn('flex items-center gap-1 rounded-lg bg-fill-2 py-1 pr-1 pl-3', className)}>
      {/* Wraps after a space, a slash or a colon, never mid-word. */}
      <code className="min-w-0 flex-1 font-mono text-footnote text-ink">
        {text.split(/(?<=[ /:])/).map((part, i) => (
          <Fragment key={i}>
            {i > 0 && <wbr />}
            <span className="whitespace-nowrap">{part}</span>
          </Fragment>
        ))}
      </code>
      <button
        type="button"
        onClick={() => void copy(text)}
        aria-label={copied ? 'Copied' : 'Copy'}
        className="pressable touch-target grid size-7 flex-none place-items-center rounded-md text-ink-3 hover:bg-fill-2 hover:text-ink"
      >
        {copied ? <Check size={15} strokeWidth={2.5} className="text-success" /> : <Copy size={15} strokeWidth={2} />}
      </button>
    </div>
  )
}
