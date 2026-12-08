import { describe, expect, it, vi } from 'vitest'

vi.mock('@/hermes/gateway', () => ({ rpc: vi.fn(), gateway: { on: () => () => {} } }))
vi.mock('@/hermes/rest', () => ({ api: {}, HermesError: Error }))
vi.mock('@/lib/desktop', () => ({ isDesktop: false }))

const { isOwnServer, nameFor, normalizeAddress, placeOf, problemOf, toolLine } = await import('./mcp-servers')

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
