import { expect, it, vi } from 'vitest'
import { api, HermesError } from '@/hermes/rest'
import { capped, frontier, readListing, readWindows, usable } from './windows'
import { directChats } from './feed'

vi.mock('@/lib/transitions', () => ({}))

const owner = { id: 'sky', name: 'Sky', isDefault: true, hue: 25, role: '' }
const rows = Array.from({ length: 530 }, (_, i) => ({ id: 'n'+i, last_active: 600-i, profile: 'sky', message_count: 1 }))
const source = { server: null, owner: owner.id }
const page = (list: typeof rows) => async (offset: number, limit: number) => ({ sessions: list.slice(offset, offset+limit), total: list.length })

it('keeps every conversation past the 500th, including another owner and an extra pin', async () => {
  expect(['0.21.4', '0.21.5', '0.21.6', '1.0.3'].map(capped)).toEqual([true,true,false,false])
  const read = page(rows)
  let parts = await readWindows(source, [], false, read)
  parts[0].page.sessions.push({...rows[529], pinned: true})
  while (frontier(parts).next.length) parts = await readWindows(source, parts, true, read)
  const second = { ...source, owner: 'b' }
  const other = await readWindows(second, [], false, page([{...rows[0], id:'b1',profile:'b'}]))
  expect(directChats([...parts,...other], [owner,{...owner,id:'b'}])).toHaveLength(531)
})

it('catches a shifted boundary and only refreshes the start when its last row is unchanged', async () => {
  const before = rows.slice(0,121)
  const after = before.slice(1)
  const first = await readWindows(source, [], false, page(before))
  const two = await readWindows(source, first, true, page(after))
  expect(directChats(two,[owner]).map(c=>c.id)).toEqual(after.map(c=>c.id))
  const read = vi.fn(page(rows))
  let parts = await readWindows(source, [], false, read)
  for (let i=0;i<3;i++) parts = await readWindows(source, parts, true, read)
  read.mockClear()
  expect(await readWindows(source, parts, false, read)).toEqual(parts)
  expect(read).toHaveBeenCalledTimes(1)
})

it('switches incomplete combined answers to ordinary reads and respects an individual denial', async () => {
  for (const bad of [{}, {sessions: [{}]}, {sessions: rows.slice(0,4),total:70},
    {sessions:[{...rows[1], profile:undefined}],total:1}, {sessions:[],total:0,errors:[{}]}]) {
    expect(usable(bad as never,0,60,true)).toBe(false)
  }
  const get = vi.spyOn(api,'get').mockRejectedValue(new HermesError(403,'denied'))
  try {
    const signal = new AbortController().signal
    expect(await readListing({server:null},[],false,signal)).toMatchObject({individual:true})
    await expect(readListing(source,[],false,signal)).rejects.toMatchObject({status:403})
    get.mockResolvedValueOnce({sessions:[{...rows[0],profile:undefined}],total:1})
    const {parts} = await readListing(source,[],false,signal)
    expect(parts[0].page.sessions[0].profile).toBe('sky')
  } finally { get.mockRestore() }
})
