// The two places Home has for Murmur itself. Getting the app and updating
// Murmur share the same space, and fold away the same way.

import type { ReactNode } from 'react'
import { motion } from 'motion/react'
import { X } from 'lucide-react'
import { MurmurMark } from '@/ui/brand'
import type { linkOut } from '@/lib/device'

const ease = [0.16, 1, 0.3, 1] as const
type Words = { title: string; line: string }
type Link = ReturnType<typeof linkOut>

export function AppTile({ size, update }: { size: number; update?: boolean }) {
  return (
    <span className="relative flex-none">
      <span className="block overflow-hidden rounded-[8px] ring-[0.5px] ring-line">
        <MurmurMark tile size={size} label="" />
      </span>
      {/* As on an umbrelOS app icon, outside the tile's clip. The ring is the card's fill over the page. */}
      {update && (
        <span
          aria-hidden
          className="absolute -top-[3px] -right-[3px] size-[12px] rounded-full bg-accent shadow-[0_0_0_2px_var(--tile-fill,var(--fill-1)),0_0_0_2px_var(--bg)]"
        />
      )}
    </span>
  )
}

type CardProps = { glyph: ReactNode; words: Words } & ({ link: Link } | { onClick: () => void })

/** At the foot of the sidebar, above its signature. */
export function OfferCard(props: CardProps) {
  const className =
    'pressable flex w-full items-center gap-3 rounded-xl bg-fill-1 py-2.5 pr-3 pl-2.5 text-left select-none transition-colors duration-150 hover:bg-fill-2 focus-visible:-outline-offset-2 active:bg-fill-2'
  const content = (
    <>
      {/* Centred on the Buddies' 40px column, as All agents' glyph is. */}
      <span className="grid w-10 flex-none place-items-center text-accent">{props.glyph}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-footnote font-semibold tracking-[-0.01em] text-ink">{props.words.title}</span>
        <span className="block text-caption text-pretty text-ink-2">{props.words.line}</span>
      </span>
    </>
  )
  return (
    <motion.div
      className="flex-none overflow-hidden"
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: 'auto', opacity: 1, transition: { height: { type: 'spring', duration: 0.45, bounce: 0 }, opacity: { duration: 0.3, delay: 0.1 } } }}
      exit={{ height: 0, opacity: 0, transition: { height: { type: 'spring', duration: 0.4, bounce: 0, delay: 0.08 }, opacity: { duration: 0.18, ease } } }}
    >
      <div className="px-2 pt-2">
        {'link' in props ? (
          <a {...props.link} className={`${className} hover:[--tile-fill:var(--fill-2)] active:[--tile-fill:var(--fill-2)]`}>
            {content}
          </a>
        ) : (
          <button type="button" onClick={props.onClick} className={className}>
            {content}
          </button>
        )}
      </div>
    </motion.div>
  )
}

type BannerProps = { words: Words & { action: string; close: string }; link: Link; onClose: () => void; update?: boolean }

/** At the top of Home on a phone. */
export function OfferBanner({ words, link, onClose, update }: BannerProps) {
  return (
    <motion.div
      className="overflow-hidden"
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: 'auto', opacity: 1, transition: { height: { type: 'spring', duration: 0.45, bounce: 0 }, opacity: { duration: 0.3, delay: 0.08 } } }}
      exit={{ height: 0, opacity: 0, transition: { height: { type: 'spring', duration: 0.38, bounce: 0 }, opacity: { duration: 0.16, ease } } }}
    >
      <aside aria-label={words.title} className="px-5 pt-1 pb-3">
        <div className="flex items-center gap-2 rounded-2xl bg-fill-1 py-2.5 pr-2.5 pl-1.5 ring-[0.5px] ring-line ring-inset">
          <button
            type="button"
            aria-label={words.close}
            onClick={onClose}
            className="pressable relative -mr-1 grid size-7 flex-none place-items-center rounded-full text-ink-3 before:absolute before:-inset-2 before:content-[''] hover:bg-fill-2 hover:text-ink-2"
          >
            <X size={15} strokeWidth={2.25} />
          </button>
          <AppTile size={34} update={update} />
          {/* A phone's own app banner is small. Let the line wrap before it's cut short. */}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-footnote font-semibold tracking-[-0.01em]">{words.title}</span>
            <span className="block text-caption leading-snug text-ink-2">{words.line}</span>
          </span>
          <a
            {...link}
            className="pressable touch-target relative inline-flex h-8 flex-none items-center rounded-full bg-accent px-3.5 text-footnote font-semibold tracking-[-0.01em] text-accent-ink select-none hover:brightness-105 active:brightness-95"
          >
            {words.action}
          </a>
        </div>
      </aside>
    </motion.div>
  )
}
