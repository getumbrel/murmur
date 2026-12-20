// What people have said of Murmur, for the rating ask (rate-ask.tsx): a few
// of them drift past its icon. Only real ones, word for word (shortened only
// by cutting whole sentences), each by the name its writer published it
// under, from the place named. With fewer than `ENOUGH`, none are shown, and
// the ask is the icon over its unlit stars.
//
// Adding one: copy it from the App Store or Google Play listing (five stars
// only: a store's card draws five) or from a public post. A post has no stars,
// so its card draws none, and shows its writer's picture instead: put it in
// public/whats-new/reviews/ as a 96px WebP. About 120 characters at most, so
// it fits a card on a phone.

export type Review = {
  words: string
  /** The name it was published under. */
  by: string
  /** A store's review came with five stars. A post on X came with none. */
  from: 'App Store' | 'Google Play' | 'X'
  /** Its writer's picture, for a post: the file's name in public/whats-new/reviews/. */
  face?: string
}

/** How many it takes for a row to flow without the same card in sight twice. */
export const ENOUGH = 3

export const REVIEWS: Review[] = [
  {
    words: 'imo murmur is the most satisfying way to use Hermes agent with multiple bots and profiles. props to the Umbrel team',
    by: 'Yaël Ossowski',
    from: 'X',
    face: 'yael-ossowski.webp',
  },
  {
    words: 'I love murmur by Umbrel, it’s similar to the Grok Bot experience. Nice and simple.',
    by: 'Yuri',
    from: 'X',
    face: 'yuri.webp',
  },
  {
    words: 'I have my Umbrel Hermes agent controlling my Infinitary entirely in the Murmur mobile app voice mode.',
    by: 'Vibherpunk',
    from: 'X',
    face: 'vibherpunk.webp',
  },
]

/** A writer's picture, from wherever the page's files are served. */
export const faceOf = (review: Review) => (review.face ? `${import.meta.env.BASE_URL}whats-new/reviews/${review.face}` : undefined)

/** The reviews to show, or none: never a thin row. */
export const reviewsToShow = (reviews: Review[] = REVIEWS) => (reviews.length >= ENOUGH ? reviews : [])
