import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Hermes's MCP routes (hermes_cli/web_routers/mcp.py, 0.22), as fakes.
class HermesError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
const calls: string[] = []
/** The same, with whose they were (`?profile=`). */
const whose: string[] = []
const routes: Record<string, (body?: unknown) => unknown> = {}
const call = (method: string) => async (path: string, body?: unknown) => {
  const route = `${method} ${path.split('?')[0]}`
  calls.push(route)
  whose.push(`${method} ${path}`)
  const handler = routes[route]
  if (!handler) throw new HermesError(404, 'not found')
  return handler(body)
}
vi.mock('@/hermes/rest', () => ({
  HermesError,
  api: { get: call('GET'), post: call('POST'), put: call('PUT'), delete: call('DELETE') },
}))
vi.mock('@/hermes/gateway', () => ({
  rpc: vi.fn(() => Promise.resolve()),
  wireOf: vi.fn(() => Promise.resolve(undefined)),
  openChats: vi.fn(() => []),
}))
vi.mock('@/lib/desktop', () => ({ isDesktop: false }))

const apps = await import('./apps')
const { setHermesIds } = await import('@/hermes/instance')
const { openChats, rpc, wireOf } = await import('@/hermes/gateway')
const {
  addApp,
  addressOf,
  arrange,
  cancelConnect,
  cleanToken,
  connectApp,
  connectOnUmbrel,
  forgetFinished,
  friendlyError,
  healthOf,
  leaveSignIn,
  openSignIn,
  probeServer,
  removeApp,
  returnUrl,
  reloadAgents,
  setAppEnabled,
  tokenError,
  useConnections,
  wantsHttps,
} = apps

const qc = { invalidateQueries: vi.fn(() => Promise.resolve()) } as never
const notion = {
  name: 'notion',
  description: 'Pages',
  auth_type: 'oauth',
  required_env: [],
  url: 'https://mcp.notion.com/mcp',
}
const deepwiki = { ...notion, name: 'deepwiki', auth_type: 'none', url: 'https://mcp.deepwiki.com/mcp' }
const n8n = {
  name: 'n8n-official',
  description: 'Workflows',
  auth_type: 'oauth',
  required_env: [{ name: 'N8N_MCP_SERVER_URL', prompt: 'MCP Server URL', required: true }],
  url: '${N8N_MCP_SERVER_URL}',
}
const connection = (app: string) => useConnections.getState()[`atlas\n${app}`]

beforeEach(() => {
  calls.length = 0
  whose.length = 0
  for (const key of Object.keys(routes)) delete routes[key]
  useConnections.setState({}, true)
  vi.stubGlobal('location', { origin: 'https://murmur.example', protocol: 'https:', hostname: 'murmur.example' })
  vi.stubGlobal('window', { open: vi.fn(() => ({ opener: {}, closed: false, location: { replace: vi.fn() } })) })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the catalog', () => {
  it('leads with everyday apps in order, then developer tools by name', () => {
    const entries = ['sentry', 'linear', 'notion', 'airtable', 'context7'].map((name) => ({ ...notion, name }))
    const { everyday, developer } = arrange(entries)
    expect(everyday.map((a) => a.name)).toEqual(['notion', 'linear', 'airtable'])
    expect(developer.map((a) => a.name)).toEqual(['context7', 'sentry'])
  })
})

describe('an app’s health', () => {
  it('is fine when Hermes reached it', () => expect(healthOf({ auth: 'oauth' }, { ok: true })).toBe('ok'))
  it('needs a sign-in when its keys are missing or turned down', () => {
    expect(healthOf({ auth: 'oauth' }, { ok: false, error: 'OAuth authentication required — no token found.' })).toBe(
      'signin',
    )
    expect(healthOf({ auth: 'oauth' }, { ok: false, error: 'Registration failed: 400 invalid_redirect_uri' })).toBe(
      'signin',
    )
  })
  it('is down otherwise', () =>
    expect(healthOf({ auth: null }, { ok: false, error: 'Connection refused' })).toBe('down'))
})

describe('what went wrong', () => {
  it('says so plainly', () => {
    expect(friendlyError('Strava', "'strava' only allows pre-approved OAuth clients", true)).toMatch(
      /doesn’t let Hermes/,
    )
    expect(friendlyError('Notion', 'Redirect URI must use HTTPS unless it is a loopback HTTP URI', false)).toMatch(
      /over https/,
    )
    expect(friendlyError('Notion', 'invalid_redirect_uri', true)).toMatch(/Murmur’s address/)
    expect(friendlyError('Notion', 'expired', true)).toMatch(/too long/)
    expect(friendlyError('Notion', 'boom', true)).toBe('Couldn’t connect Notion. Try again in a moment.')
  })

  // As Hermes words them, from a server with no sign-in, one that lets no new app in, and one that wants https.
  const NO_SIGN_IN = "MCP server 'x' at https://mcp.example/mcp returned HTTP 401 but does not support automatic client registration."
  const NOT_LET_IN = 'Registration failed: 403 {"error":"access_denied"} (https://mcp.example/register)'
  const NOT_SECURE = 'Registration failed: 400 {"error":"invalid_redirect_uri","error_description":"Redirect URIs must use HTTPS"}'
  it('tells an address the app won’t return to from one it only mentions', () => {
    expect([NO_SIGN_IN, NOT_LET_IN, NOT_SECURE].map(wantsHttps)).toEqual([false, false, true])
    expect(friendlyError('Example', NO_SIGN_IN, false)).toBe('Example doesn’t let Hermes sign in to it yet.')
    expect(friendlyError('Example', NOT_LET_IN, false)).toBe('Example doesn’t let Hermes sign in to it yet.')
    expect(friendlyError('Example', NOT_SECURE, false)).toMatch(/over https/)
  })
})

describe('connecting an app', () => {
  it('sends the sign-in back through Murmur', () => {
    expect(returnUrl('http://umbrel.local:3200', 'wordpress-com')).toBe(
      'http://umbrel.local:3200/hermes/api/mcp/oauth/callback/wordpress-com',
    )
  })

  it('adds one that needs no sign-in at its address and is done', async () => {
    const sent: unknown[] = []
    routes['POST /api/mcp/servers'] = (body) => (sent.push(body), { ok: true })
    routes['PUT /api/config'] = (body) => (sent.push(body), { ok: true })
    await connectApp(qc, 'atlas', deepwiki, { name: 'DeepWiki', added: false })
    expect(calls).toEqual(['POST /api/mcp/servers', 'PUT /api/config'])
    expect(sent).toEqual([
      { name: 'deepwiki', url: 'https://mcp.deepwiki.com/mcp', auth: 'none', profile: 'atlas' },
      { config: { mcp_servers: { deepwiki: { enabled: true } } }, profile: 'atlas' },
    ])
    expect(connection('deepwiki')).toMatchObject({ phase: 'done', added: true })
  })

  it('fills in the details it asked for, and sets the tools its catalog entry leaves out or keeps', async () => {
    const sent: unknown[] = []
    routes['POST /api/mcp/servers'] = (body) => (sent.push(body), { ok: true })
    routes['PUT /api/config'] = (body) => (sent.push(body), { ok: true })
    const url = ' https://n8n.example/mcp-server/http '
    expect(await addApp('atlas', n8n, { N8N_MCP_SERVER_URL: url })).toBe(true)
    const kiwi = { ...deepwiki, name: 'kiwi', url: 'https://mcp.kiwi.com', tools: { include: ['search-flight'] } }
    expect(await addApp('atlas', kiwi)).toBe(true)
    expect(sent).toEqual([
      { name: 'n8n-official', url: 'https://n8n.example/mcp-server/http', auth: 'oauth', profile: 'atlas' },
      { config: { mcp_servers: { 'n8n-official': { enabled: true } } }, profile: 'atlas' },
      { name: 'kiwi', url: 'https://mcp.kiwi.com', auth: 'none', profile: 'atlas' },
      { config: { mcp_servers: { kiwi: { enabled: true, tools: { include: ['search-flight'] } } } }, profile: 'atlas' },
    ])
  })

  it('fills each detail wherever the address names it', () => {
    expect(
      addressOf(
        { url: 'https://${HOST}/a/${HOST}', required_env: [{ name: 'HOST', prompt: '', required: true }] },
        { HOST: 'x.io' },
      ),
    ).toBe('https://x.io/a/x.io')
    expect(addressOf(notion)).toBe('https://mcp.notion.com/mcp')
  })

  it('leaves an app the agent has already as it was', async () => {
    routes['POST /api/mcp/servers'] = () => {
      throw new HermesError(409, "Server 'deepwiki' already exists")
    }
    await connectApp(qc, 'atlas', deepwiki, { name: 'DeepWiki', added: false })
    expect(calls).not.toContain('PUT /api/config')
    expect(connection('deepwiki')).toMatchObject({ phase: 'done', added: false })
  })

  it('takes it away again when the rest of its setup can’t be saved', async () => {
    vi.useFakeTimers()
    routes['POST /api/mcp/servers'] = () => ({ ok: true })
    routes['PUT /api/config'] = () => {
      throw new HermesError(500, 'Internal server error')
    }
    routes['DELETE /api/mcp/servers/deepwiki'] = () => ({ ok: true })
    const connected = connectApp(qc, 'atlas', deepwiki, { name: 'DeepWiki', added: false })
    await vi.advanceTimersByTimeAsync(1000)
    await connected
    expect(calls).toEqual(['POST /api/mcp/servers', 'PUT /api/config', 'PUT /api/config', 'DELETE /api/mcp/servers/deepwiki'])
    expect(connection('deepwiki')).toMatchObject({
      phase: 'failed',
      message: 'Couldn’t connect DeepWiki. Try again in a moment.',
    })
  })

  it('points the sign-in at Murmur, opens it, and waits for Hermes to save the keys', async () => {
    vi.useFakeTimers()
    let config: unknown
    let status = 'authorization_required'
    routes['POST /api/mcp/servers'] = () => ({ ok: true })
    routes['PUT /api/config'] = (body) => ((config = body), { ok: true })
    routes['POST /api/mcp/servers/notion/auth'] = () => ({
      flow_id: 'f1',
      status,
      authorization_url: 'https://notion/authorize',
    })
    routes['GET /api/mcp/oauth/flows/f1'] = () => ({ flow_id: 'f1', status })
    const tab = { opener: null, closed: false, location: { replace: vi.fn() }, close: vi.fn() }

    await connectApp(qc, 'atlas', notion, { name: 'Notion', tab: tab as never, added: false })
    expect(config).toEqual({
      config: {
        mcp_servers: {
          notion: { oauth: { redirect_uri: 'https://murmur.example/hermes/api/mcp/oauth/callback/notion' } },
        },
      },
      profile: 'atlas',
    })
    expect(tab.location.replace).toHaveBeenCalledWith('https://notion/authorize')
    expect(connection('notion')).toMatchObject({ phase: 'signing-in', flowId: 'f1' })

    await vi.advanceTimersByTimeAsync(1600)
    expect(connection('notion').phase).toBe('signing-in')
    status = 'approved'
    await vi.advanceTimersByTimeAsync(1600)
    expect(connection('notion').phase).toBe('done')
  })

  it('asks for a tap when the browser blocks the tab', async () => {
    routes['POST /api/mcp/servers'] = () => ({ ok: true })
    routes['PUT /api/config'] = () => ({ ok: true })
    routes['POST /api/mcp/servers/notion/auth'] = () => ({
      flow_id: 'f2',
      status: 'authorization_required',
      authorization_url: 'https://notion/authorize',
    })
    vi.stubGlobal('window', { open: vi.fn(() => null) })
    await connectApp(qc, 'atlas', notion, { name: 'Notion', added: false })
    expect(connection('notion')).toMatchObject({ phase: 'blocked', url: 'https://notion/authorize' })
    await cancelConnect(qc, 'atlas', 'notion')
  })

  it('takes the app away again when its sign-in can’t start', async () => {
    routes['POST /api/mcp/servers'] = () => ({ ok: true })
    routes['PUT /api/config'] = () => ({ ok: true })
    routes['POST /api/mcp/servers/notion/auth'] = () => ({
      flow_id: 'f3',
      status: 'error',
      error: "'notion' only allows pre-approved OAuth clients",
    })
    routes['DELETE /api/mcp/servers/notion'] = () => ({ ok: true })
    await connectApp(qc, 'atlas', notion, { name: 'Notion', added: false })
    expect(calls).toContain('DELETE /api/mcp/servers/notion')
    expect(connection('notion')).toMatchObject({
      phase: 'failed',
      message: 'Notion doesn’t let Hermes sign in to it yet.',
    })
  })

  it('keeps an app it already had when signing in again fails', async () => {
    routes['PUT /api/config'] = () => ({ ok: true })
    routes['POST /api/mcp/servers/notion/auth'] = () => ({ flow_id: 'f4', status: 'error', error: 'boom' })
    await connectApp(qc, 'atlas', notion, { name: 'Notion', added: true })
    expect(calls).not.toContain('POST /api/mcp/servers')
    expect(calls).not.toContain('DELETE /api/mcp/servers/notion')
    expect(connection('notion').phase).toBe('failed')
  })

  it('waits out a sign-in that was just cancelled', async () => {
    vi.useFakeTimers()
    let tries = 0
    routes['PUT /api/config'] = () => ({ ok: true })
    routes['POST /api/mcp/servers/notion/auth'] = () => {
      // (Hermes takes about eight seconds, and longer with a slow server.)
      if (++tries < 12) throw new HermesError(409, "MCP OAuth for 'notion' is already in progress")
      return { flow_id: 'f5', status: 'authorization_required', authorization_url: 'https://notion/authorize' }
    }
    const done = connectApp(qc, 'atlas', notion, { name: 'Notion', added: true })
    await vi.advanceTimersByTimeAsync(13_500)
    await done
    expect(tries).toBe(12)
    expect(connection('notion').phase).toBe('signing-in')
    await cancelConnect(qc, 'atlas', 'notion')
  })

  it('lets go of a sign-in left open before starting another', async () => {
    useConnections.setState({ 'atlas\nnotion': { phase: 'signing-in', flowId: 'old' } })
    routes['DELETE /api/mcp/oauth/flows/old'] = () => ({ ok: true })
    routes['PUT /api/config'] = () => ({ ok: true })
    routes['POST /api/mcp/servers/notion/auth'] = () => ({ flow_id: 'f7', status: 'error', error: 'boom' })
    await connectApp(qc, 'atlas', notion, { name: 'Notion', added: true })
    expect(calls[0]).toBe('DELETE /api/mcp/oauth/flows/old')
  })

  it('lets go of one left open when Murmur was reloaded', async () => {
    vi.useFakeTimers()
    const kept = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    })
    // Hermes takes one at a time for an app.
    let started = 0
    let open: string | undefined
    routes['PUT /api/config'] = () => ({ ok: true })
    routes['POST /api/mcp/servers/notion/auth'] = () => {
      if (open) throw new HermesError(409, "MCP OAuth for 'notion' is already in progress")
      open = `s${++started}`
      return { flow_id: open, status: 'authorization_required', authorization_url: 'https://notion/authorize' }
    }
    routes['DELETE /api/mcp/oauth/flows/s1'] = () => ((open = undefined), { ok: true })
    await connectApp(qc, 'atlas', notion, { name: 'Notion', added: true })
    expect(connection('notion')).toMatchObject({ phase: 'signing-in', flowId: 's1' })

    useConnections.setState({}, true)
    const again = connectApp(qc, 'atlas', notion, { name: 'Notion', added: true })
    await vi.advanceTimersByTimeAsync(1200)
    await again
    expect(connection('notion')).toMatchObject({ phase: 'signing-in', flowId: 's2' })
    expect(calls.filter((c) => c.startsWith('DELETE'))).toEqual(['DELETE /api/mcp/oauth/flows/s1'])
  })

  it('cancelling stops the sign-in and takes away what it added', async () => {
    routes['POST /api/mcp/servers'] = () => ({ ok: true })
    routes['PUT /api/config'] = () => ({ ok: true })
    routes['POST /api/mcp/servers/notion/auth'] = () => ({
      flow_id: 'f6',
      status: 'authorization_required',
      authorization_url: 'https://notion/authorize',
    })
    routes['DELETE /api/mcp/oauth/flows/f6'] = () => ({ ok: true })
    routes['DELETE /api/mcp/servers/notion'] = () => ({ ok: true })
    await connectApp(qc, 'atlas', notion, { name: 'Notion', added: false })
    await cancelConnect(qc, 'atlas', 'notion')
    expect(calls.slice(-2)).toEqual(['DELETE /api/mcp/oauth/flows/f6', 'DELETE /api/mcp/servers/notion'])
    expect(connection('notion')).toBeUndefined()
  })
})

describe('a sign-in that doesn’t finish', () => {
  const signIn = (flow: () => unknown) => {
    routes['POST /api/mcp/servers'] = () => ({ ok: true })
    routes['PUT /api/config'] = () => ({ ok: true })
    routes['POST /api/mcp/servers/notion/auth'] = () => ({
      flow_id: 'f8',
      status: 'authorization_required',
      authorization_url: 'https://notion/authorize',
    })
    routes['GET /api/mcp/oauth/flows/f8'] = flow
    routes['DELETE /api/mcp/servers/notion'] = () => ({ ok: true })
  }

  it('turned down in the other tab, takes away the app it added', async () => {
    vi.useFakeTimers()
    signIn(() => ({ flow_id: 'f8', status: 'error', error: 'access_denied' }))
    await connectApp(qc, 'atlas', notion, { name: 'Notion', added: false })
    await vi.advanceTimersByTimeAsync(1600)
    expect(calls).toContain('DELETE /api/mcp/servers/notion')
    expect(connection('notion')).toMatchObject({ phase: 'failed', message: expect.stringMatching(/^Couldn’t connect/) })
  })

  it('forgotten by Hermes, says it took too long', async () => {
    vi.useFakeTimers()
    signIn(() => {
      throw new HermesError(404, 'flow not found')
    })
    await connectApp(qc, 'atlas', notion, { name: 'Notion', added: false })
    await vi.advanceTimersByTimeAsync(1600)
    expect(connection('notion')).toMatchObject({ phase: 'failed', message: 'The sign-in took too long. Try again.' })
  })

  it('left open for six minutes, is let go', async () => {
    vi.useFakeTimers()
    signIn(() => ({ flow_id: 'f8', status: 'authorization_required' }))
    routes['DELETE /api/mcp/oauth/flows/f8'] = () => ({ ok: true })
    await connectApp(qc, 'atlas', notion, { name: 'Notion', added: false })
    await vi.advanceTimersByTimeAsync(6 * 60_000 + 2000)
    expect(calls).toContain('DELETE /api/mcp/oauth/flows/f8')
    expect(connection('notion').phase).toBe('failed')
  })
})

describe('managing an app', () => {
  const cached = () => {
    let list: unknown = [
      { name: 'notion', enabled: true },
      { name: 'linear', enabled: true },
    ]
    const client = {
      setQueryData: (_: unknown, fn: (old: unknown) => unknown) => void (list = fn(list)),
      invalidateQueries: vi.fn(() => Promise.resolve()),
    }
    return { list: () => list, qc: client as never }
  }

  it('switches it off at once', async () => {
    routes['PUT /api/mcp/servers/notion/enabled'] = () => ({ ok: true })
    const { list, qc } = cached()
    await setAppEnabled(qc, 'atlas', 'notion', false)
    expect(list()).toEqual([
      { name: 'notion', enabled: false },
      { name: 'linear', enabled: true },
    ])
  })

  it('takes it away at once, also when Hermes had already let it go', async () => {
    const { list, qc } = cached()
    await removeApp(qc, 'atlas', 'notion')
    expect(calls).toEqual(['DELETE /api/mcp/servers/notion'])
    expect(list()).toEqual([{ name: 'linear', enabled: true }])
  })
})

describe('n8n on this Umbrel', () => {
  // Hermes's errors from testing it, as seen against n8n 2.43.7.
  it('takes the token however it was copied', () => {
    expect(cleanToken('  Bearer eyJa.b\n.c ')).toBe('eyJa.b.c')
    expect(cleanToken('eyJa.b.c')).toBe('eyJa.b.c')
  })

  it('says what to do when it doesn’t work', () => {
    expect(tokenError('n8n', 'Streamable HTTP: Server returned an error response (HTTP 401 from POST …)')).toMatch(
      /didn’t accept that token/,
    )
    expect(tokenError('n8n', 'Not Found')).toMatch(/Turn on Instance-level MCP/)
    expect(tokenError('n8n', '[Errno -2] Name or service not known')).toMatch(/installed and running/)
    expect(tokenError('n8n', 'All connection attempts failed')).toMatch(/installed and running/)
    expect(tokenError('n8n', 'boom')).toBe('Couldn’t connect n8n. Try again in a moment.')
  })

  it('reaches n8n’s own container with the token, and checks it answers', async () => {
    let added: unknown
    routes['POST /api/mcp/servers'] = (body) => ((added = body), { ok: true })
    routes['POST /api/mcp/servers/n8n-official/test'] = () => ({ ok: true, tools: [] })
    await connectOnUmbrel(qc, 'atlas', n8n, 'n8n', 'Bearer eyJ.x.y')
    expect(added).toEqual({
      name: 'n8n-official',
      url: 'http://n8n_server_1:5678/mcp-server/http',
      auth: 'header',
      bearer_token: 'eyJ.x.y',
      profile: 'atlas',
    })
    expect(calls).not.toContain('POST /api/mcp/servers/n8n-official/auth')
    expect(connection('n8n-official')).toMatchObject({ phase: 'done', token: true })
  })

  it('takes it away again when n8n turns the token down', async () => {
    routes['POST /api/mcp/servers'] = () => ({ ok: true })
    routes['POST /api/mcp/servers/n8n-official/test'] = () => ({ ok: false, error: 'HTTP 401 Unauthorized' })
    routes['DELETE /api/mcp/servers/n8n-official'] = () => ({ ok: true })
    await connectOnUmbrel(qc, 'atlas', n8n, 'n8n', 'eyJ.x.y')
    expect(calls).toContain('DELETE /api/mcp/servers/n8n-official')
    expect(connection('n8n-official')).toMatchObject({ phase: 'failed', message: expect.stringMatching(/token/) })
  })
})

describe('open chats picking up a change', () => {
  const reloads = () => vi.mocked(rpc).mock.calls.filter(([method]) => method === 'reload.mcp')
  beforeEach(() => vi.mocked(rpc).mockClear())

  it('reloads a Hermes whose dashboard keeps the chats once, and another agent’s chat open here too', async () => {
    vi.mocked(wireOf).mockResolvedValue(undefined)
    await reloadAgents(['default', 'atlas'])
    expect(reloads()).toEqual([['reload.mcp', { confirm: true }, undefined, null]])
    // (That reaches only its main agent; another one is reached through a chat of its.)
    vi.mocked(rpc).mockClear()
    vi.mocked(openChats).mockImplementation((_, profile) => (profile === 'atlas' ? ['r1', 'r2'] : ['r0']))
    await reloadAgents(['default', 'atlas'])
    expect(reloads()).toEqual([
      ['reload.mcp', { confirm: true }, undefined, null],
      ['reload.mcp', { confirm: true, session_id: 'r1' }, undefined, null],
    ])
    vi.mocked(openChats).mockReturnValue([])
  })

  it('reloads each agent on a gateway Hermes, where a reload reaches only the agent it names', async () => {
    vi.mocked(wireOf).mockResolvedValueOnce({} as never)
    await reloadAgents(['default', 'atlas'])
    expect(reloads()).toEqual([
      ['reload.mcp', { confirm: true, profile: 'default' }, undefined, null],
      ['reload.mcp', { confirm: true, profile: 'atlas' }, undefined, null],
    ])
  })

  it('carries on past an agent whose reload fails', async () => {
    vi.mocked(wireOf).mockResolvedValueOnce({} as never)
    vi.mocked(rpc).mockRejectedValueOnce(new Error('gone'))
    await expect(reloadAgents(['default', 'atlas'])).resolves.toBeUndefined()
    expect(reloads()).toHaveLength(2)
  })
})

describe('a sign-in under way', () => {
  const AUTH = 'POST /api/mcp/servers/notion/auth'
  let status: string
  let url: string
  beforeEach(() => {
    vi.useFakeTimers()
    status = 'authorization_required'
    url = 'https://notion/authorize'
    routes['POST /api/mcp/servers'] = () => ({ ok: true })
    routes['PUT /api/config'] = () => ({ ok: true })
    routes[AUTH] = () => ({ flow_id: 'f9', status: 'authorization_required', authorization_url: url })
    routes['GET /api/mcp/oauth/flows/f9'] = () => ({ flow_id: 'f9', status, tools: [{ name: 'search_pages' }] })
    routes['DELETE /api/mcp/oauth/flows/f9'] = () => ({ ok: true })
    routes['DELETE /api/mcp/servers/notion'] = () => ({ ok: true })
    for (const app of ['linear', 'todoist']) routes[`POST /api/mcp/servers/${app}/test`] = () => ({ ok: true })
  })
  const connect = () => connectApp(qc, 'atlas', notion, { name: 'Notion', added: false })
  const tested = (app: string) => calls.includes(`POST /api/mcp/servers/${app}/test`)

  it('is the agent’s own: asked about and called off in its name, or Hermes says there’s none', async () => {
    await connect()
    await vi.advanceTimersByTimeAsync(1600)
    expect(whose).toContain('GET /api/mcp/oauth/flows/f9?profile=atlas')
    await cancelConnect(qc, 'atlas', 'notion')
    expect(whose).toContain('DELETE /api/mcp/oauth/flows/f9?profile=atlas')
  })

  it('holds the checks of that Hermes’s other apps until it’s over, since each would end it', async () => {
    await connect()
    void probeServer('atlas', 'linear')
    void probeServer('default', 'todoist')
    await vi.advanceTimersByTimeAsync(3200)
    expect([tested('linear'), tested('todoist')]).toEqual([false, false])
    status = 'approved'
    await vi.advanceTimersByTimeAsync(1600)
    expect(connection('notion')).toMatchObject({ phase: 'done', tools: [{ name: 'search_pages' }] })
    expect([tested('linear'), tested('todoist')]).toEqual([true, true])
  })

  it('and lets them go on when it’s called off', async () => {
    await connect()
    void probeServer('atlas', 'linear')
    await vi.advanceTimersByTimeAsync(100)
    expect(tested('linear')).toBe(false)
    await cancelConnect(qc, 'atlas', 'notion')
    await vi.advanceTimersByTimeAsync(0)
    expect(tested('linear')).toBe(true)
  })

  it('holds back nothing the person is waiting for', async () => {
    await connect()
    void probeServer('atlas', 'linear')
    void probeServer('atlas', 'todoist', { urgent: true })
    await vi.advanceTimersByTimeAsync(0)
    expect([tested('linear'), tested('todoist')]).toEqual([false, true])
    await cancelConnect(qc, 'atlas', 'notion')
  })

  it('starts once a check that’s running is over, and before those behind it', async () => {
    let answer = (_: unknown) => {}
    routes['POST /api/mcp/servers/linear/test'] = () => new Promise((resolve) => (answer = resolve))
    void probeServer('atlas', 'linear')
    void probeServer('atlas', 'todoist')
    const connecting = connect()
    await vi.advanceTimersByTimeAsync(500)
    expect(tested('linear')).toBe(true)
    expect(calls).not.toContain(AUTH)
    answer({ ok: true })
    await connecting
    expect(connection('notion').phase).toBe('signing-in')
    await vi.advanceTimersByTimeAsync(500)
    expect(tested('todoist')).toBe(false)
    await cancelConnect(qc, 'atlas', 'notion')
  })

  it('asks once more for a check that Hermes broke off, and takes any other answer as it is', async () => {
    const answers = [500, 200, 502, 200, 500, 500, 404]
    routes['POST /api/mcp/servers/linear/test'] = () => {
      const status = answers.shift()!
      if (status !== 200) throw new HermesError(status, 'no')
      return { ok: true }
    }
    const check = async () => {
      const asked = probeServer('atlas', 'linear').catch((e: HermesError) => e.status)
      await vi.advanceTimersByTimeAsync(1000)
      return asked
    }
    expect(await check()).toEqual({ ok: true })
    expect(await check()).toEqual({ ok: true })
    expect(await check()).toBe(500)
    expect(await check()).toBe(404)
    expect(answers).toEqual([])
  })

  it('is asked for again when Hermes hangs up', async () => {
    const start = routes[AUTH]
    routes[AUTH] = () => {
      routes[AUTH] = start
      throw new HermesError(502, 'Hermes is not responding.')
    }
    const connected = connect()
    await vi.advanceTimersByTimeAsync(1000)
    await connected
    expect(connection('notion').phase).toBe('signing-in')
    await cancelConnect(qc, 'atlas', 'notion')
  })

  it('opens only a web page', async () => {
    url = 'javascript:alert(1)'
    await connect()
    expect(window.open).not.toHaveBeenCalled()
    expect(calls).toContain('DELETE /api/mcp/servers/notion')
    expect(connection('notion').phase).toBe('failed')
  })

  it('opens from a tap once the browser lets it', async () => {
    const open = vi.mocked(window.open).mockReturnValue(null)
    await connect()
    openSignIn('atlas', 'notion')
    expect(connection('notion').phase).toBe('blocked')
    open.mockReturnValue({ closed: false, location: { replace: vi.fn() } } as never)
    openSignIn('atlas', 'notion')
    expect(connection('notion')).toMatchObject({ phase: 'signing-in', flowId: 'f9', added: true })
    await cancelConnect(qc, 'atlas', 'notion')
  })

  it('goes on without its page once it’s open, and is called off when it never was', async () => {
    await connect()
    leaveSignIn(qc, 'atlas', 'notion')
    expect(connection('notion').phase).toBe('signing-in')
    await cancelConnect(qc, 'atlas', 'notion')

    vi.mocked(window.open).mockReturnValue(null)
    calls.length = 0
    await connect()
    leaveSignIn(qc, 'atlas', 'notion')
    await vi.advanceTimersByTimeAsync(0)
    expect(connection('notion')).toBeUndefined()
    expect(calls.slice(-2)).toEqual(['DELETE /api/mcp/oauth/flows/f9', 'DELETE /api/mcp/servers/notion'])
  })

  it('is forgotten once it’s over and seen, and never while it isn’t', () => {
    const all = {
      'atlas\nnotion': { phase: 'done' },
      'atlas\nlinear': { phase: 'failed' },
      'atlas\ntodoist': { phase: 'signing-in' },
      'nova\nnotion': { phase: 'done' },
    } as const
    useConnections.setState(all, true)
    forgetFinished('atlas')
    expect(Object.keys(useConnections.getState())).toEqual(['atlas\ntodoist', 'nova\nnotion'])
    leaveSignIn(qc, 'nova', 'notion')
    expect(Object.keys(useConnections.getState())).toEqual(['atlas\ntodoist'])
  })

  it('holds none on another Hermes, and comes back to its own', async () => {
    setHermesIds(['env', 'k3f9'])
    await connect()
    void probeServer('default', 'todoist')
    void probeServer('k3f9~atlas', 'linear')
    await vi.advanceTimersByTimeAsync(0)
    expect([tested('linear'), tested('todoist')]).toEqual([true, false])
    await cancelConnect(qc, 'atlas', 'notion')
    expect(returnUrl('https://murmur.example', 'notion', 'k3f9')).toBe(
      'https://murmur.example/hermes/api/mcp/oauth/callback/notion?hermes=k3f9',
    )
  })
})
