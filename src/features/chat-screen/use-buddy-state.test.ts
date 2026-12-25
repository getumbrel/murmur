import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { useBuddyState } from './use-buddy-state'

const buddy = (...args: Parameters<typeof useBuddyState>) => renderToStaticMarkup(createElement(() => useBuddyState(...args)))

it('isn’t thinking about a message that still waits for the connection', () => {
  expect(buddy('thinking')).toBe('thinking')
  expect(buddy('thinking', { held: true })).toBe('idle')
  expect(buddy('thinking', { held: true, typing: true })).toBe('listening')
  expect(buddy('offline', { held: true, typing: true })).toBe('offline')
})
