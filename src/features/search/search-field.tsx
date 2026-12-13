import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, type InputHTMLAttributes } from 'react'
import { Search, X } from 'lucide-react'
import { Spinner } from '@/ui/spinner'
import { cn } from '@/lib/cn'

// The rounded search well: a magnifier, the text, and a clear button (or a
// small spinner while results are on their way). At the foot of Home it's a
// capsule of soft glass instead (`look="glass"`), as tall as the button beside
// it: the list runs on under it, and a tap makes it the field it already is.

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'size'> & {
  value: string
  onValueChange: (value: string) => void
  /** Results are on their way. */
  busy?: boolean
  size?: 'md' | 'sm'
  /** `glass`: the 52px floating capsule at the foot of Home (`size` doesn't apply). */
  look?: 'well' | 'glass'
}

export const SearchField = forwardRef<HTMLInputElement, Props>(function SearchField(
  { value, onValueChange, busy, size = 'md', look = 'well', className, placeholder = 'Search chats', ...props },
  ref,
) {
  const input = useRef<HTMLInputElement>(null)
  useImperativeHandle(ref, () => input.current!, [])
  useLayoutEffect(() => {
    const field = input.current
    // End editing before the field leaves the page. On a folding phone the replacement
    // field is in the sidebar and WebKit can leave the old keyboard's toolbar behind.
    return () => field?.blur()
  }, [])
  const glass = look === 'glass'
  const sm = size === 'sm' && !glass
  return (
    <label className={cn('relative flex min-w-0 flex-1 items-center', className)}>
      <Search
        size={glass ? 18 : sm ? 15 : 17}
        strokeWidth={2}
        aria-hidden
        // In the sidebar the magnifier's ink lands on the 24px content line.
        className={cn('pointer-events-none absolute z-10 text-ink-3', glass ? 'start-4.5' : sm ? 'start-3.5' : 'start-3')}
      />
      <input
        ref={input}
        data-chat-search={glass ? 'roomy' : sm ? 'compact' : undefined}
        type="search"
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="search"
        className={cn(
          'w-full text-ink outline-none placeholder:text-ink-3',
          '[&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden',
          glass
            ? // (No ring of its own: the glass has its hairline, and its shadow is the box-shadow a ring would replace.)
              'h-13 appearance-none rounded-full pe-12 ps-11.5 text-body soft-glass'
            : 'rounded-xl bg-fill-2 ring-1 ring-transparent ring-inset transition-[background-color,box-shadow] duration-200 focus:ring-line-strong',
          // 16px keeps iOS from zooming; the sidebar's mouse-first field can be smaller.
          !glass && (sm ? 'h-9 [@media(pointer:coarse)]:min-h-[44px] pe-8 ps-9 text-body pointer-fine:text-subhead' : 'h-10 pe-9 ps-9.5 text-body'),
        )}
        {...props}
      />
      <span className={cn('absolute grid place-items-center', glass ? 'end-3' : sm ? 'end-1' : 'end-1.5')}>
        {busy ? (
          <span className="grid size-7 animate-fade place-items-center text-ink-3">
            <Spinner size={14} />
          </span>
        ) : value ? (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => onValueChange('')}
            // Keep focus in the field.
            onPointerDown={(e) => e.preventDefault()}
            // 28px to look at, 44px to hit.
            className="pressable relative grid size-7 animate-fade place-items-center rounded-full text-ink-3 before:absolute before:inset-[min(-0.5rem,calc(50%-22px))] before:content-[''] hover:text-ink-2"
          >
            <span className="grid size-4.5 place-items-center rounded-full bg-ink-3 text-bg">
              <X size={11} strokeWidth={3} />
            </span>
          </button>
        ) : null}
      </span>
    </label>
  )
})
