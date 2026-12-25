import { beforeEach, expect, it, vi } from 'vitest'

const heard: string[] = []
const fetch = vi.fn<typeof globalThis.fetch>()
vi.stubGlobal('fetch', fetch)
vi.stubGlobal('document', { cookie: 'murmur_servers=main.k3f9' })
vi.stubGlobal('window', { dispatchEvent: (event: Event) => heard.push(event.type) })

const { askMurmur } = await import('./murmur')
const { HERMES_GONE, HERMES_HEADER } = await import('./instance')
const { SESSION_CHECK } = await import('./rest')

beforeEach(() => {
  heard.length = 0
  fetch.mockReset().mockImplementation(async () => Response.json({ on: true }))
})

it('asks, or sends something as JSON, about one Hermes when it’s about one', async () => {
  await askMurmur('/murmur/anywhere')
  expect(fetch).toHaveBeenLastCalledWith('/murmur/anywhere', { cache: 'no-store' })
  await askMurmur('/murmur/anywhere', { method: 'POST', body: { on: true } })
  expect(fetch).toHaveBeenLastCalledWith('/murmur/anywhere', { cache: 'no-store', method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"on":true}' })
  await askMurmur('/murmur/said', { hermes: 'k3f9' })
  expect(new Headers(fetch.mock.lastCall![1]!.headers).get(HERMES_HEADER)).toBe('k3f9')
})

it('gives back what Murmur says, whether it went well or not', async () => {
  expect(await askMurmur('/murmur/anywhere')).toEqual({ ok: true, status: 200, data: { on: true } })
  fetch.mockResolvedValueOnce(new Response('<html>', { status: 502 }))
  expect(await askMurmur('/murmur/anywhere')).toEqual({ ok: false, status: 502, data: null })
  fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await expect(askMurmur('/murmur/anywhere')).rejects.toThrow('Can’t reach Murmur. Check your connection, then try again.')
})

it('has the app look again when Murmur has signed it out, or that Hermes is gone', async () => {
  const says = async (error: string, status: number) => {
    heard.length = 0
    fetch.mockResolvedValueOnce(Response.json({ error }, { status }))
    await askMurmur('/murmur/said')
    return [...heard]
  }
  expect(await says('signed_out', 401)).toEqual([SESSION_CHECK])
  expect(await says('hermes_gone', 409)).toEqual([HERMES_GONE])
  // Something else that wants a sign-in, not Murmur.
  expect(await says('unauthorized', 401)).toEqual([])
})
