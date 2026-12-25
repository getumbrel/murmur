import { expect, it, vi } from 'vitest'
import { localActivities, mergeActivities } from '@/state/status'
import { appendOlder, nextOffset, type Stored } from '@/features/agent-page/pages'
import { directChats, mergeFeed, shelves } from './feed'
import { frontier } from './windows'
import { agentOrder } from '@/features/agent-page/chats'
import type { RoutineNews } from '@/state/routines'
import { keepSame } from './keep-same'

vi.mock('@/lib/transitions', () => ({}))

const a = { id: 'scout', name: 'Scout', isDefault: false, role: '', hue: 23 }
const agents = [a, { ...a, id: 'other~scout' }]
const row = (n: number): Stored => ({
  id: String(n), profile: 'scout', title: 'Note ' + n, last_active: n, message_count: 2,
})
const part = (server: string | null, sessions: Stored[], total = sessions.length, offset = 0) =>
  ({ server, offset, page: { sessions, total } })

it('advances by the regular window when an older pin travels along', () => {
  const first = part(null, [row(4), row(3), { ...row(1), pinned: true }], 4)
  const last = part(null, [row(2), row(1)], 4, 2)
  expect(nextOffset(first.page, 0, 2)).toBe(2)
  expect(nextOffset(last.page, 2, 2)).toBeUndefined()
  const chats = directChats([first], agents)
  expect(appendOlder(chats, [last.page]).map(c => c.id)).toEqual(['4', '3', '1', '2'])
  expect(directChats([first, last], agents).filter(c => c.pinned).map(c => c.id)).toEqual(['1'])
})

it('waits for the busier server before showing older chats, even with a pin outside its page', () => {
  const first = part(null, [row(8), row(7), { ...row(1), pinned: true }], 4)
  const other = part('other', [row(6), row(4)], 3)
  expect(frontier([first, other], 2)).toEqual({ cutoff: 7000, next: [{ server: null, offset: 2 }] })
  const second = part(null, [row(5), row(1)], 4, 2)
  expect(frontier([first, other, second], 2)).toEqual({ cutoff: 4000, next: [{ server: 'other', offset: 2 }] })
  expect(frontier([first, other, second, part('other', [row(2)], 3, 2)], 2)).toEqual({ cutoff: 0, next: [] })
})

it('orders chats and rooms together, newest first, with a separate owner for the same name on another server', () => {
  const direct = directChats([part(null, [row(5), row(1)]), part('other', [row(3)])], agents)
  const room = { id: 'group', name: 'Weekend', at: 4000, memberIds: [], memberHues: [], memberNames: [],
    live: false, unread: false, lead: 'room', chats: [{ id: 'room', title: '', at: 4000, createdAt: 0, unread: false, live: false }] }
  const list = mergeFeed(direct, [room], 0, new Set(), {})
  expect(list.map(c => c.id)).toEqual(['5', 'room', '3', '1'])
  expect(list[1].title).toBe('Weekend')
  expect(list[2]).toMatchObject({ agent: 'other~scout', latest: true })
  expect(mergeFeed(direct, [room], 3000, new Set(['chat/scout/5']), {}).map(c => c.id)).toEqual(['room', '3'])
})

it('keeps the hidden main chat once and omits archived, empty, hidden and unowned rows', () => {
  const sessions = [{ ...row(1), hidden: true }, { ...row(2), archived: true }, { ...row(3), message_count: 0 },
    { ...row(4), profile: 'removed' }, row(5)]
  const chats = directChats([part(null, sessions)], [{ ...a, mainChatAt: 12, mainChatId: '5' }])
  expect(chats).toHaveLength(1)
  expect(chats[0]).toMatchObject({ id: '5', main: true })
})

it('shelves pins across agents by recency without changing the newest chat for unread marks', () => {
  const pin = (n: number) => ({ ...row(n), pinned: true })
  const direct = directChats([part(null, [row(9), pin(2), pin(1)]), part('other', [pin(6)])], agents)
  const list = mergeFeed(direct, [], 0, new Set(), {})
  const groups = shelves(list, 9000)
  expect(groups.map(g => [g.label, g.items.map(c => c.id)])).toEqual([
    ['Pinned', ['6', '2', '1']], ['Today', ['9']],
  ])
  expect(groups[0].items[0]).toMatchObject({ agent: 'other~scout', latest: true })
  expect(groups[0].items[1]).not.toHaveProperty('latest')
  expect(groups[1].items[0]).toMatchObject({ latest: true })
  expect(shelves([], 9000)).toEqual([])
})

it('puts each main chat on its day once, and only an explicit pin moves it to Pinned', () => {
  const owners = agents.map((agent, i) => ({ ...agent, mainChatId: 'main', mainChatAt: 6000 - i * 2000 }))
  const main = { ...row(3), id: 'main', title: 'Bot Chat' }
  const project = (pinned: boolean) => {
    const direct = directChats([part(null, [row(7), row(5), { ...main, pinned }])], owners)
    return shelves(mergeFeed(direct, [], 0, new Set(), {}), 7000)
  }
  const days = project(false)
  expect(days.map(group => group.label)).toEqual(['Today'])
  expect(days[0].items.map(c => c.at)).toEqual([7000, 6000, 5000, 4000])
  expect(days[0].items[1]).toMatchObject({ title: 'Main chat', main: true, agent: 'scout' })
  const pinned = project(true)
  expect(pinned[0]).toMatchObject({ label: 'Pinned', items: [{ id: 'main', main: true, pinned: true }] })
  expect(pinned[1].items.map(c => c.at)).toEqual([7000, 5000, 4000])
})

it('leads each agent’s list with the main chat, then pins, even in a short list', () => {
  const owner = { ...a, mainChatId: '1', mainChatAt: 1000 }
  const direct = directChats([part(null, [row(6), row(5), row(4), { ...row(3), pinned: true }, row(2)])], [owner])
  expect(agentOrder(direct).slice(0, 3).map(c => c.id)).toEqual(['1', '3', '6'])
  expect(agentOrder(direct, 2).map(c => c.id)).toEqual(['1', '3', '6', '5'])
  expect(agentOrder(direct, 2, 5).map(c => c.id)).toEqual(['1', '3', '6', '5', '4'])
})

it('keeps unrelated rows when a chat starts working and when it changes position', () => {
  const chats = directChats([part(null, [row(5), row(4), row(1)])], agents)
  const list = mergeFeed(chats, [], 0, new Set(), {})
  const working = keepSame(list, mergeFeed(chats, [], 0, new Set(), { '1': 'working' }))
  expect(working[0]).toBe(list[0])
  expect(working[1]).toBe(list[1])
  const moved = keepSame(working, mergeFeed([...chats.slice(0, 2), { ...chats[2], at: 6500 }], [], 0, new Set(), {}))
  expect(moved[2]).toBe(list[1])
})

it('keeps two copies separate while saving, reading and deleting a chat', () => {
  const owners = agents.map(a => ({ ...a, mainChatId:'4', mainChatAt:6000 }))
  const direct = directChats([part(null,[row(5)]),part('other',[{...row(5),title:'Copy'}])],owners)
  const saved = [...direct,...direct]
  expect(mergeFeed(saved,[],0,new Set(),{})).toHaveLength(4)
  const after = mergeFeed(saved,[],0,new Set(['chat/scout/5']),{})
  expect(after).toHaveLength(3)
  expect(after.find(c => c.id === '5')?.title).toBe('Copy')
  expect(keepSame(after, after.map(c=>({...c})))).toBe(after)
})

it('retains continued runs, separates findings from titles and promotes only present chats', () => {
  const run = {id:'weather', routineName:'Weather', routineId:'w', at:3000,lastAt:8000,finished:true,messageCount:2}
  const news = (chat?: string) => ({routine:{name:'Weather',chat}, latest:{run,text:'Rain'}} as RoutineNews)
  const project = (chat?: string) => directChats([part(null,[row(7),row(5)])], [a], new Map([[a.id, {
    runs:[{...run,id:'continued',lastAt:1000,finished:false}], news:[news(chat)],
  }]]))
  expect(project().find(c=>c.id === 'continued')).toMatchObject({routine:true,result:false})
  expect(project().find(c=>c.id === 'weather')).toMatchObject({title:'Weather',preview:'Rain'})
  expect(project('5').find(c=>c.id === '5')).toMatchObject({at:8000,reported:true})
  expect(project('archived').some(c=>c.id === 'archived')).toBe(false)
})

it('decides whose chat is newest before the page cutoff hides it', () => {
  const pin = { ...row(1), pinned: true }
  const direct = directChats([part(null, [row(3), pin]), part('other', [row(6)])], agents)
  for (const cutoff of [4000, 0]) {
    const rows = mergeFeed([...direct, ...direct], [], cutoff, new Set(), {})
    expect(rows.find(c => c.id === '1')).not.toHaveProperty('latest')
  }
  const gone = new Set(['chat/scout/3'])
  expect(mergeFeed(direct, [], 4000, gone, {}).at(-1)).toMatchObject({ id: '1', latest: true })
})

it('checks the roster when the older pin is the only chat in the combined page for its agent', () => {
  const pin = { ...row(1), pinned: true }
  const direct = directChats([part(null, [pin])], [a])
  const owners = [{ ...a, lastChat: { id: 'new', at: 3000, title: 'Carrots' } }]
  const latest = (gone: Set<string>) => mergeFeed(direct, [], 4000, gone, {}, owners)[0]
  expect(latest(new Set())).not.toHaveProperty('latest')
  expect(latest(new Set(['chat/scout/new']))).toHaveProperty('latest', true)
})

it('keeps work and questions with their owner', () => {
  const pin = { ...row(5), pinned: true }
  const direct = directChats([part(null, [pin]), part('other', [pin])], agents)
  const work = localActivities({ '5': { id: '5', profile: 'scout', status: 'waiting' } })
  const active = mergeActivities(work, {})
  const list = mergeFeed(direct, [], 0, new Set(), active)
  expect(list).toMatchObject([
    { agent: 'scout', busy: 'waiting' },
    { agent: 'other~scout', at: 5000, busy: undefined },
  ])
  const idle = localActivities({ '5': { id: '5', profile: 'other~scout', status: 'idle', runtimeId: 'live' } })
  expect(mergeActivities(idle, active)).toEqual(active)
})
