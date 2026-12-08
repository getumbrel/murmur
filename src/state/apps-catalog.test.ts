import { describe, expect, it, vi } from 'vitest'

vi.mock('@/hermes/rest', () => ({ api: {}, HermesError: Error, on: () => undefined }))
vi.mock('@/hermes/gateway', () => ({ rpc: vi.fn() }))
vi.mock('@/lib/desktop', () => ({ isDesktop: false }))

const { CATALOG } = await import('./apps-catalog')
const { addressOf, arrange, isOffered } = await import('./apps')

const named = (name: string) => CATALOG.find((a) => a.name === name)!

describe('Murmur’s catalog', () => {
  it('offers every app in it, once each', () => {
    expect(CATALOG.length).toBeGreaterThan(50)
    expect(CATALOG.filter((a) => !isOffered(a)).map((a) => a.name)).toEqual([])
    expect(new Set(CATALOG.map((a) => a.name)).size).toBe(CATALOG.length)
  })

  it('has every everyday app it puts first', () => {
    const { everyday, developer } = arrange(CATALOG, (n) => n)
    expect(everyday.slice(0, 3).map((a) => a.name)).toEqual(['notion', 'todoist', 'canva'])
    expect(everyday).toHaveLength(30)
    expect(everyday.length + developer.length).toBe(CATALOG.length)
  })

  it('signs into each in the browser, or not at all', () => {
    for (const app of CATALOG) expect(['oauth', 'none'], app.name).toContain(app.auth_type)
  })

  it('has a full address for each once its details are given', () => {
    for (const app of CATALOG) {
      const env = Object.fromEntries(app.required_env.map((e) => [e.name, 'https://example.com/mcp']))
      expect(() => new URL(addressOf(app, env)), app.name).not.toThrow()
      // Each detail fills the address, and the address names only details it asks for.
      const refs = [...(app.url ?? '').matchAll(/\$\{(\w+)\}/g)].map((m) => m[1])
      expect(refs.sort(), app.name).toEqual(app.required_env.map((e) => e.name).sort())
    }
    expect(addressOf(named('n8n-official'), { N8N_MCP_SERVER_URL: 'http://n8n.local:5678/mcp-server/http' })).toBe(
      'http://n8n.local:5678/mcp-server/http',
    )
  })

  it('keeps the tools Hermes’s catalog left out, or the only ones it kept', () => {
    expect(named('aws-knowledge').tools).toEqual({ exclude: ['aws___retrieve_skill'] })
    expect(named('kiwi').tools).toEqual({ include: ['search-flight'] })
    expect(named('notion').tools).toBeUndefined()
    for (const app of CATALOG) {
      const tools = app.tools && ('include' in app.tools ? app.tools.include : app.tools.exclude)
      if (tools) expect(tools.length, app.name).toBeGreaterThan(0)
    }
  })

  it('says what each is for in people’s words, not MCP’s', () => {
    for (const app of CATALOG) expect(app.description, app.name).not.toMatch(/\bMCP\b|OAuth/i)
    expect(named('n8n-official').description).toBe('Search and run your n8n workflows.')
  })
})
