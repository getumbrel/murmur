import { describe, expect, it } from 'vitest'
import { keyboardInset } from './use-keyboard-inset'

describe('space above the keyboard', () => {
  it.each([0, -33554432])('discards a viewport height of %i between displays', (height) => {
    expect(keyboardInset(678, height, 1, NaN)).toBe(0)
    expect(keyboardInset(678, height, 1, 306)).toBe(372)
  })

  it('uses the higher edge once, whether the page includes the toolbar or not', () => {
    expect(keyboardInset(678, 362, 1, 306)).toBe(372)
    expect(keyboardInset(678, 306, 1, 306)).toBe(372)
    expect(keyboardInset(678, 306, 1, 362)).toBe(372)
    expect(keyboardInset(689, 411, 1, NaN)).toBe(278)
  })

  it('keeps the docked keyboard edge when folding leaves more than the keyboard missing', () => {
    expect(keyboardInset(644, 144, 1, 306)).toBe(338)
    // The first fold from half open takes less: 107px, still more than any toolbar.
    expect(keyboardInset(644, 198.625, 1, 306)).toBe(338)
    // A guide still moving up from the bottom is not the docked keyboard yet.
    expect(keyboardInset(644, 306, 1, 521)).toBe(338)
  })

  it('ignores pinch zoom, browser bars and a window already resized to fit', () => {
    expect(keyboardInset(678, 306, 2, NaN)).toBe(0)
    expect(keyboardInset(678, 602, 1, 0)).toBe(0)
    expect(keyboardInset(306, 306, 1, 306)).toBe(0)
  })
})
