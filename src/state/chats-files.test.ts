import { beforeEach, expect, it, vi } from 'vitest'
import { answer, rpc, submits, untilThere } from './fake-hermes'

// A message's photos and files go up before its words do. Cut off half-way, they go again by themselves: only what
// isn't there yet, and a photo that is gets queued once more, should Hermes have let the chat go meanwhile.

const upload = vi.fn(async (file: File, _dir: string, onProgress?: (done: number) => void) => {
  onProgress?.(0.5)
  return `/opt/data/attachments/${file.name}`
})
vi.mock('@/features/media/upload', async (real) => ({
  ...(await real<typeof import('@/features/media/upload')>()),
  attachmentsDir: async () => '/opt/data/attachments',
  upload: (...args: Parameters<typeof upload>) => upload(...args),
}))
vi.mock('@/lib/data-url', () => ({ dataUrl: async (file: File) => `data:${file.type};base64,${btoa(file.name)}` }))

const { getChat, openChat, send } = await import('./chats')

const photo = (name: string) => new File(['x'], name, { type: 'image/jpeg' })
const notes = new File(['x'], 'notes.txt', { type: 'text/plain' })

/** Everything Hermes was asked about files, in order. */
const went = () =>
  rpc.mock.calls.flatMap(([method, params = {}]) =>
    /^(image|file)\./.test(method) ? [`${method} ${params.path ?? params.filename}`] : method === 'prompt.submit' ? ['the message'] : [],
  )

beforeEach(() => {
  rpc.mockImplementation(async (method, params = {}) =>
    method === 'image.attach_bytes' ? { path: `/tmp/${params.filename}` }
    : method === 'file.attach' ? { ref_path: params.path }
    : answer(method, params))
})

it('go up one by one, then the words, which name the files', async () => {
  await openChat('one', 'default')
  await send('one', 'Look', [photo('sea.jpg'), notes])
  expect(went()).toEqual(['image.attach_bytes sea.jpg', 'file.attach /opt/data/attachments/notes.txt', 'the message'])
  expect(submits()[0].text).toContain('/opt/data/attachments/notes.txt')
  expect(getChat('one')!.items.find((i) => i.kind === 'user')).toMatchObject({
    attachments: [{ path: '/tmp/sea.jpg' }, { path: '/opt/data/attachments/notes.txt', progress: undefined }],
  })
})

it('go again from where they were cut off', async () => {
  untilThere.mockImplementation(async (_hermes, send) => {
    for (;;) {
      try {
        return await send()
      } catch {
        // Over the next connection.
      }
    }
  })
  const answers = rpc.getMockImplementation()!
  let cut = true
  rpc.mockImplementation(async (method, params = {}) => {
    if (cut && params.filename === 'hill.jpg') {
      cut = false
      throw new Error('Lost connection to Hermes')
    }
    return answers(method, params)
  })
  upload.mockRejectedValueOnce(new Error('Can’t reach Hermes.'))
  await openChat('two', 'default')
  await send('two', 'Look', [photo('sea.jpg'), photo('hill.jpg'), notes])
  expect(went()).toEqual([
    'image.attach_bytes sea.jpg', 'image.attach_bytes hill.jpg',
    'image.detach /tmp/sea.jpg', 'image.attach /tmp/sea.jpg', 'image.attach_bytes hill.jpg',
    'image.detach /tmp/sea.jpg', 'image.attach /tmp/sea.jpg', 'image.detach /tmp/hill.jpg', 'image.attach /tmp/hill.jpg',
    'file.attach /opt/data/attachments/notes.txt',
    'the message',
  ])
  // Nothing was said of it in the chat, and there's nothing to try again.
  expect(getChat('two')!.items.map((i) => i.kind)).toEqual(['user'])
  expect(getChat('two')!.status).toBe('thinking')
})
