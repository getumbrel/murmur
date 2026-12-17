import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HomeBanner, SidebarOffer } from '@/features/get-app/offers'
import { bannerWords, pocketWords } from '@/features/get-app/words'
import { updateBannerWords, updateCardWords } from './words'

// A phone and a sidebar where Murmur would otherwise offer its own app.
vi.mock('@/lib/use-media', () => ({ useMedia: () => true }))
vi.mock('@/features/get-app/get-app-sheet', () => ({ openGetApp: vi.fn() }))

beforeEach(() => {
  vi.stubGlobal('navigator', { userAgent: 'iPhone' })
  vi.stubGlobal('location', new URL('http://umbrel.local:2105'))
})
afterEach(() => {
  vi.unstubAllGlobals()
})

function show(surface: typeof HomeBanner, newer: string | null) {
  const client = new QueryClient()
  client.setQueryData(['murmur', 'update'], newer)
  client.setQueryData(['murmur', 'anywhere'], { available: true, phones: [] })
  return renderToStaticMarkup(h(QueryClientProvider, { client }, h(surface)))
}

const link = 'href="http://umbrel.local/app-store/murmur"'

it('says where to update on both surfaces', () => {
  expect(updateBannerWords).toEqual({
    title: 'A new Murmur is ready',
    line: 'It’s in your Umbrel’s App Store.',
    action: 'Update',
    close: 'Close',
  })
  expect(updateCardWords).toEqual({ title: updateBannerWords.title, line: 'Update it in your Umbrel’s App Store.' })
})

it('gives the banner to the update, with Close and a link on Update', () => {
  expect(show(HomeBanner, null)).toContain(bannerWords.title)
  const banner = show(HomeBanner, '0.23.0')
  expect(banner).not.toContain(bannerWords.title)
  expect(banner).toContain(`aria-label="${updateBannerWords.title}"`)
  expect(banner).toContain('aria-label="Close"')
  expect(banner).toContain(updateBannerWords.line)
  expect(banner).toContain(link)
  expect(banner).toContain('>Update</a>')
})

it('leaves the banner closed for that version alone, without closing the card', () => {
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => key === 'murmur:update-banner-closed' ? '0.23.0' : null })
  expect(show(HomeBanner, '0.23.0')).toBe('')
  expect(show(HomeBanner, '0.24.0')).toContain(updateBannerWords.title)
  expect(show(SidebarOffer, '0.23.0')).toContain(updateCardWords.title)
})

it('makes the whole sidebar card a link until Murmur is up to date', () => {
  const card = show(SidebarOffer, '0.23.0')
  expect(card).not.toContain(pocketWords.title)
  expect(card).not.toContain('<button')
  expect(card).toContain(link)
  expect(card).toContain(updateCardWords.line)
  expect(show(SidebarOffer, null)).toContain(pocketWords.title)
})
