import { deviceChoice } from '@/lib/device-choice'

// How big Murmur's words are on this device.
//
// <html data-text-size="…"> scales the root font size (styles.css), and every
// size and space in the app is measured from that, so the whole page grows in
// proportion, on top of whatever size the browser itself is set to.

const TEXT_SIZES = ['small', 'default', 'large', 'larger', 'largest'] as const
export type TextSize = (typeof TEXT_SIZES)[number]

export const useTextSize = deviceChoice<TextSize>('murmur:text-size', TEXT_SIZES, 'default', (size) => {
  const root = document.documentElement
  if (size === 'default') delete root.dataset.textSize
  else root.dataset.textSize = size
})
