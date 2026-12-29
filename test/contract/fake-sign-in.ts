// An MCP server that's signed in to on a page of its own, the way MCP's own spec has it (OAuth 2.1): it
// says where its sign-in is, takes Hermes on as a new app, sends whoever allows it on that page back with
// a code, and gives Hermes a token for the code. Like most services, it only sends people back to https
// or to the computer they're on.
//
// Everything's under one path (`at`). Opening its page is pressing Allow there, since nobody's looking:
// what it answers is the way back. POST <at>/_end ends every sign-in, as signing out of an app would.

import { createHash, randomUUID } from 'node:crypto'

export type Answer = { status: number; body?: unknown; headers?: Record<string, string> }

/** `server`: what it answers once it's been signed in to. */
export function fakeSignIn(at: string, server: (method: string, body: unknown) => Answer) {
  /** The way back each app gave when it was taken on. */
  const apps = new Map<string, string[]>()
  const codes = new Map<string, { app: string; back: string; challenge: string | null }>()
  const tokens = new Set<string>()
  const refused = (status: number, error: string, why = error): Answer => ({ status, body: { error, error_description: why } })

  /** What it answers, or nothing when it's something else that was asked. */
  return (method: string, url: URL, auth: string | undefined, raw: string): Answer | undefined => {
    const here = `${url.origin}${at}`
    switch (`${method} ${url.pathname}`) {
      case `GET /.well-known/oauth-protected-resource${at}/mcp`:
        return { status: 200, body: { resource: `${here}/mcp`, authorization_servers: [here] } }
      case `GET /.well-known/oauth-authorization-server${at}`:
        return {
          status: 200,
          body: {
            issuer: here,
            authorization_endpoint: `${here}/authorize`,
            token_endpoint: `${here}/token`,
            registration_endpoint: `${here}/register`,
            response_types_supported: ['code'],
            grant_types_supported: ['authorization_code', 'refresh_token'],
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['none'],
          },
        }
      case `POST ${at}/register`: {
        const app = JSON.parse(raw) as { redirect_uris: string[] }
        const taken = app.redirect_uris.every((back) => back.startsWith('https:') || /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(back))
        if (!taken) return refused(400, 'invalid_redirect_uri', 'Redirect URIs must use HTTPS')
        const id = randomUUID()
        apps.set(id, app.redirect_uris)
        return { status: 201, body: { ...app, client_id: id } }
      }
      case `GET ${at}/authorize`: {
        const asks = url.searchParams
        const [app, back] = [asks.get('client_id') ?? '', asks.get('redirect_uri') ?? '']
        if (!apps.get(app)?.includes(back)) return refused(400, 'invalid_request')
        const code = randomUUID()
        codes.set(code, { app, back, challenge: asks.get('code_challenge') })
        const way = new URL(back)
        way.searchParams.set('code', code)
        way.searchParams.set('state', asks.get('state') ?? '')
        return { status: 302, headers: { location: way.href } }
      }
      case `POST ${at}/token`: {
        const asks = new URLSearchParams(raw)
        const code = codes.get(asks.get('code') ?? '')
        codes.delete(asks.get('code') ?? '')
        const proof = createHash('sha256').update(asks.get('code_verifier') ?? '').digest('base64url')
        if (!code || code.challenge !== proof || code.back !== asks.get('redirect_uri')) return refused(400, 'invalid_grant')
        const token = randomUUID()
        tokens.add(token)
        return { status: 200, body: { access_token: token, token_type: 'Bearer', expires_in: 3600 } }
      }
      case `POST ${at}/_end`:
        tokens.clear()
        return { status: 200, body: {} }
    }
    if (url.pathname !== `${at}/mcp`) return
    if (!tokens.has(auth?.replace(/^Bearer /, '') ?? '')) {
      const where = `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource${at}/mcp"`
      return { ...refused(401, 'invalid_token'), headers: { 'www-authenticate': where } }
    }
    return server(method, raw ? JSON.parse(raw) : {})
  }
}
