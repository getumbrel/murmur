import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { asked as askedFor, emit, get, patch, post, resume, rpc, submits } from './fake-hermes'

vi.mock('@/features/agent-page/chats', () => ({}))
const { chatPlaced, getChat, openChat, send, wireChats } = await import('./chats')
const { editProject, joinIn, moveChat, projectAt, wireProjects } = await import('./projects')

const project = { id: 'p_1', name: 'Launch', about: 'On sale in March', hue: 30, icon: 'shop' as const, folder: '/data/projects/launch', agents: ['default'] }

it('tells a chat that knows a project again once what it’s about has changed, and only then', async () => {
  const notes = { name: 'PROJECT-NOTES.md', text: '# Launch\n\n## What we know\n- Posters are A3\n', mtime: 1 }
  get.mockImplementation(async (path) =>
    path.startsWith('/api/files') ? { entries: [notes] } : path.endsWith(notes.name) ? { text: notes.text } : { messages: [] })
  post.mockImplementation(async (_path, body) => Object.assign(notes, { text: (body as { content: string }).content, mtime: notes.mtime + 1 }))
  const client = new QueryClient()
  client.setQueryData(['projects', 'default'], [project])
  wireChats()
  wireProjects(client)
  await openChat('one', 'default')
  chatPlaced('one', { project: project.id, cwd: project.folder })
  const asked = async (text: string) => {
    const before = submits().length
    await send('one', text)
    await vi.waitFor(() => expect(submits()).toHaveLength(before + 1))
    emit('message.complete', { text: 'Done.', status: 'complete' })
    return submits().at(-1)!.text
  }

  expect(await asked('Write the ad')).toContain('On sale in March')
  await editProject(project, { ...project, icon: 'idea' })
  expect(await asked('Shorter')).toBe('Shorter')
  await editProject(project, { ...project, about: 'On sale in June' })
  expect(await asked('Now the poster')).toMatch(/On sale in June.*Posters are A3/s)
  expect(await asked('Bigger')).toBe('Bigger')
})

describe('the project a chat is in', () => {
  const inside = { ...project, id: 'p_2', folder: `${project.folder}/posters` }
  const at = (place: Parameters<typeof projectAt>[2], agent = 'default') => projectAt([project, inside], agent, place)?.id

  it('is the one it was put in, or none once it was taken out of it, wherever it works', () => {
    expect(at({ project: 'p_1', cwd: inside.folder })).toBe('p_1')
    expect(at({ project: '', cwd: project.folder })).toBeUndefined()
  })

  it('is otherwise the innermost whose folder it works in, of its agent’s', () => {
    expect(at({ cwd: project.folder })).toBe('p_1')
    expect(at({ cwd: `${inside.folder}/drafts` })).toBe('p_2')
    expect(at({ cwd: `${project.folder}-2` })).toBeUndefined()
    expect(at({ cwd: project.folder }, 'scout')).toBeUndefined()
    expect(at({})).toBeUndefined()
  })
})

describe('moving a chat where the dashboard keeps it', () => {
  /** Hermes has these chats open, whoever for, and says this of a change to where one works. */
  const hermes = (open: { id: string; session_key: string }[], change: () => unknown = () => ({})) =>
    rpc.mockImplementation(async (method) => (method === 'session.active_list' ? { sessions: open } : method === 'session.cwd.set' ? change() : {}))

  it.each([
    ['changes it as it stands where somebody has it open', [{ id: 'rt9', session_key: 'two' }], ['session.cwd.set', { session_id: 'rt9', cwd: project.folder }]],
    ['changes it as it’s stored where nobody does', [{ id: 'rt9', session_key: 'three' }], ['session.workspace.move', { session_key: 'two', profile: 'default', cwd: project.folder }]],
  ])('%s, and never opens it here', async (_, open, change) => {
    hermes(open)
    await moveChat('default', 'two', project)
    // (A page on a chat it doesn't know would turn down what its agent asks, for everyone.)
    expect(rpc.mock.calls.map(([method, params]) => [method, params])).toEqual([['session.active_list', { profile: 'default' }], change])
    expect(patch).toHaveBeenCalledExactlyOnceWith('/api/sessions/two', expect.objectContaining({ project_membership: { state: 'assigned', project_id: 'p_1' } }))
  })

  it('leaves it where it is in the middle of a reply', async () => {
    hermes([{ id: 'rt9', session_key: 'two' }], () => { throw Object.assign(new Error('session busy'), { code: 4009 }) })
    await expect(moveChat('default', 'two', project)).rejects.toMatchObject({ code: 4009 })
    expect(patch).not.toHaveBeenCalled()
  })

  it('takes it out of its project by saying so, whatever folder it works in', async () => {
    get.mockImplementation(async (path) => (path === '/api/fs/default-cwd' ? { cwd: '/data' } : {}))
    hermes([])
    await moveChat('default', 'two', null)
    expect(askedFor('session.workspace.move')).toEqual([{ session_key: 'two', profile: 'default', cwd: '/data' }])
    expect(patch).toHaveBeenCalledExactlyOnceWith('/api/sessions/two', expect.objectContaining({ project_membership: { state: 'detached' } }))
  })
})

it('tells the agent of a chat that isn’t open here that it’s in a project now, opening it for that', async () => {
  vi.stubGlobal('location', { pathname: '/' })
  get.mockImplementation(async (path) => (path.startsWith('/api/files') ? { entries: [] } : { messages: [] }))
  resume.mockResolvedValue({ session_id: 'rt4', running: false })
  await joinIn(project, 'default', 'four')
  expect(submits()).toEqual([expect.objectContaining({ session_id: 'rt4', display_kind: 'hidden', text: expect.stringContaining('On sale in March') })])
  // Known here, what its agent asks as it answers is asked of the person.
  expect(getChat('four')).toMatchObject({ runtimeId: 'rt4', status: 'thinking' })
})
