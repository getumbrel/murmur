// What's new's own words, kept apart from the sheet so they can be tested.
// The slides' words are in releases.ts.
import type { AppStore } from '@shared/native-app'

export const whatsNewWords = {
  /** The sheet's title. */
  title: 'What’s new in Murmur',
  /** Settings › About's row that shows it again. */
  row: 'What’s new',
  next: 'Next',
  /** The small arrows beside the dots, where there's a pointer. */
  showNext: 'Show next',
  showPrevious: 'Show previous',
  done: 'Done',
  getApp: 'Get the app',
  position: (i: number, count: number) => `${i + 1} of ${count}`,
}

/** The rating ask that can follow the news, in Murmur's own app (rate-ask.tsx). Nothing here is a question about how good Murmur is: that's the store's to ask. */
export const rateWords = {
  /** The sheet's name while it asks, for a screen reader. */
  title: 'Rate Murmur',
  headline: 'A rating goes a long way',
  body: (store: AppStore) =>
    `If you’re enjoying Murmur, a rating on ${store === 'ios' ? 'the App Store' : 'Google Play'} helps other people find it.`,
  rate: 'Rate Murmur',
  /** On a computer, where there is no store to rate it in: a star on GitHub. */
  starTitle: 'Star Murmur on GitHub',
  starHeadline: 'A star goes a long way',
  starBody: 'If you’re enjoying Murmur, a star on GitHub helps other people find it.',
  star: 'Star on GitHub',
  later: 'Not now',
  unhappy: 'Not happy?',
  feedback: 'Send feedback',
  /** The drifting cards' name, for a screen reader. */
  reviews: 'What people say about Murmur',
  /** A store review's stars, for a screen reader. */
  stars: 'Five stars',
}
