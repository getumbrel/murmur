import { expect, it } from 'vitest'
import { inWords } from './words.ts'

it('says a list as a person would', () => {
  expect(inWords(['Juniper', 'Sage', 'Otto'])).toBe('Juniper, Sage and Otto')
  expect(inWords(['Juniper', 'Sage'])).toBe('Juniper and Sage')
  expect(inWords(['Juniper'])).toBe('Juniper')
  expect(inWords([])).toBe('')
})
