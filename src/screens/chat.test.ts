// @vitest-environment node
import { afterAll, beforeAll, expect } from 'vitest'
import type { Page } from 'playwright'
import { inBrowser, openBrowser } from '@/ui/browser-page'

// Leaving a chat ends the call over it, which lets go of the microphone.

declare const go: (to: string) => void
declare const call: (chatId?: string) => void
declare const calling: () => boolean

let page: Page
beforeAll(async () => {
  page = await openBrowser(new URL('./chat.page.tsx', import.meta.url))
  await page.routeWebSocket('wss://murmur.test/hermes/api/ws*', (gateway) => {
    gateway.send(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: {} } }))
    gateway.onMessage((message) => {
      const { id, method } = JSON.parse(String(message))
      const result = method === 'session.create' ? { session_id: 'live', stored_session_id: 'made' } : {}
      gateway.send(JSON.stringify({ jsonrpc: '2.0', id, result }))
    })
  })
}, 60_000)
afterAll(() => page?.context().browser()?.close())

const inCall = () => page.evaluate(() => calling())

/** A new chat, and a call over it. */
const callFromNewChat = async () => {
  await page.goto('https://murmur.test/chat/default/new')
  await page.getByRole('textbox').waitFor()
  await page.evaluate(() => call())
}

inBrowser('ends a call that hasn’t made its chat yet, as you go to another', async () => {
  await callFromNewChat()
  await page.evaluate(() => go('/chat/default/other'))
  await expect.poll(inCall).toBe(false)
})

inBrowser.for(['new', 'other'])('carries a call on into the chat its first words make, and ends it as you leave that (%s)', async (next) => {
  await callFromNewChat()
  await page.getByRole('textbox').fill('Hello')
  await page.keyboard.press('Enter')
  await page.waitForURL('**/made')
  expect(await inCall()).toBe(true)
  await page.evaluate(() => call('made'))
  await page.evaluate((next) => go(`/chat/default/${next}`), next)
  await expect.poll(inCall).toBe(false)
})
