import { QueryClient } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { emit, get, post, submits } from './fake-hermes'

vi.mock('@/features/agent-page/chats', () => ({}))
const { chatPlaced, openChat, send, wireChats } = await import('./chats')
const { editProject, wireProjects } = await import('./projects')

it('tells a chat that knows a project again once what it’s about has changed, and only then', async () => {
  const project = { id: 'p_1', name: 'Launch', about: 'On sale in March', hue: 30, icon: 'shop' as const, folder: '/data/projects/launch', agents: ['default'] }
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
