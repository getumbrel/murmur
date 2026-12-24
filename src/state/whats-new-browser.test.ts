// @vitest-environment node
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { describe, expect, it } from 'vitest'

// A screen that lists an agent's chats and counts what's new in them is drawn again by its own telling.
// One of the chats waits on the person, so it's listed at now, and now is later each time.
const waiting = `
  import { createElement as h } from 'react'
  import { createRoot } from 'react-dom/client'
  import { useMaybeNew, useRowsShown } from '@/state/whats-new'

  const agents = [{ id: 'atlas' }]
  const row = (id, at, more) => ({ id, title: id, preview: '', startedAt: 0, messageCount: 2, source: 'local', at, ...more })
  const chats = () => [row('photos', performance.now(), { busy: 'waiting', latest: true }), row('soup', 1)]

  function List({ rows }) {
    useRowsShown([['atlas', rows, performance.now()]])
    return null
  }
  function Screen() {
    window.drawn = (window.drawn ?? 0) + 1
    // Two lists of the one agent, which don't show the same.
    const count = useMaybeNew(agents).length
    return h('p', null, count + ' to go by', h(List, { rows: chats() }), h(List, { rows: chats().slice(0, 1) }))
  }
  createRoot(document.getElementById('root')).render(h(Screen))
`

// Two of an agent's chats get a reply, one after the other, and the roster names one at a time.
const landing = `
  import { createElement as h } from 'react'
  import { createRoot } from 'react-dom/client'
  import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
  import { useMaybeNew, useNewestKept } from '@/state/whats-new'

  const qc = new QueryClient()
  const newest = (id, at) => qc.setQueryData(['agents'], [{ id: 'atlas', lastChat: { id, at } }])
  newest('soup', 1)
  window.drawn = []

  function Screen() {
    useNewestKept()
    const agents = useQuery({ queryKey: ['agents'], enabled: false }).data
    window.drawn.push(useMaybeNew(agents).map((c) => c.id).join(' and '))
    return null
  }
  createRoot(document.getElementById('root')).render(h(QueryClientProvider, { client: qc }, h(Screen)))
  setTimeout(() => newest('fern', 2), 100)
`

// A reply is heard live, then another in a second chat. The list on screen comes back, the same as it was.
const same = `
  import { createElement as h, useState } from 'react'
  import { createRoot } from 'react-dom/client'
  import { rosterNamed, useMaybeNew, useRowsShown } from '@/state/whats-new'

  const agents = [{ id: 'atlas' }]
  const row = (id, at) => ({ id, title: id, preview: '', startedAt: 0, messageCount: 2, source: 'local', at })
  const rows = [row('fern', 1), row('soup', 1)]
  const newest = (id, at, came) => rosterNamed([{ id: 'atlas', lastChat: { id, at } }], came)
  let answer
  window.drawn = []

  function List() {
    const [came, set] = useState(1)
    answer = set
    useRowsShown([['atlas', rows, came]])
    return null
  }
  function Screen() {
    window.drawn.push(useMaybeNew(agents).find((c) => c.id === 'soup')?.at ?? 0)
    return h(List)
  }
  createRoot(document.getElementById('root')).render(h(Screen))
  setTimeout(() => (newest('soup', 9, 2), newest('fern', 9, 3)), 50)
  setTimeout(() => answer(4), 150)
`

// A tapped note opens the app inside a chat. Home was last shown before that, on another page.
const tapped = `
  import { createElement as h } from 'react'
  import { createRoot } from 'react-dom/client'
  import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
  import { useMaybeNew, useNewestKept } from '@/state/whats-new'

  const qc = new QueryClient()
  const row = (id, at) => ({ id, title: id, preview: '', startedAt: 0, messageCount: 2, source: 'local', at })
  qc.setQueryData(['agents'], [{ id: 'atlas', lastChat: { id: 'soup', at: 1 } }])
  window.drawn = []

  function Screen() {
    useNewestKept()
    const agents = useQuery({ queryKey: ['agents'], enabled: false }).data
    window.drawn.push(useMaybeNew(agents).map((c) => c.id).join(' and '))
    return null
  }
  createRoot(document.getElementById('root')).render(h(QueryClientProvider, { client: qc }, h(Screen)))
  // What the device kept is put back a beat later, with no time of its own (state/kept.ts).
  setTimeout(() => qc.setQueryData(['chats', 'atlas', 'home'], [row('fern', 2), row('soup', 1)], { updatedAt: 0 }), 100)
`

// You're in one agent's chat while two others are at work. One of them finishes.
const finishing = `
  import { createElement as h } from 'react'
  import { createRoot } from 'react-dom/client'
  import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
  import { WhatElse } from '@/features/chat-screen/elsewhere'
  import { useStatus } from '@/state/status'

  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['agents'], [{ id: 'atlas' }, { id: 'juno' }, { id: 'nico' }])
  const read = () => [...new Set(qc.getQueryCache().findAll({ queryKey: ['chats'], type: 'active' }).map((q) => q.queryKey[1]))]
  createRoot(document.getElementById('root')).render(h(QueryClientProvider, { client: qc }, h(WhatElse, { here: 'atlas' })))
  setTimeout(() => {
    window.drawn = [read()]
    useStatus.setState({ finished: { atlas: true, juno: true } })
    setTimeout(() => window.drawn.push(read()), 50)
  }, 100)
`

/** What a screen drew, once it's settled. */
async function draw<T>(screen: string) {
  const bundle = await build({
    stdin: { contents: screen, resolveDir: resolve('src'), loader: 'tsx' }, alias: { '@': resolve('src'), '@shared': resolve('shared') },
    bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' }, logLevel: 'error',
  })
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    const crashed: string[] = []
    page.on('pageerror', (e) => crashed.push(e.message))
    await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }))
    await page.goto('https://murmur.test/')
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    await page.waitForTimeout(300)
    expect(crashed).toEqual([])
    return { text: await page.innerText('#root'), drawn: await page.evaluate(() => (window as unknown as { drawn: T }).drawn) }
  } finally {
    await browser.close()
  }
}

describe.skipIf(!existsSync(chromium.executablePath()))('what’s new, on a screen', () => {
  it('settles while a chat waits on you, however many lists show it', async () => {
    const { text, drawn } = await draw<number>(waiting)
    expect(text).toMatch(/to go by/)
    expect(drawn).toBeLessThan(5)
  }, 30_000)

  it('never loses a chat for a moment as another takes over', async () => {
    const { drawn } = await draw<string[]>(landing)
    expect(drawn.filter((ids, i) => ids !== drawn[i - 1])).toEqual(['soup', 'soup and fern'])
  }, 30_000)

  it('is what a list says once it comes back, though that’s what it said before', async () => {
    const { drawn } = await draw<number[]>(same)
    expect(drawn.filter((at, i) => at !== drawn[i - 1])).toEqual([0, 1, 9, 1])
  }, 30_000)

  it('starts from what Home last showed on a page opened inside a chat', async () => {
    const { drawn } = await draw<string[]>(tapped)
    expect(drawn.filter((ids, i) => ids !== drawn[i - 1])).toEqual(['soup', 'fern and soup'])
  }, 30_000)

  it('is looked for in an agent’s chats as it finishes something, and in nobody else’s', async () => {
    const { drawn } = await draw<string[][]>(finishing)
    expect(drawn).toEqual([[], ['juno']])
  }, 30_000)
})
