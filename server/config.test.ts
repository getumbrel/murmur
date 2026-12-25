import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addBuiltin,
  addTarget,
  decided,
  listTargets,
  nameFor,
  normalizeUrl,
  noteSetupSeen,
  removeTarget,
  sessionSecret,
  updateTarget,
  useEnv,
  type Env,
} from './config.ts'
import { knownTargets } from './connection.ts'

let dir: string
const BUILTIN = { MURMUR_BUILTIN_HERMES_URL: 'http://murmur_hermes_1:9119', MURMUR_BUILTIN_HERMES_PASSWORD: 'secret' }
const use = (env: Env = {}) => useEnv({ DATA_DIR: dir, ...env })
const stored = () => JSON.parse(readFileSync(join(dir, 'murmur.json'), 'utf8'))

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'murmur-config-'))
  use()
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  useEnv(process.env)
})

it('keeps just the address from a local dashboard launch link and preserves other paths', () => {
  expect(normalizeUrl('http://127.0.0.1:9119/webapp/launch#ticket=one-use&query=profile')).toBe('http://127.0.0.1:9119')
  expect(normalizeUrl('https://example.com/webapp/launch#ticket=one-use')).toBe('https://example.com/webapp/launch')
  expect(normalizeUrl('http://localhost:9119/other#ticket=one-use')).toBe('http://localhost:9119/other')
})

describe('names', () => {
  it('call the umbrelOS app Hermes Agent', () => {
    expect(nameFor('http://hermes-agent_web_1:18789')).toBe('Hermes Agent')
    expect(nameFor('http://127.0.0.1:9119')).toBe('This computer')
    expect(nameFor('http://studio.local:9119')).toBe('studio.local')
  })

  it('rename a saved “This Umbrel” that nobody typed', () => {
    writeFileSync(
      join(dir, 'murmur.json'),
      JSON.stringify({
        connections: [
          { id: 'main', name: 'This Umbrel', url: 'http://hermes-agent_web_1:18789' },
          { id: 'abc', name: 'This Umbrel', url: 'http://studio.local:9119' },
        ],
      }),
    )
    expect(listTargets().map((t) => t.name)).toEqual(['Hermes Agent', 'This Umbrel'])
  })
})

describe('decided', () => {
  it('not on a first run, with or without a built-in', () => {
    expect(decided()).toBe(false)
    use(BUILTIN)
    expect(decided()).toBe(false)
    expect(listTargets()[0].source).toBe('default')
  })

  it('when pinned by HERMES_URL', () => {
    use({ HERMES_URL: 'http://hermes-agent_web_1:18789', ...BUILTIN })
    expect(decided()).toBe(true)
    expect(listTargets()[0]).toMatchObject({ id: 'env', name: 'Hermes Agent', source: 'env' })
  })

  it('once a Hermes is saved', () => {
    addTarget({ url: 'http://studio.local:9119' })
    expect(decided()).toBe(true)
    expect(listTargets()[0].id).toBe('main')
  })
})

describe('the built-in', () => {
  it('joins the list once, with its sign-in from the environment', () => {
    use(BUILTIN)
    addBuiltin()
    addBuiltin()
    expect(decided()).toBe(true)
    expect(listTargets()).toEqual([
      {
        id: 'builtin',
        name: 'Built-in',
        url: 'http://murmur_hermes_1:9119',
        source: 'builtin',
        credentials: { username: 'murmur', password: 'secret' },
      },
    ])
    // Nothing secret is written down for it.
    expect(stored().connections).toEqual([{ id: 'builtin', name: 'Built-in', url: '', builtin: true }])
  })

  it('keeps its place: one added after it gets an id of its own', () => {
    use(BUILTIN)
    addBuiltin()
    const other = addTarget({ url: 'http://hermes-agent_web_1:18789' })
    expect(other.id).not.toBe('main')
    expect(listTargets().map((t) => t.id)).toEqual(['builtin', other.id])
  })

  it('can be renamed, never removed', () => {
    use(BUILTIN)
    addBuiltin()
    updateTarget('builtin', { name: 'Home', url: 'http://elsewhere:1' })
    removeTarget('builtin')
    expect(listTargets()).toMatchObject([{ id: 'builtin', name: 'Home', url: 'http://murmur_hermes_1:9119' }])
    expect(stored().connections[0].builtin).toBe(true)
  })

  it('drops out when Murmur runs without one, and the choice is open again', () => {
    use(BUILTIN)
    addBuiltin()
    use()
    expect(decided()).toBe(false)
  })
})

describe('an update from before the choice', () => {
  it('is told apart from a new install, once', () => {
    expect(noteSetupSeen()).toBe(false)
    expect(noteSetupSeen()).toBe(false)
    expect(stored()).toEqual({ setupSeen: true })
  })

  it('is recognised by data written before', () => {
    writeFileSync(join(dir, 'murmur.json'), JSON.stringify({ managedName: 'Home' }))
    expect(noteSetupSeen()).toBe(true)
    expect(noteSetupSeen()).toBe(false)
    expect(stored()).toEqual({ managedName: 'Home', setupSeen: true })
  })
})

describe('data that’s there and can’t be read', () => {
  const file = () => join(dir, 'murmur.json')
  const studio = { id: 'main', name: 'Studio', url: 'http://studio.local:9119', username: 'me', password: 'secret' }
  const kept = { secret: 'signs', connections: [studio] }
  const damaged = JSON.stringify(kept).slice(0, -9)
  beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => {}))
  afterEach(() => void vi.restoreAllMocks())

  it('is left as it is when Murmur starts, and is there again once it can be read', () => {
    writeFileSync(file(), damaged)
    expect(noteSetupSeen()).toBe(false)
    expect(sessionSecret()).not.toBe('signs')
    expect(knownTargets()).toEqual([])
    expect(readFileSync(file(), 'utf8')).toBe(damaged)
    writeFileSync(file(), JSON.stringify(kept))
    expect(sessionSecret()).toBe('signs')
    expect(knownTargets()).toMatchObject([{ name: 'Studio', credentials: { password: 'secret' } }])
  })

  it('is moved aside, whole, when someone chooses a Hermes meanwhile', () => {
    writeFileSync(file(), damaged)
    addTarget({ url: 'http://hermes.local:9119' })
    expect(stored().connections).toMatchObject([{ url: 'http://hermes.local:9119' }])
    const aside = readdirSync(dir).filter((name) => name !== 'murmur.json')
    expect(aside).toEqual([expect.stringMatching(/^murmur\.json\.unreadable-\d+$/)])
    expect(readFileSync(join(dir, aside[0]), 'utf8')).toBe(damaged)
  })

  it('costs nothing while Murmur runs, which goes by what it last knew', () => {
    addTarget({ url: studio.url, credentials: { username: 'me', password: 'secret' } })
    rmSync(file())
    mkdirSync(file()) // a folder there, which can't be read as a file by anyone
    updateTarget('main', { name: 'Home' })
    expect(stored().connections).toEqual([{ ...studio, name: 'Home' }])
  })
})

describe('a single sign-on', () => {
  it('is saved as what renews it, never its access token', () => {
    const sso = { provider: 'self-hosted', refresh: 'rt-1', access: 'at-1', expiresAt: 1 }
    const t = addTarget({ url: 'https://hermes.example.com', sso })
    expect(stored().connections[0]).toEqual({ id: t.id, name: 'hermes.example.com', url: 'https://hermes.example.com', sso: { provider: 'self-hosted', refresh: 'rt-1' } })
    expect(listTargets().find((x) => x.id === t.id)?.sso).toEqual({ provider: 'self-hosted', refresh: 'rt-1' })
  })

  it('and a password replace each other', () => {
    const t = addTarget({ url: 'https://hermes.example.com', credentials: { username: 'dasun', password: 'pw' } })
    updateTarget(t.id, { credentials: null, sso: { provider: 'self-hosted', refresh: 'rt-1' } })
    expect(stored().connections[0]).not.toHaveProperty('password')
    expect(stored().connections[0].sso).toEqual({ provider: 'self-hosted', refresh: 'rt-1' })

    // A new refresh token alone keeps everything else.
    updateTarget(t.id, { sso: { provider: 'self-hosted', refresh: 'rt-2' } })
    expect(stored().connections[0]).toMatchObject({ name: 'hermes.example.com', sso: { refresh: 'rt-2' } })

    updateTarget(t.id, { credentials: { username: 'dasun', password: 'pw' }, sso: null })
    expect(stored().connections[0]).toMatchObject({ username: 'dasun', password: 'pw' })
    expect(stored().connections[0]).not.toHaveProperty('sso')
  })
})
