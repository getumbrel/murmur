import { afterEach, expect, it, vi } from 'vitest'
import { api } from './rest'

afterEach(() => vi.unstubAllGlobals())

it('takes an answer that was cut off halfway for none', async () => {
  const cut = new ReadableStream({ pull: (answer) => answer.error(new TypeError('network error')) })
  vi.stubGlobal('fetch', async () => new Response(cut))
  await expect(api.get('/api/status')).rejects.toMatchObject({ status: 0, message: 'Can’t reach Hermes. Check that it’s running.' })
})
