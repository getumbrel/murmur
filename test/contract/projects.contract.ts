// Projects (src/state/projects.ts, server/side-chats.ts): Hermes keeps a
// project, its folder and its agents, and which chats are in it. What they
// know is a file in that folder, which each chat is told with a message there.

import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import { olderThan } from '../../shared/native-app.ts'
import { changeNote, firstMessage, MOST_ASKS, newNotes, NOTES_FILE, projectNews, PROJECTS_SINCE, roomContext, roomPrefix, startedFrom, toldBy } from '@shared/projects.ts'
import { along } from '@shared/routines.ts'
import { agentName, api, connect, MURMUR, modelRequests, newChat, q, removeAgent, sleep, turn, whenIdle, type Socket } from './client'

type Row = { id: string; name: string; description?: string; icon?: string; color?: string; primary_path?: string; archived?: boolean; agents?: string[]; created_at?: number }
type Session = { id: string; title?: string | null; project_id?: string | null; cwd?: string | null; message_count?: number }
type Node = { id: string; isAuto?: boolean; previewSessions?: Session[] }

describe.skipIf(olderThan(inject('hermes').version, PROJECTS_SINCE))('projects', () => {
  let socket: Socket
  let folder: string
  let home: string
  let project: Row
  const member = agentName('mate')
  const stamp = Date.now().toString(36)
  const FACT = `The gap for the oven is ${stamp} wide`
  const NOTES = newNotes('Kitchen', [FACT])
  const place = () => ({ name: 'Kitchen', folder, mates: [{ id: 'default', name: 'Hermes', role: '' }, { id: member, name: 'Mate', role: '' }] })
  const chatIn = (agent = 'default') => socket.request<{ session_id: string; stored_session_id: string }>('session.create', {
    profile: agent, source: 'desktop', project_id: project.id, cwd: folder,
  })

  const list = async (profile = 'default') => (await socket.request<{ projects: Row[] }>('projects.list', { profile })).projects
  const inProject = async (agent = 'default') => {
    const { projects } = await socket.request<{ projects: Node[] }>('projects.tree', { profile: agent, per_project_limit: 100 })
    return projects.find((p) => p.id === project.id)?.previewSessions ?? []
  }
  const row = (id: string, agent = 'default') => api.get<Session>(`/api/sessions/${id}?${q(agent)}`)
  /** What the model was sent in the turn that said `mark`. */
  const heard = async (mark: string) =>
    (await modelRequests()).map((r) => JSON.stringify(r.body)).find((sent) => sent.includes(mark) && sent.includes('"tools":[{'))

  beforeAll(async () => {
    socket = await connect()
    await socket.request('profiles.create', { name: member, share_auth: true }, 120_000)
    home = (await api.get<{ cwd: string }>('/api/fs/default-cwd')).cwd
    folder = `${home}/projects/contract-${stamp}`
    await api.post('/api/files/mkdir', { path: folder })
    await api.post('/api/fs/write-text', { path: `${folder}/${NOTES_FILE}`, content: NOTES })
    const made = await socket.request<{ project: Row }>('projects.create', { name: 'Kitchen', description: 'Redoing it', folders: [folder], icon: 'home', color: '#ff8800' })
    project = made.project
  })
  afterAll(async () => {
    if (project) await socket.request('projects.delete', { id: project.id }).catch(() => {})
    await removeAgent(member)
    socket?.close()
  })

  it('keeps a project’s name, look, folder and agents', async () => {
    const kept = (await list()).find((p) => p.id === project.id)
    expect(kept).toMatchObject({ name: 'Kitchen', description: 'Redoing it', icon: 'home', color: '#ff8800', primary_path: folder, archived: false, agents: ['default'], created_at: expect.any(Number) })
    await socket.request('projects.update', { id: project.id, name: 'New kitchen', description: '', icon: 'food', color: '#00aa55' })
    await socket.request('projects.set_agents', { id: project.id, agents: ['default', member] })
    expect((await list()).find((p) => p.id === project.id)).toMatchObject({
      name: 'New kitchen', icon: 'food', color: '#00aa55', agents: expect.arrayContaining(['default', member]),
    })
  })

  it('is another agent’s alone when it’s made with them: listed, changed and deleted as theirs', async () => {
    const own = `${home}/projects/contract-own-${stamp}`
    await api.post('/api/files/mkdir', { path: own })
    const { project: theirs } = await socket.request<{ project: Row }>('projects.create', { profile: member, name: 'Theirs', folders: [own] })
    expect((await list(member)).find((p) => p.id === theirs.id)?.agents).toEqual([member])
    expect((await list()).some((p) => p.id === theirs.id)).toBe(false)
    await socket.request('projects.update', { profile: member, id: theirs.id, name: 'Still theirs' })
    expect((await list(member)).find((p) => p.id === theirs.id)?.name).toBe('Still theirs')
    await socket.request('projects.delete', { profile: member, id: theirs.id })
    expect((await list(member)).some((p) => p.id === theirs.id)).toBe(false)
  })

  it('keeps its notes in the folder, says when they were written, and that a file isn’t there', async () => {
    const path = `${folder}/${NOTES_FILE}`
    const read = () => api.get<{ text: string }>(`/api/fs/read-text?path=${encodeURIComponent(path)}`).then((r) => r.text)
    const written = async () => {
      const { entries } = await api.get<{ entries: { name: string; mtime: number }[] }>(`/api/files?path=${encodeURIComponent(folder)}`)
      return entries.find((e) => e.name === NOTES_FILE)!.mtime * 1000
    }
    expect(await read()).toBe(NOTES)
    const next = changeNote(NOTES, 'how', { now: 'Keep it short' })
    // (The second time with nothing new in them: so its chats hear that what the project's about has changed.)
    for (const content of [next, next]) {
      const before = await written()
      await sleep(50)
      await api.post('/api/fs/write-text', { path, content })
      expect(await written()).toBeGreaterThan(before)
      expect(await read()).toBe(content)
    }
    // (Told from a read that failed by this alone: src/state/projects.ts.)
    await expect(api.get(`/api/fs/read-text?path=${encodeURIComponent(`${folder}/none.md`)}`)).rejects.toThrow('→ 404')
    await expect(api.get(`/api/files?path=${encodeURIComponent(`${folder}/none`)}`)).rejects.toThrow('→ 404')
  })

  it.each([['its own agent', () => 'default'], ['another agent in it', () => member]])('starts %s’s chat in it, and keeps what was told with a message', async (_, who) => {
    const agent = who()
    const chat = await chatIn(agent)
    const told = { project: project.id, notes: 1700000000123, chats: 0, mates: `default,${member}` }
    const more = projectNews(place(), { notes: NOTES, how: true, elsewhere: [], told })
    await turn(socket, chat.session_id, `[[say: hello from ${agent}]]\n\n${along({ found: [], more })}`, agent)
    const { messages } = await api.get<{ messages: { role: string; content: string }[] }>(`/api/sessions/${chat.stored_session_id}/messages?${q(agent)}`)
    expect(toldBy(messages.find((m) => m.role === 'user')!.content)).toEqual(told)
    expect(await heard(`[[say: hello from ${agent}]]`)).toContain(FACT)
    expect(await row(chat.stored_session_id, agent)).toMatchObject({ project_id: project.id, cwd: folder })
    expect((await inProject(agent)).map((s) => s.id)).toContain(chat.stored_session_id)
  })

  it('takes a chat that’s under way in, and lets it out', async () => {
    const chat = await newChat(socket)
    await turn(socket, chat.runtime, '[[say: a chat of its own]]')
    await socket.wire()!.place(chat.runtime, project.id, folder)
    expect(await row(chat.stored)).toMatchObject({ project_id: project.id, cwd: folder })
    expect((await inProject()).map((s) => s.id)).toContain(chat.stored)

    await socket.wire()!.place(chat.runtime, null, home)
    const out = await row(chat.stored)
    expect(out.project_id).toBeFalsy()
    expect(out.cwd).toBe(home)
    expect((await inProject()).map((s) => s.id)).not.toContain(chat.stored)
  })

  it('takes in only the chats of who’s in it', async () => {
    const chat = await socket.request<{ session_id: string; stored_session_id: string }>('session.create', { profile: member, source: 'desktop' })
    await turn(socket, chat.session_id, '[[say: a chat of the mate’s]]', member)
    const into = () => socket.wire()!.place(chat.session_id, project.id, folder)
    await socket.request('projects.set_agents', { id: project.id, agents: ['default'] })
    await expect(into()).rejects.toThrow()
    await socket.request('projects.set_agents', { id: project.id, agents: ['default', member] })
    await into()
    expect((await inProject(member)).map((s) => s.id)).toContain(chat.stored_session_id)
  })

  it('leaves a chat that’s mid-reply where it is', async () => {
    const chat = await newChat(socket)
    await socket.request('prompt.submit', { session_id: chat.runtime, profile: 'default', text: '[[slow: 200]] [[say: one two three four five six seven eight nine ten]]' })
    await expect(socket.wire()!.place(chat.runtime, project.id, folder)).rejects.toMatchObject({ code: 4009 })
    expect((await row(chat.stored)).project_id).toBeFalsy()
    await whenIdle(() => socket.wire()!.place(chat.runtime, project.id, folder))
    expect(await row(chat.stored)).toMatchObject({ project_id: project.id, cwd: folder })
  })

  describe('a chat an agent starts', () => {
    const start = async (body: Record<string, unknown>) => {
      const res = await fetch(`${MURMUR}/murmur/side-chats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agent: 'default', project: project.id, name: 'Kitchen', folder, mates: ['default', member], chat: 'parent', ...body }),
      })
      return { status: res.status, ...((await res.json()) as { chats?: ({ agent: string; id: string } | null)[]; ok?: boolean }) }
    }
    const asks = [
      { title: `Ovens ${stamp}`, brief: `[[say: ovens compared ${stamp}]]` },
      { title: `Floors ${stamp}`, brief: `[[say: floors priced ${stamp}]]` },
    ]
    const messages = (id: string, agent = 'default') =>
      api.get<{ messages: { role: string; content: string }[] }>(`/api/sessions/${id}/messages?${q(agent)}&order=latest&limit=100`).then((r) => r.messages)
    const settled = async (id: string, text: string, agent?: string) => {
      for (let i = 0; i < 60; i++) {
        const rows = await messages(id, agent)
        if (rows.some((m) => m.role === 'assistant' && String(m.content).includes(text))) return rows
        await sleep(500)
      }
      throw new Error(`The chat never said “${text}”`)
    }

    it('is named, in the project, told its brief and where it came from, and made once however often it’s asked for', async () => {
      const first = await start({ asks })
      expect(first.chats).toEqual([{ agent: 'default', id: expect.any(String) }, { agent: 'default', id: expect.any(String) }])
      const rows = await settled(first.chats![0]!.id, `ovens compared ${stamp}`)
      expect(await row(first.chats![0]!.id)).toMatchObject({ title: asks[0].title, project_id: project.id, cwd: folder })
      const said = rows.filter((m) => m.role === 'user')
      const notes = (await api.get<{ text: string }>(`/api/fs/read-text?path=${encodeURIComponent(`${folder}/${NOTES_FILE}`)}`)).text
      expect(said.map((m) => m.content)).toEqual([firstMessage(asks[0], { project: project.id, name: 'Kitchen', folder, mates: ['default', member] }, notes, { agent: 'default', chat: 'parent' }, true)])
      expect(startedFrom(said[0].content)).toEqual({ agent: 'default', chat: 'parent' })
      expect(await heard(asks[0].brief)).toContain(FACT)

      await settled(first.chats![1]!.id, `floors priced ${stamp}`)
      expect((await start({ asks })).chats).toEqual(first.chats)
      expect((await messages(first.chats![0]!.id)).filter((m) => m.role === 'user')).toHaveLength(1)
    })

    it('is on the model the project has for them, and is the same chat once that changes', async () => {
      const { provider } = await api.get<{ provider: string }>('/api/model/info')
      const ask = { title: `Taps ${stamp}`, brief: `[[say: taps chosen ${stamp}]]` }
      const first = await start({ asks: [ask], model: { model: 'murmur-fake-large', provider } })
      await settled(first.chats![0]!.id, `taps chosen ${stamp}`)
      expect((await modelRequests()).find((r) => JSON.stringify(r.body).includes(ask.brief))?.body).toMatchObject({ model: 'murmur-fake-large' })
      expect((await start({ asks: [ask] })).chats).toEqual(first.chats)
    })

    it('is another agent’s in the project, on their own model, when the ask names them', async () => {
      const ask = { title: `Lamps ${stamp}`, brief: `[[say: lamps found ${stamp}]]`, agent: member }
      const { chats } = await start({ asks: [ask], model: { model: 'murmur-fake-large', provider: 'none' } })
      expect(chats![0]!.agent).toBe(member)
      const rows = await settled(chats![0]!.id, `lamps found ${stamp}`, member)
      expect(startedFrom(rows.find((m) => m.role === 'user')!.content)).toEqual({ agent: 'default', chat: 'parent' })
      expect((await inProject(member)).map((s) => s.id)).toContain(chats![0]!.id)
      expect(await heard(ask.brief)).toContain(FACT)
      expect((await modelRequests()).find((r) => JSON.stringify(r.body).includes(ask.brief))?.body).not.toMatchObject({ model: 'murmur-fake-large' })
    })

    it('is found again without starting one, wherever the chat that asked is by then', async () => {
      const { chats } = await start({ asks: [asks[0]] })
      const never = { title: `Never ${stamp}`, brief: 'Not asked for in a reply that ended' }
      expect((await start({ asks: [asks[0], never], find: true, project: undefined, folder: undefined, mates: undefined })).chats).toEqual([chats![0], null])
      expect((await inProject()).some((s) => s.title === never.title)).toBe(false)
    })

    it('stays deleted', async () => {
      const { chats } = await start({ asks: [asks[1]] })
      await whenIdle(() => socket.request('session.delete', { session_id: chats![0]!.id, profile: 'default' }))
      expect((await start({ asks: [asks[1]] })).chats).toEqual([null])
      expect((await start({ asks: [asks[1]], find: true })).chats).toEqual([null])
    })

    it('starts from a reply nobody waited for', async () => {
      const chat = await chatIn()
      const title = `Sinks ${stamp}`
      // The brief's own words are what the fake model answers from there.
      const reply = `On it.\n::chat{title="${title}" brief="Look at sinks"}`
      await socket.request('prompt.submit', { session_id: chat.session_id, profile: 'default', text: `[[slow: 200]] [[say: ${reply}]]` })
      expect(await start({ chat: chat.stored_session_id })).toMatchObject({ ok: true })
      let found: Session | undefined
      for (let i = 0; i < 60 && !found; i++) {
        await sleep(500)
        found = (await inProject()).find((s) => s.title === title)
      }
      expect(found).toBeDefined()
    })

    it('waits for a message just sent, which Hermes says is there until its reply is over', async () => {
      const chat = await chatIn()
      for (const said of ['one', 'two', 'three']) {
        await socket.request('prompt.submit', { session_id: chat.session_id, profile: 'default', text: `[[slow: 50]] [[say: ${said}]]` })
        for (;;) {
          const now = await socket.request<{ running: boolean; pending: unknown[] }>('session.resume', { session_id: chat.stored_session_id, profile: 'default', omit_messages: true })
          if (!now.running && !now.pending.length) break
        }
        expect((await messages(chat.stored_session_id)).at(-1)).toMatchObject({ role: 'assistant', content: said })
      }
    })

    it('is not started by a reply that was stopped', async () => {
      const chat = await chatIn()
      const title = `Lights ${stamp}`
      const reply = `On it.\n::chat{title="${title}" brief="Look at lights"}\n${'And then some more. '.repeat(20)}`
      await socket.request('prompt.submit', { session_id: chat.session_id, profile: 'default', text: `[[slow: 200]] [[say: ${reply}]]` })
      await socket.until('its asks', () => JSON.stringify(socket.of(chat.session_id).filter((e) => e.type === 'message.delta')).includes('more') || undefined)
      await socket.request('session.interrupt', { session_id: chat.session_id })
      await socket.event('message.complete', chat.session_id)
      // Whoever follows it only now goes by what Hermes kept.
      expect(await start({ chat: chat.stored_session_id })).toMatchObject({ ok: true })
      await sleep(3000)
      expect((await messages(chat.stored_session_id)).some((m) => String(m.content).includes(title) && m.role === 'assistant')).toBe(true)
      expect((await inProject()).some((s) => s.title === title)).toBe(false)
    })

    it('is turned away without a brief, and past the most at once', async () => {
      expect((await start({ asks: [{ title: 'No brief' }] })).status).toBe(400)
      expect((await start({ asks: Array.from({ length: MOST_ASKS + 1 }, () => asks[0]) })).status).toBe(400)
    })
  })

  it('tells a group what the project knows, once for each version of its notes', async () => {
    const room = `${roomPrefix(project.id)}${stamp}`
    await socket.request('groups.create', {
      room_id: room,
      name: 'Kitchen crew',
      members: [
        { member_id: 'default', profile: 'default', handle: 'hermes', display_name: 'Hermes' },
        { member_id: member, profile: member, handle: member, display_name: 'Mate' },
      ],
    })
    try {
      const context = { room_id: room, event_id: 'notes-1', ...roomContext({ name: 'Kitchen', folder }, { know: [FACT], how: [] }) }
      await socket.request('groups.context', context)
      await socket.request('groups.context', context)
      const ask = `@${member} [[say: read them ${stamp}]]`
      await socket.request('groups.send', { room_id: room, event_id: 'ask', payload: { text: ask, thread_id: 'main' } })
      let sent: string | undefined
      for (let i = 0; i < 60 && !sent; i++) {
        await sleep(500)
        sent = await heard(`read them ${stamp}`)
      }
      expect(sent).toContain(FACT)
      expect(sent!.split(FACT)).toHaveLength(2)
    } finally {
      await socket.request('groups.disband', { room_id: room }).catch(() => {})
    }
  })

  it('gives its chats and its folder back when it’s deleted', async () => {
    const [chat] = await inProject()
    await socket.request('projects.delete', { id: project.id })
    expect((await list()).some((p) => p.id === project.id)).toBe(false)
    expect((await row(chat.id)).id).toBe(chat.id)
    expect((await api.get<{ text: string }>(`/api/fs/read-text?path=${encodeURIComponent(`${folder}/${NOTES_FILE}`)}`)).text).toContain(FACT)
  })
})
