import { useEffect, type CSSProperties } from 'react'
import { useAnimate, useReducedMotion } from 'motion/react'
import { Star } from 'lucide-react'
import { Button } from '@/ui/button'
import { BRAND, MurmurMark } from '@/ui/brand'
import type { AppStore } from '@shared/native-app'
import { cn } from '@/lib/cn'
import { faceOf, REVIEWS, type Review } from './reviews'
import { rateWords } from './words'

// The rating ask, in Murmur's own app: what the news turns into when it's
// been read to the end (rate.ts says when). One thing on the screen: Murmur as
// it sits on the Home Screen, with what people have said of it (reviews.ts)
// drifting past. Rate Murmur puts the device's own question; Not happy? opens
// a letter to the people who make Murmur.

/** Murmur as it sits on the Home Screen, with a little of its own colour under it. Hops for joy as the person chooses to rate. */
function Icon({ rating }: { rating: boolean }) {
  const reduce = useReducedMotion()
  const [scope, animate] = useAnimate<HTMLDivElement>()
  useEffect(() => {
    if (!rating || reduce || !scope.current) return
    void animate(scope.current, { y: [0, -9, 0], scaleY: [1, 1.04, 1] }, { duration: 0.5, ease: [0.34, 1.4, 0.64, 1] })
  }, [rating, reduce])
  return (
    <div
      ref={scope}
      className="relative origin-bottom overflow-hidden rounded-[22.37%] shadow-[0_0_0_0.5px_var(--line),0_18px_36px_-16px_color-mix(in_oklch,#9d75f1_70%,transparent)]"
    >
      <MurmurMark tile size={72} label="" expression={rating ? 'happy' : undefined} glance={!rating} className="block" />
    </div>
  )
}

/** The five a store's review came with, from violet to coral: the mark's own two colours. */
function Stars({ className }: { className: string }) {
  return (
    <span className="flex flex-none gap-0.5" role="img" aria-label={rateWords.stars}>
      {[0, 1, 2, 3, 4].map((i) => (
        <Star
          key={i}
          strokeWidth={1.5}
          fill="currentColor"
          className={className}
          style={{ color: `color-mix(in oklch, ${BRAND.coral} ${i * 25}%, ${BRAND.violet})` }}
        />
      ))}
    </span>
  )
}

/** X's mark, for a post that came from there. */
function XMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" role="img" aria-label="X" className={className}>
      <path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z" />
    </svg>
  )
}

/** How wide a card is, so its words take five lines at most. */
const widthOf = ({ title = '', words }: Review) => `min(${title.length + words.length > 120 ? 18.75 : 16}rem, 90vw)`

/** Every line as full as it goes, the way the store sets them, and never the last word on one of its own. */
const flow = (text: string) => text.replace(/ (?=\S+$)/, '\u00a0')

/**
 * A store's review under its five stars, with its title; a post under its writer's picture, with no stars it never had.
 * A far one is there to be seen, not read: like the icon, it stays the same size however large the text is.
 */
function Card({ review, far }: { review: Review; far?: boolean }) {
  const by = <span className="truncate font-medium text-ink-2">{review.by}</span>
  return (
    <figure className={cn('rate-card h-full rounded-lg text-left', far ? 'w-[196px] p-[12px]' : 'p-3.5')} style={far ? undefined : { width: widthOf(review) }}>
      <figcaption className={cn('flex items-center', far ? 'h-[16px] gap-[6px] text-[10px]' : 'h-5 gap-2 text-caption')}>
        {review.from === 'X' ? (
          <>
            <img src={faceOf(review)} alt="" draggable={false} className={cn('flex-none rounded-full object-cover', far ? 'size-[16px]' : 'size-5')} />
            {by}
            <XMark className={cn('ml-auto flex-none text-ink-2', far ? 'size-[10px]' : 'size-3.5')} />
          </>
        ) : (
          <>
            <Stars className={far ? 'size-[11px]' : 'size-3.5'} />
            <span className="ml-auto flex min-w-0 text-ink-3">
              {by}
              {!far && <span className="flex-none whitespace-pre"> · {review.from}</span>}
            </span>
          </>
        )}
      </figcaption>
      <blockquote lang={review.lang} className={cn('text-ink', far ? 'mt-[6px] line-clamp-4 text-[11px] leading-[14px]' : 'mt-1.5 text-footnote')}>
        {review.title && <strong className="block font-semibold">{flow(review.title)}</strong>}
        {flow(review.words)}
      </blockquote>
    </figure>
  )
}

/** One row of cards, drifting for ever: the list twice over, moved by half its width. */
function Row({ reviews, far }: { reviews: Review[]; far?: boolean }) {
  // It begins with the first of them in the middle, so with the last of them before it.
  const [before, first] = [reviews[reviews.length - 1], reviews[0]]
  const from = far ? undefined : `calc(${widthOf(before)} + 0.75rem + ${widthOf(first)} / 2)`
  return (
    <div className={cn('rate-row flex w-max', far && 'rate-row-far')} style={{ '--n': reviews.length, '--from': from } as CSSProperties}>
      {[0, 1].map((copy) => (
        <ul
          key={copy}
          role="list"
          aria-label={rateWords.reviews}
          className={cn('flex flex-none', far ? 'gap-[10px] pr-[10px]' : 'gap-3 pr-3')}
          aria-hidden={copy === 1 || far || undefined}
        >
          {[before, ...reviews.slice(0, -1)].map((review) => (
            <li key={review.by}><Card review={review} far={far} /></li>
          ))}
        </ul>
      ))}
    </div>
  )
}

/**
 * The picture: what people said drifts past Murmur's icon, a near row to read and a far one going the other way, out of
 * focus. As tall as a slide's picture, so nothing moves as the news gives way to it, and to the sheet's edges, so the
 * cards pass out of sight there.
 */
function Picture({ rating, shape = 'aspect-[4/3]' }: { rating: boolean; shape?: string }) {
  return (
    <div className={cn('grid', shape)}>
      <div
        dir="ltr"
        className="rate-stage relative -mr-(--sheet-r) -mb-5 -ml-(--sheet-l) flex min-w-0 animate-fade flex-col pb-5 [overflow-x:clip]"
        onTouchStart={(e) => e.currentTarget.setAttribute('data-held', '')}
        onTouchEnd={(e) => { if (!e.touches.length) e.currentTarget.removeAttribute('data-held') }}
        onTouchCancel={(e) => e.currentTarget.removeAttribute('data-held')}
      >
        <div className="rate-glow absolute inset-x-0 top-0 bottom-5" aria-hidden />
        <div className="relative grid flex-1 place-items-center py-2" aria-hidden>
          <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 opacity-60 blur-[1.5px]">
            {/* (Begins with other people than the near row does.) */}
            <Row reviews={[...REVIEWS.slice(3), ...REVIEWS.slice(0, 3)]} far />
          </div>
          <Icon rating={rating} />
        </div>
        <Row reviews={REVIEWS} />
      </div>
    </div>
  )
}

export function RateAsk({
  store,
  feedback,
  rating,
  shape,
  onRate,
  onLater,
  onFeedback,
}: {
  /** Where the app came from. None: a computer, where the ask is for a star on GitHub, which opens Murmur's page there. */
  store: AppStore | undefined
  /** The shape of the slides' pictures before it, so the sheet keeps its height. */
  shape?: string
  /** Where a letter to Murmur's makers begins (a mailto: link). */
  feedback: string
  /** Rate Murmur has been pressed: the device's question is on its way. */
  rating: boolean
  onRate: () => void
  onLater: () => void
  onFeedback: () => void
}) {
  const github = !store
  return (
    <>
      <div className="text-center">
        <Picture rating={rating} shape={shape} />
        <h2 className="mt-6 animate-fade text-title font-semibold tracking-[-0.02em] text-balance">
          {github ? rateWords.starHeadline : rateWords.headline}
        </h2>
        <p className="mx-auto mt-1.5 max-w-80 animate-fade text-subhead text-balance text-ink-2">
          {store ? rateWords.body(store) : rateWords.starBody}
        </p>
      </div>
      <p className="mt-auto pt-5 text-center text-footnote leading-4 text-ink-2">
        {rateWords.unhappy}{' '}
        <a
          href={rating ? undefined : feedback}
          onClick={rating ? undefined : onFeedback}
          className="touch-target relative font-medium text-accent hover:underline"
        >
          {rateWords.feedback}
        </a>
      </p>
      <div className="mt-5 flex gap-2">
        <Button variant="secondary" size="lg" className="flex-1" onClick={onLater} disabled={rating}>
          {rateWords.later}
        </Button>
        <Button variant="accent" size="lg" className="flex-1" onClick={onRate} loading={rating}>
          {github && <Star size={16} strokeWidth={2} />}
          {github ? rateWords.star : rateWords.rate}
        </Button>
      </div>
    </>
  )
}
