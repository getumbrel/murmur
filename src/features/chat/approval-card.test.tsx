import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { CardPayment } from '@shared/approval-text.ts'
import { ApprovalCard } from './approval-card'
import { approvalText } from './approval-text'
import type { ChatItem } from './types'

type Item = Extract<ChatItem, { kind: 'approval' }>

const card = (more: Partial<Item>) =>
  renderToStaticMarkup(
    <ApprovalCard
      item={{ kind: 'approval', id: 'a', requestId: 'a', title: '', choices: ['once', 'deny'], status: 'pending', ...more }}
      hue={245}
      onApprove={() => {}}
    />,
  )
/** What it says, its quieter words in brackets. */
const said = (html: string) => html.replace(/<span class="[^"]*\btext-ink-3\b[^"]*">([^<]+)<\/span>/g, '($1)').replace(/<[^>]+>/g, '')

describe('a card asking to pay', () => {
  const pay = (payment: Partial<CardPayment>) => said(card({ payment: { card: 'Visa •••• 4242', host: 'www.bestbuy.com', ...payment } }))

  it('has the name the shop is registered under stand out', () => {
    expect(pay({ site: 'bestbuy.com' })).toContain('(www.)bestbuy.com')
    expect(pay({ host: 'bestbuy.com', site: 'bestbuy.com' })).toContain('bestbuy.com')
    expect(pay({ host: 'shop.example.com:8443', site: 'example.com' })).toContain('(shop.)example.com:8443')
    expect(pay({ host: 'www.bestbuy.com.order-confirmation.secure-pay.shop', site: 'secure-pay.shop' })).toContain(
      '(www.bestbuy.com.order-confirmation.)secure-pay.shop',
    )
  })

  it('goes by the address alone where that name isn’t known, or isn’t in it', () => {
    expect(pay({})).toContain('www.bestbuy.com')
    expect(pay({})).not.toContain('(www.)')
    expect(pay({ host: 'notbestbuy.com', site: 'bestbuy.com' })).not.toContain('(')
    expect(pay({ host: 'www.bestbuy.com.deals.shop' })).toContain('(www.bestbuy.com.)deals.shop')
  })

  it('leaves behind which website it was', () => {
    const payment = { card: 'Visa •••• 4242', host: 'www.bestbuy.com', site: 'bestbuy.com' }
    const left = (status: Item['status']) => card({ title: 'Atlas wants to pay with your card', payment, status }).replace(/<[^>]+>/g, '')
    expect(left('approved')).toBe('Card used·www.bestbuy.com')
    expect(left('denied')).toBe('Card not used·www.bestbuy.com')
  })
})

describe('a card asking to use the browser', () => {
  const browse = (...urls: string[]) =>
    said(
      card(
        approvalText({
          who: 'Atlas',
          command: `browser_exec <<'PY'\n${urls.map((url) => `new_tab("${url}")`).join('\n')}\nPY`,
          patternKeys: ['browser_exec'],
        }),
      ),
    )

  it('says every site, and has the address one borrows quieter than its own', () => {
    expect(browse('https://www.johnlewis.com/')).toContain('johnlewis.com')
    expect(browse('http://www.paypal.com.sign-in.shop/locked')).toContain('(paypal.com.)sign-in.shop')
    expect(browse('https://www.amazon.com.au/', 'http://paypal.com.sign-in.shop/', 'https://argos.co.uk/')).toContain(
      'amazon.com.au, (paypal.com.)sign-in.shop and argos.co.uk',
    )
  })
})
