import type { Element, Root } from 'hast'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { gatherWords, wordRun } from './streaming-words'

const word = (value: string, duration: number, delay = 0): Element => ({
  type: 'element',
  tagName: 'span',
  properties: {
    'data-sd-animate': true,
    style: { '--sd-duration': duration + 'ms', '--sd-delay': delay + 'ms' } as never,
  },
  children: [{ type: 'text', value }],
})

it('joins settled words, keeps inline boundaries and lets only new words rise in a table cell', () => {
  const strong: Element = { type: 'element', tagName: 'strong', properties: {}, children: [word('blue', 0)] }
  const cell: Element = {
    type: 'element', tagName: 'td', properties: {},
    children: [word('The ', 0), word('little ', 0), strong, word(' door ', 0), word('opens', 140, 400)],
  }
  const tree: Root = { type: 'root', children: [cell] }
  gatherWords()(tree)
  expect(cell.children).toHaveLength(3)
  expect(cell.children[1]).toBe(strong)
  expect(renderToStaticMarkup(wordRun(cell.children[0]))).toBe('The little ')
  expect(renderToStaticMarkup(wordRun(strong.children[0]))).toBe('blue')
  const last = renderToStaticMarkup(wordRun(cell.children[2]))
  expect(last).toMatch(/^ door <span .*--sd-delay:160ms.*>opens<\/span>$/)
})
