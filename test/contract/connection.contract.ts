// How Murmur's server finds and signs in to a Hermes (server/hermes.ts): the
// public status probe, password sign-in, token refresh and socket tickets, at
// its dashboard and at its Webapp.

import http from 'node:http'
import type net from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import { createHermes, MIN_HERMES_VERSION, outdatedHermes } from '../../server/hermes.ts'
import { createProxy } from '../../server/proxy.ts'
import { HERMES_PASSWORD, HERMES_USERNAME } from './harness'
import { api, HERMES, MURMUR, UMBREL_IMAGE } from './client'

describe('finding Hermes', () => {
  it('says what it is and whether it needs a sign-in, without one', async () => {
    const status = await (await fetch(`${HERMES.url}/api/status`)).json()
    expect(status.version).toEqual(expect.any(String))
    expect(status.auth_required).toBe(true)
    expect(outdatedHermes(status.version)).toBe(false)
    if (process.env.HERMES_IMAGE === 'minimum') expect(status.version).toBe(MIN_HERMES_VERSION)
    expect(status.gateway_running).toBe(true)
    expect(typeof status.gateway_busy).toBe('boolean')
    expect(status.install_id).toEqual(expect.any(String))
    // In a container, where `hermes update` can't apply: Murmur says to pull a newer image instead.
    expect(status.can_update_hermes).toBe(false)
  })

  it('answers /api/health with its version', async () => {
    const health = await (await fetch(`${HERMES.url}/api/health`)).json()
    expect(health.version).toBe(HERMES.version)
  })

  it('keeps its API behind the sign-in', async () => {
    expect((await fetch(`${HERMES.url}/api/profiles`)).status).toBe(401)
  })
})

describe.each([['dashboard', HERMES.url], ['Webapp', HERMES.webapp]])('password sign-in to its %s', (_, url) => {
  const as = (password: string) =>
    createHermes({ id: 'main', name: 'Hermes', url, source: 'saved', credentials: { username: HERMES_USERNAME, password } })
  const hermes = as(HERMES_PASSWORD)

  it('offers a provider that takes a password', async () => {
    const { providers } = await (await fetch(`${url}/api/auth/providers`)).json()
    expect(providers).toContainEqual(expect.objectContaining({ name: expect.any(String), supports_password: true }))
  })

  it('refuses a wrong password, then takes the right one', async () => {
    expect(await as('not-it').check()).toMatchObject({ status: 'bad-login', mode: 'password', signIns: ['password'] })
    expect(await hermes.check()).toMatchObject({ status: 'connected', mode: 'password' })
  })

  it('takes the access token as a Bearer token, and mints socket tickets with it', async () => {
    const { headers } = await hermes.restAuth()
    expect(headers).toEqual({ authorization: expect.stringMatching(/^Bearer ./) })
    expect((await fetch(`${url}/api/sessions?limit=1`, { headers })).ok).toBe(true)
    expect(await hermes.peek([['profiles.list']])).toMatchObject([{ profiles: expect.any(Array) }])
  })

  it('renews it without the password', async () => {
    const { credential } = await hermes.restAuth()
    hermes.reject(credential)
    const asked = vi.spyOn(globalThis, 'fetch')
    const { headers } = await hermes.restAuth()
    expect(asked.mock.calls.map(([to]) => String(to))).toEqual([`${url}/auth/native/refresh`])
    asked.mockRestore()
    expect(headers.authorization).not.toBe(`Bearer ${credential}`)
    expect((await fetch(`${url}/api/sessions?limit=1`, { headers })).ok).toBe(true)
  })

  // Safari and Firefox say with each socket where its page came from, and the Webapp asks a page of its own for more than a
  // sign-in before it opens a plugin's: a call on ChatGPT, or an iPhone's microphone in any other.
  it.each(['kanban/events', ...(UMBREL_IMAGE ? ['murmur-voice/hear?profile=default'] : [])])('opens a plugin’s socket for any browser: %s', async (path) => {
    const proxy = createProxy(() => hermes)
    const murmur = http.createServer().on('upgrade', (req, socket, head) => void proxy.proxyUpgrade(req, socket as net.Socket, head, new URL(req.url!, MURMUR), null))
    await new Promise<void>((done) => murmur.listen(0, '127.0.0.1', done))
    const opens = (headers: Record<string, string>) =>
      new Promise<boolean>((done) => {
        // (Node's own WebSocket, which takes headers.)
        const ws = new WebSocket(`ws://127.0.0.1:${(murmur.address() as net.AddressInfo).port}/hermes/api/plugins/${path}`, { headers } as never)
        ws.onopen = () => (ws.close(), done(true))
        ws.onerror = () => done(false)
      })
    try {
      expect(await opens({})).toBe(true)
      expect(await opens({ 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'websocket', 'sec-fetch-dest': 'websocket' })).toBe(true)
    } finally {
      murmur.close()
    }
  })
})

describe('through Murmur', () => {
  it('reports the Hermes as connected, by password', async () => {
    const res = await fetch(`${MURMUR}/murmur/connection`)
    const info = await res.json()
    expect(info).toMatchObject({ status: 'connected', mode: 'password', hermesVersion: HERMES.version })
    expect(info.outdated).toBeFalsy()
  })

  it('proxies the REST API', async () => {
    const { profiles } = await api.get('/api/profiles')
    expect(profiles).toContainEqual(expect.objectContaining({ name: 'default', is_default: true }))
  })
})
