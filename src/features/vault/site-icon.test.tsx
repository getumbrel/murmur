import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AppIcon, InitialIcon } from '@/features/apps/app-icon'
import { MARKS } from '@/features/apps/marks'
import { SITES } from '@/features/apps/sites'
import { brandOf, SiteAddress, siteBehind, SiteIcon, siteKey } from './site-icon'

const shown = (host: string, ask = true) => renderToStaticMarkup(<SiteIcon host={host} ask={ask} />)
const brand = (name: string) => renderToStaticMarkup(<AppIcon name={name} size={28} />)
const initial = (name: string) => renderToStaticMarkup(<InitialIcon name={name} size={28} />)

describe('a site’s icon', () => {
  it('is its brand’s at any of the brand’s own addresses', () => {
    for (const host of ['paypal.com', 'www.paypal.com', 'www.paypal.com:443', 'WWW.PayPal.com', 'paypal.com.', 'paypal.me']) {
      expect(shown(host)).toBe(brand('paypal'))
    }
    expect(shown('app.notion.so')).toBe(brand('notion'))
    expect(shown('acme.slack.com', false)).toBe(brand('slack'))
    expect(shown('app.squareup.com')).toBe(brand('square'))
    expect(shown('mail.google.com')).toBe(brand('gmail'))
  })

  it('is never a brand’s on a site that only has its name in the address', () => {
    for (const host of [
      'paypal.shop',
      'paypal.com.au',
      'paypal.sign-in.shop',
      'paypal-login.com',
      'my-paypal.com',
      'notpaypal.com',
      'acme.notion.site',
      'acme.vercel.app',
      'gitlab.example.com',
      'gamma.io',
      'email.example.com',
    ]) {
      expect(brandOf(host)).toBeUndefined()
      expect(shown(host)).not.toMatch(/<img|<svg/)
    }
  })

  it('is only an initial, that of the site it really is, when the address has another’s in front', () => {
    expect(shown('www.paypal.com.sign-in.shop')).toBe(initial('sign-in'))
    expect(shown('www.paypal.com.sign-in.shop:8443')).toBe(initial('sign-in'))
    // A brand's, whatever it ends in, and any other's.
    expect(shown('app.notion.so.docs.app')).toBe(initial('docs'))
    expect(shown('github.com.evil.io')).toBe(initial('evil'))
    // By the name it's given, where that's known.
    const [host, own] = ['www.bestbuy.com.order-confirmation.secure-pay.shop', 'secure-pay.shop']
    expect(shown(host)).toBe(initial('order-confirmation'))
    expect(renderToStaticMarkup(<SiteIcon host={host} own={own} />)).toBe(initial('secure-pay'))
  })

  it('is the site’s own for the rest, an initial until it’s in', () => {
    // The initial is in the frame the site's own fades in to.
    for (const host of ['github.com', 'www.amazon.com.au', 'paypal.shop']) {
      const name = host.replace('www.', '').split('.')[0]
      expect(shown(host)).toContain(initial(name))
      expect(shown(host)).not.toBe(initial(name))
      expect(shown(host, false)).toBe(initial(name))
    }
  })
})

describe('an address with another’s in front', () => {
  it.each([
    ['paypal.com.sign-in.shop', 'sign-in.shop'],
    ['www.bestbuy.com.deals.shop', 'deals.shop'],
    ['paypal.com.shop', 'shop'],
    ['usps.com-parcel.info', 'parcel.info'],
    ['irs.gov.refund.co.uk', 'refund.co.uk'],
    ['notion.so.docs.app', 'docs.app'],
    ['linear.app-login.dev', 'login.dev'],
    // Two of them: what's behind both.
    ['paypal.com.github.com.evil.io', 'evil.io'],
    // With what it ends in, as the address has it.
    ['paypal.com.sign-in.shop:8443', 'sign-in.shop:8443'],
    ['paypal.com.sign-in.shop.', 'sign-in.shop.'],
  ])('%s is %s', (host, real) => {
    expect(siteBehind(host)).toBe(real)
  })

  it.each([
    'paypal.com',
    'www.paypal.com',
    'paypal.com.',
    'app.notion.so',
    'en.wikipedia.org',
    // An ending in two parts.
    'amazon.com.au',
    'amazon.com.au.',
    'amazon.com.au:8443',
    'www.service.gov.uk',
    'xbox.com.br',
    // A name that only starts like an ending.
    'www.com-magazin.de',
    'media.net-a-porter.com',
    'my.org-chart.io',
    'com.example',
    'umbrel.local:3000',
    '192.168.1.4',
  ])('%s has none', (host) => {
    expect(siteBehind(host)).toBeUndefined()
  })
})

describe('a site’s address', () => {
  const read = (host: string, own?: string) => renderToStaticMarkup(<SiteAddress host={host} own={own} />)
  /** Its parts in order, each with whether it's the quieter one. */
  const parts = (html: string) =>
    [...html.matchAll(/<span class="([^"]*)">([^<]+)<\/span>/g)].map(([, look, text]) => [text, look.includes('text-ink-3')])

  it('is as it is for an honest one', () => {
    expect(read('www.paypal.com')).toBe('www.paypal.com')
    expect(read('umbrel.local:3000')).toBe('umbrel.local:3000')
  })

  it('has the one a look-alike borrows quieter', () => {
    expect(parts(read('www.paypal.com.sign-in.shop'))).toEqual([
      ['www.paypal.com.', true],
      ['sign-in.shop', false],
    ])
    expect(parts(read('usps.com-parcel.info:8443'))).toEqual([
      ['usps.com-', true],
      ['parcel.info:8443', false],
    ])
  })

  it('takes a long name in two, so its end stays when it’s cut', () => {
    expect(parts(read('paypal.com.account-verification-centre.secure-sign-in.shop'))).toEqual([
      ['paypal.com.', true],
      ['account-verification-centre', false],
      ['.secure-sign-in.shop', false],
    ])
  })

  it('is all there in words that run over lines', () => {
    const html = renderToStaticMarkup(<SiteAddress host="paypal.com.account-verification-centre.secure-sign-in.shop" whole />)
    expect(parts(html)).toEqual([
      ['paypal.com.', true],
      ['account-verification-centre.secure-sign-in.shop', false],
    ])
    expect(renderToStaticMarkup(<SiteAddress host="argos.co.uk" whole />)).toBe('argos.co.uk')
  })

  it('goes by the name it’s given', () => {
    expect(parts(read('www.bestbuy.com', 'bestbuy.com'))).toEqual([
      ['www.', true],
      ['bestbuy.com', false],
    ])
    expect(parts(read('bestbuy.com', 'bestbuy.com'))).toEqual([['bestbuy.com', false]])
  })
})

describe('one site or another', () => {
  it('is told by the brand, or by the name an address goes by', () => {
    expect(siteKey('www.notion.so')).toBe(siteKey('app.notion.com'))
    expect(siteKey('github.com')).toBe(siteKey('www.github.com'))
    expect(siteKey('paypal.com')).not.toBe(siteKey('paypal.co'))
    expect(siteKey('paypal.com')).not.toBe(siteKey('paypal.com.sign-in.shop'))
  })
})

describe('brands’ own addresses', () => {
  it('are given for every brand Murmur draws, but these', () => {
    expect(Object.keys(MARKS).filter((key) => !SITES[key])).toEqual([
      // At its maker's, with the rest of what it makes.
      'confluence',
      'googledocs',
      'googlesheets',
      'jira',
      'prisma-postgres',
      'twilio-docs',
      // People's own sites are at its address.
      'wordpress-com',
    ])
  })

  it('are written as a host is, once each, for a brand Murmur draws', () => {
    const sites = Object.values(SITES).flat()
    expect(sites.filter((site) => !/^(?!www\.)([a-z0-9-]+\.)+[a-z]{2,}$/.test(site))).toEqual([])
    expect(new Set(sites).size).toBe(sites.length)
    expect(Object.keys(SITES).filter((key) => !MARKS[key])).toEqual([])
  })
})
