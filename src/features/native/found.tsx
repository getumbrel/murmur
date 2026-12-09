import { useId } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, Globe } from 'lucide-react'
import { Button } from '@/ui/button'
import { UmbrelIcon } from '@/ui/brand'
import { IconChip, ServerIcon } from '@/ui/icons'
import { cn } from '@/lib/cn'
import { Note } from '@/features/connection/fields'
import type { Device, Found, Where } from './relay'
import { choiceWords, currentWords, murmurWords, openWords, signInWords } from './words'

// What looking found. One Murmur is the screen: a raised card with where it
// is in the person's words and one button to open it, and a quiet line when
// it asks who you are first, so the sign-in that follows isn't a surprise.
// Several stack as smaller cards, each with its own Open, an Umbrel's first.
// There the choice is the one thing on screen, so each card is only what
// tells it from the others.


export type FoundCardsProps = {
  found: Found[]
  device?: Device
  /** The Murmur this device opens already, when looking for a different one finds it too. */
  current?: string
  /** The one being opened, by its origin… */
  opening?: string
  /** …and it has: its button says so before the app takes over. */
  opened?: boolean
  /** Why the last try didn't work, under that Murmur's button. */
  note?: { origin: string; words: string }
  onOpen: (found: Found) => void
  /** How long the first card waits before it rises: a moment for the title, or hardly any as the Buddy makes way for it. */
  after?: number
  /** The one card's Open is elsewhere (with the screen's buttons, on the half of a folding iPhone that lies flat). */
  apart?: boolean
}

export function FoundCards({ found, device, current, opening, opened, note, onOpen, after = 0.12, apart }: FoundCardsProps) {
  const one = found.length === 1
  return (
    <div className="space-y-3">
      {found.map((f, i) => {
        const mine = opening === f.origin
        const locked = !!opening && !mine
        const card = {
          found: f,
          words: one ? murmurWords(f) : choiceWords(f, found),
          name: openWords(f, found),
          quiet: f.origin === current ? currentWords(device) : one && f.signIn ? signInWords(f) : undefined,
          busy: mine && !opened,
          done: mine && !!opened,
          locked,
          note: note?.origin === f.origin ? note.words : undefined,
          onOpen: () => onOpen(f),
          apart,
        }
        return (
          // Its entrance is a stylesheet's (shell.css, found-rise), the one thing that ever sets this box's opacity: it
          // holds the first frame from the moment the card is in the page, so the card's first painted frame is the
          // first frame of its rise. Stepping back while another opens is the box inside, a different owner.
          <div key={f.origin} className="found-rise" style={{ animationDelay: `${after + i * 0.07}s` }}>
            <div className={dim(locked)} inert={locked}>
              {one ? <OnlyCard {...card} /> : <StackedCard {...card} />}
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** While one Murmur opens, the others step back and can't be pressed. */
const dim = (on: boolean) => cn('transition-opacity duration-200', on && 'pointer-events-none opacity-50')

type CardProps = {
  found: Found
  /** What it's called here, and what's under that. */
  words: { title: string; detail?: string }
  /** Its Open button's full name for a screen reader. */
  name: string
  /** Under the button: signing in comes next, or it's the one already in use. */
  quiet?: string
  busy: boolean
  done: boolean
  locked: boolean
  note?: string
  onOpen: () => void
  apart?: boolean
}

const raised = 'rounded-2xl bg-elevated shadow-float ring-1 ring-line-strong ring-inset'

/** The only Murmur found: the screen's one thing, centred, with the screen's one button. */
function OnlyCard({ found: f, words: { title, detail }, quiet, busy, done, note, onOpen, apart }: CardProps) {
  const titleId = useId()
  return (
    <section aria-labelledby={titleId} className={cn('flex flex-col items-center p-5 pt-7 text-center', raised)}>
      <Picture where={f.where} size={64} />
      <h2 id={titleId} className="mt-4 max-w-full text-title font-semibold tracking-[-0.02em] break-words">
        {title}
      </h2>
      {detail && <p className="mt-0.5 max-w-full text-subhead break-words text-ink-2">{detail}</p>}
      {!apart && <OpenButton size="lg" className="mt-6" busy={busy} done={done} onClick={onOpen} label="Open Murmur" />}
      {quiet && <p className={cn('text-footnote text-balance text-ink-2', apart ? 'mt-2' : 'mt-3')}>{quiet}</p>}
      <Note tone="danger">{note}</Note>
    </section>
  )
}

/** One of several: the same card, small enough that they all fit, the choice between them plain. */
function StackedCard({ found: f, words: { title, detail }, name, quiet, busy, done, locked, note, onOpen }: CardProps) {
  const titleId = useId()
  return (
    <section aria-labelledby={titleId} className={cn('p-4', raised)}>
      <div className="flex items-center gap-3.5">
        <Picture where={f.where} size={44} />
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="truncate text-body font-semibold tracking-[-0.01em]">
            {title}
          </h2>
          {detail && <p className="truncate text-footnote text-ink-2">{detail}</p>}
        </div>
        <OpenButton size="md" busy={busy} done={done} disabled={locked} onClick={onOpen} label="Open" name={name} />
      </div>
      {/* Under the row, on its text column, where there's room for a sentence. */}
      {quiet && <p className="mt-2 pl-[3.625rem] text-footnote text-pretty text-ink-2">{quiet}</p>}
      {/* (A Note brings its own 16px.) */}
      <div className="pl-[2.625rem]">
        <Note tone="danger">{note}</Note>
      </div>
    </section>
  )
}

/** Where a Murmur is, as a picture: umbrelOS's own icon for an Umbrel; anywhere else, a computer on Murmur's chip, never dressed as an Umbrel. */
export function Picture({ where, size }: { where: Where; size: number }) {
  // (One a code led to isn't a computer at an address: it's wherever the person is.)
  return where === 'umbrel' ? <UmbrelIcon size={size} /> : <IconChip icon={where === 'anywhere' ? Globe : ServerIcon} size={size} />
}

/** A button that opens a Murmur: a spinner while the app asks, then a green tick before it takes over. */
export function OpenButton({
  label,
  name,
  size,
  busy,
  done,
  disabled,
  onClick,
  className,
  type = 'button',
}: {
  label: string
  /** Its full name for a screen reader, where the label alone doesn't say which. */
  name?: string
  size: 'md' | 'lg'
  busy: boolean
  done: boolean
  disabled?: boolean
  onClick?: () => void
  className?: string
  type?: 'button' | 'submit'
}) {
  return (
    <Button
      type={type}
      size={size}
      variant="accent"
      loading={busy && !done}
      disabled={disabled && !done}
      onClick={done ? undefined : onClick}
      aria-label={done ? 'Connected' : name}
      className={cn('flex-none', className, done && 'bg-success! text-accent-ink! opacity-100!')}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={done ? 'done' : 'open'}
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.9 }}
          transition={{ duration: 0.2 }}
          className="inline-flex items-center gap-2"
        >
          {done ? (
            <>
              <Check size={18} strokeWidth={2.5} /> {size === 'lg' && 'Connected'}
            </>
          ) : (
            label
          )}
        </motion.span>
      </AnimatePresence>
    </Button>
  )
}
