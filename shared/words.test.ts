import { expect, it } from 'vitest'
import { fewInWords, inWords } from './words.ts'

it('says a list as a person would', () => {
  expect(inWords(['Juniper', 'Sage', 'Otto'])).toBe('Juniper, Sage and Otto')
  expect(inWords(['Juniper', 'Sage'])).toBe('Juniper and Sage')
  expect(inWords(['Juniper'])).toBe('Juniper')
  expect(inWords([])).toBe('')
})

it('says a long one in a few words', () => {
  expect(fewInWords(['Juniper', 'Sage', 'Otto'])).toBe('Juniper, Sage and Otto')
  expect(fewInWords(['Juniper', 'Sage', 'Otto', 'Wren'])).toBe('Juniper, Sage and 2 others')
})
