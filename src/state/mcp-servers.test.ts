import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Hermes's MCP routes (hermes_cli/web_routers/mcp.py, 1.1), as fakes.
class HermesError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
const calls: string[] = []
const sent: unknown[] = []
const routes: Record<string, (body?: unknown) => unknown> = {}
const call = (method: string) => async (path: string, body?: unknown) => {
  const route = `${method} ${path.split('?')[0]}`
  calls.push(route)
  if (body) sent.push(body)
  const handler = routes[route]
  if (!handler) throw new HermesError(404, 'not found')
  return handler(body)
}
vi.mock('@/hermes/gateway', () => ({
  rpc: vi.fn(() => Promise.resolve()),
  wireOf: vi.fn(() => Promise.resolve(undefined)),
  openChats: vi.fn(() => []),
  gateway: { on: () => () => {} },
}))
vi.mock('@/hermes/rest', () => ({
  HermesError,
  api: { get: call('GET'), post: call('POST'), put: call('PUT'), delete: call('DELETE') },
}))
vi.mock('@/lib/desktop', () => ({ isDesktop: false }))

const { addServer, isOwnServer, nameFor, normalizeAddress, placeOf, problemOf, reachOf, rekeyServer, signInToServer, toolLine } =
  await import('./mcp-servers')
const { cancelConnect, useConnections } = await import('./apps')

describe('an address as typed', () => {
  it('is made whole: http for this network, https for the internet', () => {
    expect(normalizeAddress('homeassistant.local:8123/mcp_server/sse')).toBe('http://homeassistant.local:8123/mcp_server/sse')
    expect(normalizeAddress('192.168.1.20:8000/mcp')).toBe('http://192.168.1.20:8000/mcp')
    expect(normalizeAddress('localhost:3000/mcp')).toBe('http://localhost:3000/mcp')
    expect(normalizeAddress('n8n:5678/mcp')).toBe('http://n8n:5678/mcp')
    expect(normalizeAddress('mcp.example.com/mcp')).toBe('https://mcp.example.com/mcp')
    expect(normalizeAddress('  https://mcp.example.com/mcp \n')).toBe('https://mcp.example.com/mcp')
    expect(normalizeAddress('HTTP://Example.com')).toBe('http://example.com/')
  })

  it('isn’t one when it isn’t a web address', () => {
    expect(normalizeAddress('')).toBeNull()
    expect(normalizeAddress('ftp://example.com')).toBeNull()
    expect(normalizeAddress('https://me:secret@example.com/mcp')).toBeNull()
    expect(normalizeAddress('http://')).toBeNull()
    expect(normalizeAddress('not an address')).toBeNull()
  })

  it('says where a server is in a word', () => {
    expect(placeOf('http://homeassistant.local:8123/mcp_server/sse')).toBe('homeassistant.local')
    expect(placeOf(null)).toBe('')
  })
})

describe('a new server’s name', () => {
  const none = new Set<string>()
  it('comes from whose it is, not that it’s a server', () => {
    expect(nameFor('https://mcp.notion.com/mcp', none)).toBe('notion')
    expect(nameFor('https://api.example.org/v1/mcp', none)).toBe('example')
    expect(nameFor('http://recipes.local/mcp', none)).toBe('recipes')
    expect(nameFor('http://my-box:8000/mcp', none)).toBe('my-box')
  })

  it('knows the servers people run at home', () => {
    expect(nameFor('http://homeassistant.local:8123/mcp_server/sse', none)).toBe('home-assistant')
    expect(nameFor('http://192.168.1.5:8123/api/mcp', none)).toBe('home-assistant')
    expect(nameFor('https://n8n.example.com/mcp-server/http', none)).toBe('n8n')
  })

  it('reads an address that’s only numbers by its path, or calls it a server', () => {
    expect(nameFor('http://192.168.1.20:8000/recipes/mcp', none)).toBe('recipes')
    expect(nameFor('http://192.168.1.20:8000/mcp', none)).toBe('server')
  })

  it('leaves Umbrel’s own name to Umbrel', () => {
    expect(nameFor('http://umbrel.local/mcp', none)).toBe('my-umbrel')
    expect(nameFor('http://127.0.0.1:8080/mcp/umbrel', none)).toBe('my-umbrel')
  })

  it('never takes one the agent or the catalog already uses', () => {
    expect(nameFor('https://mcp.notion.com/mcp', new Set(['notion']))).toBe('notion-2')
    expect(nameFor('https://mcp.notion.com/mcp', new Set(['notion', 'notion-2']))).toBe('notion-3')
  })
})

describe('what Hermes’s attempt to connect means', () => {
  // As Hermes 0.23 words them.
  const UNAUTHORIZED =
    "MCP server 'x': both Streamable HTTP and SSE transports failed (Streamable HTTP: Server returned an error response (HTTP 401 from POST http://h/mcp: unauthorized); SSE: Client error '401 Unauthorized' for url 'http://h/mcp'"
  const WEBSITE =
    "MCP server 'x' at http://ocado.com/page returned Content-Type 'text/html', not an MCP response (expected one of: application/json, text/event-stream)."

  it('tells a server that wants a key from one that turned the key down', () => {
    expect(problemOf(UNAUTHORIZED, false)).toBe('key')
    expect(problemOf(UNAUTHORIZED, true)).toBe('wrong-key')
    expect(problemOf('403 Forbidden', false)).toBe('key')
  })

  it('knows a website, a wrong path and nothing there', () => {
    expect(problemOf(WEBSITE, false)).toBe('website')
    expect(problemOf('Not Found', false)).toBe('not-there')
    expect(problemOf('All connection attempts failed', false)).toBe('unreachable')
    expect(problemOf('[Errno -2] Name or service not known', false)).toBe('unreachable')
    expect(problemOf('timed out', true)).toBe('unreachable')
    expect(problemOf('Something else entirely', false)).toBe('other')
  })
})

// As Hermes 1.1 words them: a server that asks who this is, and a sign-in that has ended.
const ASKS =
  "MCP server 'bookings': authentication required (HTTP 401 from POST https://mcp.bookings.example/mcp); configure OAuth (auth: oauth) or an Authorization header for this server, then run /reload mcp"
const ENDED = 'MCP OAuth requires browser authorization but no interactive session is available (non-interactive/background context).'

describe('how one’s doing', () => {

  it('says what it offers when it answers', () => {
    const tools = [{ name: 'list_bookings' }]
    expect(reachOf({ auth: null }, { ok: true, tools })).toEqual({ state: 'ok', tools })
  })

  it('wants a sign-in again when that’s how it was connected, and else a key', () => {
    expect(reachOf({ auth: 'oauth' }, { ok: false, error: ENDED })).toEqual({ state: 'signin' })
    expect(reachOf({ auth: 'oauth' }, { ok: false, error: ASKS })).toEqual({ state: 'signin' })
    expect(reachOf({ auth: 'header' }, { ok: false, error: ASKS })).toEqual({ state: 'key' })
    expect(reachOf({ auth: null }, { ok: false, error: ASKS })).toEqual({ state: 'key' })
  })

  it('isn’t there when nothing answers, however it was connected', () => {
    for (const auth of ['oauth', 'header', null])
      expect(reachOf({ auth }, { ok: false, error: 'All connection attempts failed' })).toEqual({ state: 'down' })
  })
})

describe('adding a server that asks who this is', () => {
  const ADD = 'POST /api/mcp/servers'
  const AUTH = 'POST /api/mcp/servers/bookings/auth'
  const TEST = 'POST /api/mcp/servers/bookings/test'
  const REMOVE = 'DELETE /api/mcp/servers/bookings'
  const qc = {
    invalidateQueries: vi.fn(({ queryKey }) => (calls.push(`read again ${queryKey[0]}`), Promise.resolve())),
    refetchQueries: vi.fn(({ queryKey }) => (calls.push(`check ${queryKey[2]} again`), Promise.resolve())),
  } as never
  const add = (more?: { key?: string; taken?: Set<string> }) =>
    addServer(qc, 'atlas', { address: 'mcp.bookings.example/mcp', taken: new Set(), ...more })
  const connection = (name = 'bookings') => useConnections.getState()[`atlas\n${name}`]
  const at = (origin: string) => {
    const { protocol, hostname } = new URL(origin)
    vi.stubGlobal('location', { origin, protocol, hostname })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    calls.length = sent.length = 0
    for (const route of Object.keys(routes)) delete routes[route]
    useConnections.setState({}, true)
    at('https://murmur.example')
    vi.stubGlobal('window', { open: vi.fn(() => ({ closed: false, location: { replace: vi.fn() } })) })
    for (const route of [ADD, REMOVE, 'PUT /api/config', 'DELETE /api/mcp/oauth/flows/f1']) routes[route] = () => ({ ok: true })
    routes[TEST] = () => ({ ok: false, error: ASKS })
    routes[AUTH] = () => ({ flow_id: 'f1', status: 'authorization_required', authorization_url: 'https://bookings.example/authorize' })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('offers its sign-in, to be opened with a tap, and keeps it for that', async () => {
    expect(await add()).toEqual({ ok: false, problem: 'sign-in', name: 'bookings' })
    expect(window.open).not.toHaveBeenCalled()
    expect(connection()).toMatchObject({ phase: 'blocked', url: 'https://bookings.example/authorize', added: true })
    expect(calls).not.toContain(REMOVE)
    expect(sent).toEqual([
      // Never said to be signed in to before it is: what an older Hermes kept for that name would come back with it.
      { name: 'bookings', url: 'https://mcp.bookings.example/mcp', profile: 'atlas' },
      {
        config: { mcp_servers: { bookings: { oauth: { redirect_uri: 'https://murmur.example/hermes/api/mcp/oauth/callback/bookings' } } } },
        profile: 'atlas',
      },
    ])
    await cancelConnect(qc, 'atlas', 'bookings')
    expect(calls).toContain(REMOVE)
    expect(connection()).toBeUndefined()
  })

  it('asks for a key when it has no sign-in, and leaves nothing behind', async () => {
    routes[AUTH] = () => ({ flow_id: 'f1', status: 'error', error: 'returned HTTP 401 but does not support automatic client registration.' })
    expect(await add()).toEqual({ ok: false, problem: 'key' })
    expect(calls).toContain(REMOVE)
    expect(connection()).toBeUndefined()
  })

  it('says so when it only lets people sign in on a secure address, and this isn’t one', async () => {
    routes[AUTH] = () => ({ flow_id: 'f1', status: 'error', error: 'Redirect URI must use HTTPS unless it is a loopback HTTP URI' })
    at('http://umbrel.local')
    expect(await add()).toEqual({ ok: false, problem: 'insecure' })
    // On a secure one that isn't what's wrong.
    at('https://murmur.example')
    expect(await add()).toEqual({ ok: false, problem: 'key' })
    expect(calls.filter((c) => c === REMOVE)).toHaveLength(2)
  })

  it('looks for no sign-in where it’s a plain no, or a key went with it', async () => {
    expect(await add({ key: 'nope' })).toEqual({ ok: false, problem: 'wrong-key' })
    routes[TEST] = () => ({ ok: false, error: ASKS.replace('401', '403') })
    expect(await add()).toEqual({ ok: false, problem: 'key' })
    expect(calls).not.toContain(AUTH)
  })

  // When Hermes hangs up without an answer, nobody can say whether what was asked was done.
  const hangsUpOnce = (route: string) => {
    const was = routes[route]
    routes[route] = () => {
      routes[route] = was
      throw new HermesError(502, 'Hermes is not responding.')
    }
  }

  it.each([
    ['done all the same', 1],
    ['not done', 2],
  ])('is added once when Hermes hangs up on that: %s', async (done, times) => {
    routes[TEST] = () => ({ ok: true, tools: [] })
    routes['GET /api/mcp/servers'] = () => ({
      servers: [{ name: 'recipes', url: 'https://x.io' }, ...(done === 'not done' ? [] : [{ name: 'bookings', url: 'https://mcp.bookings.example/mcp' }])],
    })
    hangsUpOnce(ADD)
    const added = add()
    await vi.advanceTimersByTimeAsync(1000)
    expect(await added).toEqual({ ok: true, name: 'bookings', tools: [] })
    expect(calls.filter((c) => c === ADD)).toHaveLength(times)
  })

  it('leaves nothing behind when Hermes hangs up on taking it away', async () => {
    routes[TEST] = () => ({ ok: false, error: 'Not Found' })
    hangsUpOnce(REMOVE)
    const added = add()
    await vi.advanceTimersByTimeAsync(1000)
    expect(await added).toEqual({ ok: false, problem: 'not-there' })
    expect(calls.filter((c) => c === REMOVE)).toHaveLength(2)
  })

  it('signs in under the name it got when its own was taken', async () => {
    routes[ADD] = (body) => {
      if ((body as { name: string }).name === 'bookings') throw new HermesError(409, "Server 'bookings' already exists")
      return { ok: true }
    }
    routes['POST /api/mcp/servers/bookings-2/test'] = routes[TEST]
    routes['POST /api/mcp/servers/bookings-2/auth'] = routes[AUTH]
    routes['DELETE /api/mcp/servers/bookings-2'] = routes[REMOVE]
    expect(await add()).toEqual({ ok: false, problem: 'sign-in', name: 'bookings-2' })
    expect(connection('bookings-2').phase).toBe('blocked')
    // The one that was there already is left alone.
    expect(calls).not.toContain(REMOVE)
    await cancelConnect(qc, 'atlas', 'bookings-2')
  })

  it('lets go of its sign-in from before Murmur was reloaded, when it’s taken away and added again', async () => {
    const kept = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) })
    await add()
    expect(calls).not.toContain('DELETE /api/mcp/oauth/flows/f1')
    useConnections.setState({}, true)
    calls.length = 0
    expect(await add()).toEqual({ ok: false, problem: 'sign-in', name: 'bookings' })
    expect(calls.filter((c) => /flows|auth/.test(c))).toEqual(['DELETE /api/mcp/oauth/flows/f1', AUTH])
    await cancelConnect(qc, 'atlas', 'bookings')
  })

  it('can be signed in to later from its own page, and stays when that doesn’t work out', async () => {
    const server = { name: 'bookings', url: 'https://mcp.bookings.example/mcp', auth: null, enabled: true } as never
    await signInToServer(qc, 'atlas', server)
    expect(window.open).toHaveBeenCalled()
    expect(connection()).toMatchObject({ phase: 'signing-in', added: false })
    routes['GET /api/mcp/oauth/flows/f1'] = () => ({ flow_id: 'f1', status: 'error', error: 'access_denied' })
    await vi.advanceTimersByTimeAsync(1600)
    expect(connection().phase).toBe('failed')
    expect(calls).not.toContain(ADD)
    expect(calls).not.toContain(REMOVE)
  })

  it('takes a new key by being added again, without its page finding it gone', async () => {
    const server = { name: 'bookings', url: 'https://mcp.bookings.example/mcp', auth: 'header', enabled: true } as never
    routes[TEST] = () => ({ ok: true, tools: [] })
    expect(await rekeyServer(qc, 'atlas', server, 'Bearer new-key')).toEqual({ ok: true, name: 'bookings', tools: [] })
    expect(sent).toEqual([
      { name: 'bookings', url: 'https://mcp.bookings.example/mcp', profile: 'atlas', auth: 'header', bearer_token: 'new-key' },
    ])
    expect(calls.slice(0, 3)).toEqual([REMOVE, ADD, TEST])
    expect(calls.at(-1)).toBe('check bookings again')

    // One it turned down leaves the server there, wanting one, before the list is read.
    calls.length = 0
    routes[TEST] = () => ({ ok: false, error: ASKS })
    expect(await rekeyServer(qc, 'atlas', server, 'wrong')).toEqual({ ok: false, problem: 'wrong-key' })
    expect(calls.slice(0, 5)).toEqual([REMOVE, ADD, TEST, REMOVE, ADD])
    expect(calls.findIndex((c) => c.startsWith('read again'))).toBe(5)
  })
})

it('says what a tool does in a line', () => {
  expect(toolLine({ name: 'HassTurnOn', description: 'Turns on/opens a device or entity' })).toBe('Turns on/opens a device or entity')
  expect(toolLine({ name: 'x', description: 'Find a recipe. Searches titles and ingredients.' })).toBe('Find a recipe')
  expect(toolLine({ name: 'HassTurnOn' })).toBe('Hass turn on')
  expect(toolLine({ name: 'get_live_context', description: '  ' })).toBe('Get live context')
})

it('tells servers added by address from catalog apps and Umbrel’s', () => {
  const catalog = new Set(['notion', 'n8n-official'])
  expect(isOwnServer({ name: 'home-assistant' }, catalog)).toBe(true)
  expect(isOwnServer({ name: 'notion' }, catalog)).toBe(false)
  expect(isOwnServer({ name: 'umbrel' }, catalog)).toBe(false)
  expect(isOwnServer({ name: 'umbrel-files' }, catalog)).toBe(false)
  // Murmur's own catalog, unless another is named.
  expect(isOwnServer({ name: 'notion' })).toBe(false)
  expect(isOwnServer({ name: 'home-assistant' })).toBe(true)
})
