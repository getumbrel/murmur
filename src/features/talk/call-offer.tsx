import type { CSSProperties } from 'react'
import { Phone } from 'lucide-react'
import { Sheet } from '@/ui/sheet'
import { Button } from '@/ui/button'
import { Buddy } from '@/ui/buddy'

/**
 * A chat opened to call by something that wasn't a tap (a link, a shortcut): a phone only lets a call
 * make sound from a tap, so the call is offered, one tap away. The agent's face, the question and the
 * button, and nothing else: whatever is true about the connection is SecureSheet's to say.
 */
export function CallOffer({
  open,
  onOpenChange,
  agent,
  onStart,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  agent?: { id: string; name: string; hue: number }
  /** Gets where the button is, so the call can grow from it. */
  onStart: (from: { x: number; y: number }) => void
}) {
  const name = agent?.name ?? 'your agent'
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={`Call ${name}?`}
      hideTitle
      width={360}
      className="hue-scope"
      style={{ '--hue': agent?.hue ?? 278 } as CSSProperties}
    >
      <div className="flex flex-col items-center pb-1 text-center">
        {/* Its soft light stays inside its own box: a sheet's scroller would clip it flat. */}
        <div className="relative -mt-3 grid place-items-center p-6">
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0 rounded-full bg-[radial-gradient(closest-side,var(--accent-soft),transparent)]"
          />
          <span className="relative">
            <Buddy hue={agent?.hue ?? 278} size={80} state="idle" seed={agent?.id} />
          </span>
        </div>
        {/* (The sheet is already named this for a screen reader.) */}
        <p aria-hidden className="mt-1 max-w-full text-title font-semibold tracking-[-0.02em] text-balance [overflow-wrap:anywhere]">
          Call {name}?
        </p>
        <Button
          variant="accent"
          size="lg"
          className="mt-6"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            onStart({ x: r.left + r.width / 2, y: r.top + r.height / 2 })
          }}
        >
          <Phone size={18} strokeWidth={2} aria-hidden />
          Call
        </Button>
      </div>
    </Sheet>
  )
}
