// @vitest-environment node
import { afterAll, beforeAll, expect } from 'vitest'
import type { Page, WebSocketRoute } from 'playwright'
import { inBrowser, openBrowser } from '@/ui/browser-page'

// Leaving a chat ends the call over it, which lets go of the microphone, and leaves it for good, made or not. And a
// chat shows the agent's thinking only if the agent does.

declare const go: (to: string) => void
declare const call: (chatId?: string) => void
declare const calling: () => boolean
declare const thinkingSeen: boolean

let page: Page
let gateway: WebSocketRoute
/** Whether the agent shows its thinking, as its settings have it. Until there's a value, Hermes doesn't answer. */
let display: string | undefined

const say = (type: string, payload = {}, session_id?: string) =>
  gateway.send(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type, session_id, payload } }))
const answers: Record<string, (params: { command: string }) => unknown> = {
  'session.create': () => ({ session_id: 'live', stored_session_id: 'made' }),
  'session.resume': () => ({ session_id: 'live', running: false }),
  'commands.catalog': () => ({ canon: { '/reasoning': '/reasoning' } }),
  'config.get': () => display && { value: 'medium', display },
  'slash.exec': ({ command }) => {
    display = command.split(' ')[1]
    return { output: 'Saved' }
  },
}

beforeAll(async () => {
  page = await openBrowser(new URL('./chat.page.tsx', import.meta.url))
  await page.routeWebSocket('wss://murmur.test/hermes/api/ws*', (ws) => {
    gateway = ws
    say('gateway.ready')
    ws.onMessage(async (message) => {
      const { id, method, params } = JSON.parse(String(message))
      const result = answers[method] ? await answers[method](params) : {}
      if (result) ws.send(JSON.stringify({ jsonrpc: '2.0', id, result }))
    })
  })
  await page.addInitScript(() => {
    Object.assign(window, { thinkingSeen: false })
    new MutationObserver(() => {
      if (/Thought|Timing the pasta/.test(document.body?.innerText)) Object.assign(window, { thinkingSeen: true })
    }).observe(document, { childList: true, subtree: true, characterData: true })
  })
  // Hermes saves the thinking with the chat, whether or not the agent shows it.
  await page.route('**/hermes/api/sessions/saved/messages*', (route) =>
    route.fulfill({
      json: {
        messages: [
          { id: 1, role: 'user', content: 'How long does it simmer?', timestamp: 1 },
          { id: 2, role: 'assistant', content: 'About 40 minutes.', reasoning: 'The sauce is thin.', timestamp: 2 },
        ],
      },
    }),
  )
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

inBrowser('never pulls you back to a new chat made just after you’ve left it', async () => {
  await page.goto('https://murmur.test/')
  await page.waitForFunction(() => typeof go === 'function')
  await page.evaluate(() => {
    // A phone slow to draw: Home isn't on the screen yet when Hermes has made the chat.
    const start = document.startViewTransition.bind(document)
    document.startViewTransition = (update) => start(() => new Promise((drawn) => setTimeout(drawn, 300)).then(update as () => void))
    go('/chat/default/new')
  })
  await page.getByRole('textbox').waitFor()
  const make = answers['session.create']
  answers['session.create'] = async (params) => {
    await page.evaluate(() => new Promise((left) => (addEventListener('popstate', left, { once: true }), history.back())))
    return make(params)
  }
  await type('Hello')
  await expect.poll(() => page.getByRole('textbox').count()).toBe(0)
  expect(new URL(page.url()).pathname).toBe('/')
  answers['session.create'] = make
})

const openSaved = async () => {
  await page.goto('https://murmur.test/chat/default/saved')
  await page.getByText('About 40 minutes.').waitFor()
}
const type = async (words: string) => {
  await page.getByRole('textbox').fill(words)
  await page.keyboard.press('Enter')
}
const thoughts = () => page.getByRole('button', { name: /^Thought/ }).count()
/** Whether any thinking has been on the page since it opened, if only for a moment. */
const seen = () => page.evaluate(() => thinkingSeen)

inBrowser('shows saved thinking only if the agent shows its thinking, and follows a change', async () => {
  // Not before Hermes has said.
  await openSaved()
  expect(await seen()).toBe(false)
  display = 'show'
  await openSaved()
  await expect.poll(thoughts).toBe(1)

  await type('/reasoning hide')
  await expect.poll(thoughts).toBe(0)
  await openSaved()
  expect(await seen()).toBe(false)

  // Changed somewhere else: each chat that opens asks.
  display = 'show'
  await page.evaluate(() => go('/chat/default/other'))
  await page.evaluate(() => go('/chat/default/saved'))
  await expect.poll(thoughts).toBe(1)
  // What it last said is there from the start.
  display = undefined
  await openSaved()
  expect(await thoughts()).toBe(1)
})

inBrowser.for([['show', 2], ['hide', 0]] as const)('goes by that for thinking that comes in live too (%s)', async ([shows, count]) => {
  display = shows
  await openSaved()
  await type('And the pasta?')
  await page.locator('article[aria-busy]').waitFor()
  // A chat that was already going when its agent stopped showing its thinking still streams it.
  say('message.start', {}, 'live')
  say('reasoning.delta', { text: '**Timing the pasta**\n\nNine minutes, then the sauce.' }, 'live')
  say('message.delta', { text: 'Nine minutes.' }, 'live')
  await page.getByText('Nine minutes.').waitFor()
  await expect.poll(thoughts).toBe(count)
  expect(await seen()).toBe(shows === 'show')
})

inBrowser('has a routine its card ran out on still there to set up, until you say something else', async () => {
  const suggested = { action: 'create', name: 'Water the plants', prompt: 'Remind them to water the plants.', schedule: '0 8 * * *' }
  await page.route('**/hermes/api/sessions/lapsed-*/messages*', (route) =>
    route.fulfill({
      json: {
        messages: [
          { id: 1, role: 'user', content: 'My plants keep dying', timestamp: 1 },
          { id: 2, role: 'assistant', content: '', timestamp: 2, tool_calls: [{ id: 'c1', function: { name: 'cronjob_manage', arguments: JSON.stringify(suggested) } }] },
          { id: 3, role: 'tool', tool_call_id: 'c1', tool_name: 'cronjob_manage', content: '{"success":true,"proposed":true,"name":"Water the plants","message":"Asked."}', timestamp: 3 },
          { id: 4, role: 'assistant', content: 'I could remind you every morning.', timestamp: 4 },
        ],
      },
    }),
  )
  await page.route('**/hermes/api/sessions?*', (route) => route.fulfill({ json: { sessions: [] } }))
  await page.route('**/hermes/api/config?*', (route) => route.fulfill({ json: { timezone: 'UTC' } }))
  let made: Record<string, unknown> | undefined
  const jobOf = (id: string, given: Record<string, unknown>) => ({ ...given, id, schedule: { kind: 'cron', expr: given.schedule }, created_at: new Date().toISOString() })
  // (One it suggested as well, that had its yes in time.)
  const inTime = jobOf('r0', { ...suggested, name: 'Feed the cat', deliver: 'inbox' })
  await page.route('**/hermes/api/cron/jobs?*', (route) => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: made ? [inTime, jobOf('r1', made)] : [inTime] })
    made = route.request().postDataJSON() as Record<string, unknown>
    return route.fulfill({ json: jobOf('r1', made) })
  })
  let noted: object = { 'murmur-routines': { r0: { chat: 'lapsed-2' } } }
  let sent = ''
  Object.assign(answers, {
    'prompt.submit': ({ text }: { text: string }) => ((sent = text), { status: 'streaming' }),
    'session.list': () => ({ sessions: [] }),
    'profiles.list': () => ({ profiles: [{ name: 'default', is_default: true, ui_meta: noted }] }),
    'profiles.configure': ({ ui_meta }: { ui_meta: object }) => ((noted = ui_meta), { applied: { ui_meta: true } }),
  })
  const offer = page.getByRole('group', { name: 'Water the plants' })

  // Something else instead: it's in the past.
  await page.goto('https://murmur.test/chat/default/lapsed-1')
  await offer.getByText('Every day at 8:00 AM').waitFor()
  await type('Never mind, I’ll get a cactus')
  await expect.poll(() => offer.count()).toBe(0)

  await page.goto('https://murmur.test/chat/default/lapsed-2')
  await offer.getByRole('button', { name: 'Set it up' }).click()
  await page.getByText('Every day at 8:00 AM · Reports here').waitFor()
  await expect.poll(() => offer.count()).toBe(0)
  const { action: _, ...asked } = suggested
  expect(made).toEqual({ ...asked, deliver: 'local', enabled_toolsets: ['web', 'search', 'vision', 'session_search', 'no_mcp'] })
  expect(noted).toMatchObject({ 'murmur-routines': { r1: { chat: 'lapsed-2', late: true } } })
  // (Hermes has told the agent that nothing came of it.)
  await type('Thanks!')
  await expect.poll(() => sent).toMatch(/^Thanks![^]*The person set up the routine you suggested, “Water the plants”, today at /)
  expect(sent).not.toContain('Feed the cat')
})
