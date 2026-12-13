import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import * as gateway from '@/hermes/gateway'
import { setHermesIds } from '@/hermes/instance'
import { api } from '@/hermes/rest'
import { agentsKey } from '@/state/agents'
import * as chats from '@/state/chats'
import { useChatActions } from '@/features/agent-page/chats'
import { toast } from 'sonner'
import { useChatSearch } from '@/state/search'
import { useChatsByName } from './by-name'

vi.mock('@/lib/transitions', () => ({ replaceGone: vi.fn() }))
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { dismiss: vi.fn() }) }))

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
function read<T>(use: () => T) {
  let result!: T
  function Probe() {
    result = use()
    return null
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Probe)))
  return result
}

afterEach(() => {
  client.clear()
  setHermesIds(['env'])
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('updates every cached name on rename and drops it only once Undo expires', async () => {
  vi.useFakeTimers()
  vi.spyOn(chats, 'updateChat').mockResolvedValue(undefined)
  const remove = vi.spyOn(chats, 'deleteChat').mockResolvedValue(undefined)
  const row = { id: 'c', title: 'Before', preview: 'Opening', messageCount: 2, startedAt: 1000, source: 'web', at: 2000 }
  const agent = { id: 'default', lastChat: row }
  client.setQueryData(agentsKey, [agent])
  client.setQueryData(['chats', 'default'], [row])
  client.setQueryData(['chat-titles', 'default'], [{ ...row, message_count: 2 }])
  client.setQueryData(['search', 'Before', 'default'], [{ agent, chatId: 'c', title: 'Before' }])
  const actions = read(() => useChatActions('default'))
  const named = (name: string) => read(() => useChatsByName(name, true))
  await actions.rename(row, 'After')
  expect(named('Before')).toEqual([])
  expect(JSON.stringify(client.getQueriesData({ queryKey: ['search'] }))).not.toContain('"title":"Before"')
  actions.remove(row)
  const undo = vi.mocked(toast).mock.calls.at(-1)?.[1]?.action
  if (!undo || typeof undo !== 'object' || !('onClick' in undo)) throw new Error('Missing Undo')
  undo.onClick({} as React.MouseEvent<HTMLButtonElement>)
  await vi.advanceTimersByTimeAsync(5100)
  expect(remove).not.toHaveBeenCalled()
  expect(named('After')).toHaveLength(1)
  actions.remove(row)
  await vi.advanceTimersByTimeAsync(5100)
  expect(remove).toHaveBeenCalledOnce()
  expect(named('After')).toEqual([])
  expect(named('Before')).toEqual([])
})

it('resolves names before matching and includes loaded archives without hidden rows', () => {
  client.setQueryData(agentsKey, [{ id: 'default' }])
  client.setQueryData(['chats', 'default'], [{ id: 'renamed', title: 'Current' }])
  client.setQueryData(['chats', 'default', 'archived'], [{ id: 'archive', title: 'Old archived', archived: true }])
  client.setQueryData(['chat-titles', 'default'], [
    { id: 'renamed', title: 'Old title', message_count: 2, last_active: 100 },
    { id: 'bot', title: 'Old bot', source: 'bot_room', message_count: 2 },
    { id: 'group', title: 'Group: Old chat', message_count: 2 },
  ])
  expect(read(() => useChatsByName('old', true)).map((r) => r.chatId)).toEqual(['archive'])
})

it('asks again as each server returns to the same search and accepts real empty results', async () => {
  setHermesIds(['env', 'vps'])
  client.setQueryData(agentsKey, [{ id: 'default' }, { id: 'vps~default' }])
  const links = vi.spyOn(gateway, 'useConnections').mockReturnValue({})
  const get = vi.spyOn(api, 'get').mockImplementation(async (path) => path.includes('search?')
    ? { results: path.includes('vps') ? [{ session_id: 'hit', title: 'Result', snippet: '>>>needle<<<' }] : [] }
    : { sessions: [] })
  const search = () => read(() => useChatSearch('needle'))
  const fetchLatest = () => client.getQueryCache().findAll({ queryKey: ['search'] }).at(-1)!.fetch()
  expect(search().failed).toBe(true)
  expect(get).not.toHaveBeenCalled()
  const open = { state: 'open', everOpened: true, away: false } as const
  links.mockReturnValue({ env: open })
  expect(search().failed).toBe(false)
  expect(await fetchLatest()).toEqual([])
  expect(search().failed).toBe(false)
  links.mockReturnValue({ env: open, vps: open })
  search()
  expect(await fetchLatest()).toMatchObject([{ chatId: 'hit' }])
  expect(search().results[0].chatId).toBe('hit')
})
