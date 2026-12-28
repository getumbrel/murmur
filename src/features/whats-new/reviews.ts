// What people have said of Murmur, for the rating ask (rate-ask.tsx): it all
// drifts past its icon, beginning with the first of these. Only real ones,
// word for word (shortened only by cutting whole sentences from the end),
// each by the name its writer published it under, from the place named.
//
// Adding one: copy it from the App Store or Google Play listing (five stars
// only: a store's card draws five), with its title, or from a public post. A
// post has no stars, so its card draws none, and shows its writer's picture
// instead: put it in public/whats-new/reviews/ as a 96px WebP. A card has
// room for five lines, about 170 characters with a title: src/ui/focus.test.ts
// fails when one doesn't fit.

export type Review = {
  /** What a store's review is headed. */
  title?: string
  words: string
  /** The name it was published under. */
  by: string
  /** A store's review came with five stars. A post on X came with none. */
  from: 'App Store' | 'Google Play' | 'X'
  /** The language it's in, when that isn't English, so a screen reader says it as it's meant. */
  lang?: string
  /** Its writer's picture, for a post: the file's name in public/whats-new/reviews/. */
  face?: string
}

export const REVIEWS: Review[] = [
  {
    title: 'I didn’t realise how much I’d end up using this!!!!',
    words: 'My husband is usually the one who’s into all things tech, but I think I might actually be using this more than him now, lol.',
    by: 'Foreverjune',
    from: 'App Store',
  },
  {
    words: 'imo murmur is the most satisfying way to use Hermes agent with multiple bots and profiles. props to the Umbrel team',
    by: 'Yaël Ossowski',
    from: 'X',
    face: 'yael-ossowski.webp',
  },
  {
    title: 'Insanely delightful',
    words: 'Hands down the best way to use Hermes. I moved all my agents from Grokbot to Murmur on my Umbrel, loving it.',
    by: 'DanXMartin',
    from: 'App Store',
  },
  {
    words: 'I love murmur by Umbrel, it’s similar to the Grok Bot experience. Nice and simple.',
    by: 'Yuri',
    from: 'X',
    face: 'yuri.webp',
  },
  {
    title: 'Besser als die Konkurrenz',
    words: 'Kann alles, wird schnell besser und ist unter meiner Kontrolle.',
    by: 'Ottohak',
    from: 'App Store',
    lang: 'de',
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
