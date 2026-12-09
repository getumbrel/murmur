// What's new's own words, kept apart from the sheet so they can be tested.
// The slides' words are in releases.ts.

export const whatsNewWords = {
  /** The sheet's name, for a screen reader (the slides' headlines are what's seen). */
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
