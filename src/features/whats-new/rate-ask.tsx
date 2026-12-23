import { useEffect, type CSSProperties } from 'react'
import { useAnimate, useReducedMotion } from 'motion/react'
import { Star } from 'lucide-react'
import { Button } from '@/ui/button'
import { BRAND, MurmurMark } from '@/ui/brand'
import type { AppStore } from '@shared/native-app'
import { cn } from '@/lib/cn'
import { faceOf, reviewsToShow, type Review } from './reviews'
import { rateWords } from './words'

// The rating ask, in Murmur's own app: what the news turns into when it's
// been read to the end (rate.ts says when). One thing on the screen: Murmur as
// it sits on the Home Screen. Once there are reviews to show (reviews.ts),
// what people said of it drifts past; until then the stars the store keeps for
// it sit under it, unlit. Rate Murmur puts the device's own question; Not
// happy? opens a letter to the people who make Murmur.

const STARS = [0, 1, 2, 3, 4]
/** Violet to coral, the mark's own two colours, across the five. */
const tint = (i: number) => `color-mix(in oklch, ${BRAND.coral} ${i * 25}%, ${BRAND.violet})`

/** Murmur as it sits on the Home Screen, with a little of its own colour under it. Hops for joy as the person chooses to rate. */
function Icon({ size, rating }: { size: number; rating: boolean }) {
  const reduce = useReducedMotion()
  const [scope, animate] = useAnimate<HTMLDivElement>()
  useEffect(() => {
    if (!rating || reduce || !scope.current) return
    void animate(scope.current, { y: [0, -9, 0], scaleY: [1, 1.04, 1] }, { duration: 0.5, ease: [0.34, 1.4, 0.64, 1] })
  }, [rating, reduce])
  return (
    <div
      ref={scope}
      className="origin-bottom overflow-hidden rounded-[22.37%] shadow-[0_0_0_0.5px_var(--line),0_18px_36px_-16px_color-mix(in_oklch,#9d75f1_70%,transparent)]"
    >
      <MurmurMark tile size={size} label="" expression={rating ? 'happy' : undefined} glance={!rating} className="block" />
    </div>
  )
}

function Stars({ size, lit }: { size: number; lit?: boolean }) {
  return (
    <div className={cn('flex', lit ? 'gap-0.5' : 'gap-1.5')}>
      {STARS.map((i) => (
        <Star
          key={i}
          size={size}
          strokeWidth={1.5}
          fill="currentColor"
          className={lit ? undefined : 'rate-star'}
          style={{ '--tint': tint(i), '--i': i, ...(lit && { color: tint(i) }) } as CSSProperties}
        />
      ))}
    </div>
  )
}

/** The picture with nothing said of Murmur yet: its icon over the stars the store keeps for it, unlit, since how many is the person's to say. */
function Plain({ rating, stars, shape }: { rating: boolean; stars: boolean; shape: string }) {
  return (
    <div className={cn('relative grid w-full place-items-center overflow-hidden rounded-xl bg-fill-1 ring-[0.5px] ring-line ring-inset', shape)} aria-hidden>
      <div className="rate-glow absolute inset-0" />
      <div className="relative flex animate-fade flex-col items-center gap-6">
        <Icon size={96} rating={rating} />
        {stars && <Stars size={28} />}
      </div>
    </div>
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

/** A store's review under its five stars; a post under its writer's picture and name, with no stars it never had. */
function Card({ review, far }: { review: Review; far?: boolean }) {
  const post = review.from === 'X'
  const face = faceOf(review)
  const by = <span className="truncate font-medium text-ink-2">{review.by}</span>
  const from = <span className="flex-none text-ink-3">{review.from}</span>
  return (
    <figure className={cn('rate-card flex flex-none flex-col rounded-lg text-left', far ? 'h-[104px] w-[196px] p-3' : 'h-[132px] w-[244px] p-3.5')}>
      {post ? (
        <figcaption className={cn('flex items-center', far ? 'gap-1.5 text-[10px]' : 'gap-2 text-caption')}>
          {face && <img src={face} alt="" draggable={false} className={cn('flex-none rounded-full object-cover', far ? 'size-4' : 'size-5')} />}
          {by}
          <XMark className={cn('ml-auto flex-none text-ink-2', far ? 'size-2.5' : 'size-3.5')} />
        </figcaption>
      ) : (
        <Stars size={far ? 11 : 14} lit />
      )}
      <blockquote className={cn('mt-2 text-ink', post ? 'line-clamp-4' : 'line-clamp-3', far ? 'text-[11px] leading-[14px]' : 'text-footnote leading-[18px]')}>
        {review.words}
      </blockquote>
      {!post && (
        <figcaption className={cn('mt-auto flex items-baseline justify-between gap-3', far ? 'text-[10px]' : 'text-caption')}>
          {by}
          {from}
        </figcaption>
      )}
    </figure>
  )
}

/** One row of cards, drifting for ever: the list twice over, moved by half its width. */
function Row({ reviews, far }: { reviews: Review[]; far?: boolean }) {
  return (
    <div className={cn('rate-row flex w-max', far && 'rate-row-far')} style={{ '--n': reviews.length } as CSSProperties}>
      {[0, 1].map((copy) => (
        <ul
          key={copy}
          role="list"
          aria-label={rateWords.reviews}
          className={cn('flex flex-none', far ? 'gap-2.5 pr-2.5' : 'gap-3 pr-3')}
          aria-hidden={copy === 1 || far || undefined}
        >
          {reviews.map((review) => (
            <li key={review.by + review.words}><Card review={review} far={far} /></li>
          ))}
        </ul>
      ))}
    </div>
  )
}

/**
 * The picture once people have said things of Murmur: what they said drifts past its icon, a near row to read and a
 * far one going the other way, out of focus. As tall as a slide's picture, and to the sheet's edges, so the cards pass
 * out of sight there.
 */
function Flowing({ reviews, rating, stars, shape }: { reviews: Review[]; rating: boolean; stars: boolean; shape: string }) {
  // The far row starts half way round, so the two never show the same words at once.
  const half = Math.ceil(reviews.length / 2)
  const far = [...reviews.slice(half), ...reviews.slice(0, half)]
  return (
    <div className={cn('relative w-full', shape)}>
      <div
        dir="ltr"
        className="rate-stage absolute top-0 -right-(--sheet-r) -bottom-5 -left-(--sheet-l) animate-fade [overflow-x:clip]"
        onTouchStart={(e) => e.currentTarget.setAttribute('data-held', '')}
        onTouchEnd={(e) => { if (!e.touches.length) e.currentTarget.removeAttribute('data-held') }}
        onTouchCancel={(e) => e.currentTarget.removeAttribute('data-held')}
      >
        <div className="rate-glow absolute inset-x-0 top-0 bottom-5" aria-hidden />
        <div className="absolute inset-x-0 top-0 opacity-60 blur-[1.5px]" aria-hidden>
          <Row reviews={far} far />
        </div>
        <div className={cn('absolute inset-x-0 flex flex-col items-center gap-2.5', stars ? 'top-[4%]' : 'top-[7%]')} aria-hidden>
          <Icon size={72} rating={rating} />
          {stars && <Stars size={18} lit />}
        </div>
        <div className="absolute inset-x-0 bottom-8">
          <Row reviews={reviews} />
        </div>
      </div>
    </div>
  )
}

/** The picture: in the room a slide's picture has, so nothing moves as the news gives way to it. */
export function RateArt({ rating, reviews, stars = true, shape = 'aspect-[4/3]' }: { rating: boolean; reviews: Review[]; stars?: boolean; shape?: string }) {
  return reviews.length ? <Flowing reviews={reviews} rating={rating} stars={stars} shape={shape} /> : <Plain rating={rating} stars={stars} shape={shape} />
}

export function RateAsk({
  store,
  feedback,
  rating,
  reviews = reviewsToShow(),
  shape,
  onRate,
  onLater,
  onFeedback,
}: {
  /** Where the app came from. None: a computer, where the ask is for a star on GitHub, which opens Murmur's page there. */
  store: AppStore | undefined
  /** What people have said of Murmur, to drift past its icon. None: the icon over its stars. */
  reviews?: Review[]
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
        <RateArt rating={rating} reviews={reviews} stars={!github} shape={shape} />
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
