// A scripted, OpenAI-compatible model for the contract suite: Hermes talks to
// it like any custom endpoint, so the suite needs no API key and every turn is
// deterministic. A test steers the reply with directives in its message:
//
//   [[say: text]]          answer with exactly `text`
//   [[silent]]             answer "[SILENT]" (a routine with nothing to report)
//   [[tool: name {json}]]  call a tool with those arguments, then answer
//                          "[[tool done]]" once Hermes sends back its result
//                          (or "[SILENT]", with `[[silent]]`)
//   [[tools: base64]]      call several tools one after another in the same
//                          turn (base64 of [{name, args}], see `toolsTag`),
//                          then answer "[[tools done]]", or a `[[say: text]]`
//                          in the same message (streamed slowly with `[[slow]]`)
//   [[think: text]]        think `text` first, before whatever it answers
//   [[aside: text]]        write `text` beside each tool it calls, as many
//                          models do ("Let me look.")
//   [[slow: ms]]           stream the answer a word at a time, `ms` apart
//   [[fail]]               refuse the request (400), an error Hermes won't retry
//   [[fail: base64]]       the same, saying why (see `failTag`): what's said can
//                          steer whoever Hermes tells of it
//   [[limit: s]]           turn the request away at a usage limit (429) that
//                          lifts in `s` seconds, named the way services name it
//                          (Retry-After)
//   [[limit: s x3 name]]   the same, for the first three requests that carry
//                          the tag (told apart by `name`); after that it
//                          answers (the limit has lifted)
//   [[tokens: n]]          say the request took `n` tokens, as a chat that has
//                          filled the model's context would (Hermes summarizes
//                          the chat's earlier messages before the next turn)
//   [[tokens: n once]]     the same, for the first step of a reply that calls
//                          tools (Hermes summarizes before the reply's next step)
//   [[fill midway]]        take nine steps that each find a lot, then answer as
//                          `[[tools]]` does. By the eighth the chat is full, and
//                          Hermes summarizes it, the reply's first steps too
//   [[slow summary: ms]]   anywhere in the chat: Hermes's summary of it takes `ms`
//   [[again: {json}]]      when Hermes asks, after its answer, whether you'd want
//                          that done again (1.1.2, `cron/routine_offer.py`):
//                          yes, as this routine ({name, schedule, prompt})
//
// Anything else gets "pong". Requests without tools (titles and other side
// calls Hermes makes) always get a short plain answer. Every request is kept,
// and GET /_requests returns them, so a test can see what Hermes asked.
//
// It also plays a connected app that turns Hermes away: /mcp/unauthorized
// answers 401 and /mcp/missing 404, as an MCP server would, and /page is a
// web page. /mcp/umbrel is a
// small umbrelOS: its search and get_photo tools, and a machine's screenshot
// and controls, answering in umbrelOS's shapes (src/features/umbrel/finds.ts,
// src/features/machine/shots.ts), with no sessions, as umbrelOS keeps none.
// /mcp/umbrel-2.1 and /mcp/umbrel-2.0 are a fuller one, on those versions
// (src/features/umbrel/fake-umbrel.ts): umbrelOS 2.1 changed what its tools
// are called and how they answer. /mcp/cards has one tool that makes a card
// for a reply, as a Hermes plugin's does (src/features/chat/plugin-card.ts).
// /signin/mcp is the same, once it's been signed in to (fake-sign-in.ts).
// /telegram is Telegram, to a bot that nobody writes to.
// And a server that wants a key: everything under /keyed/ is the same, but
// answers 401 without `Bearer ${MODEL_KEY}`; and one more that doesn't, under
// /second/. A request is kept with the address it came to.

import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { answerFakeUmbrel, type Era } from '../../src/features/umbrel/fake-umbrel.ts'
import { fakeSignIn, type Answer } from './fake-sign-in.ts'

export const MODELS = ['murmur-fake-small', 'murmur-fake-large']
export const MODEL_KEY = 'murmur-fake-key'

type Message = { role: string; content?: unknown; tool_calls?: unknown[] }
type Body = { model?: string; stream?: boolean; messages?: Message[]; tools?: unknown[] }

export type Reply =
  /** `delayMs`: between the words it streams; `waitMs`: before it answers at all. */
  | { kind: 'text'; text: string; delayMs?: number; waitMs?: number }
  | { kind: 'tool'; name: string; args: string }
  | { kind: 'fail'; why?: string }
  | { kind: 'limit'; seconds: number; times?: number; key: string }

const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => (typeof part === 'string' ? part : ((part as { text?: string }).text ?? ''))).join('')
      : ''

/** The directive for several tool calls in one turn, the way a model works through a page. */
export function toolsTag(calls: { name: string; args: Record<string, unknown> }[]) {
  return `[[tools: ${Buffer.from(JSON.stringify(calls)).toString('base64')}]]`
}

/** The directive for a refusal that says why. */
export const failTag = (why: string) => `[[fail: ${Buffer.from(why).toString('base64')}]]`

/** The newest message to it. */
const newestAsk = (body: Body) => textOf([...(body.messages ?? [])].reverse().find((m) => m.role === 'user')?.content)

/** Which of the steps of `[[fill midway]]` is next, by the last it took: Hermes may have summarized the ones before. */
function fillStep({ messages = [] }: Body) {
  const userAt = messages.findLastIndex((m) => m.role === 'user')
  if (!textOf(messages[userAt]?.content).includes('[[fill midway]]')) return undefined
  const last = messages.slice(userAt + 1).findLast((m) => m.tool_calls?.length)
  return Number(JSON.stringify(last?.tool_calls ?? '').match(/seq (\d)0000/)?.[1] ?? 0) + 1
}

/** How many tokens to say the request took: what the newest message asks, or a few. */
function promptTokens(body: Body) {
  if (fillStep(body) === 8) return 230_000
  const [, tokens, once] = newestAsk(body).match(/\[\[tokens:\s*(\d+)(\s+once)?\s*\]\]/) ?? []
  return tokens && !(once && body.messages?.at(-1)?.role === 'tool') ? Number(tokens) : 12
}

/** What it thinks before it answers, if the newest message has it think. */
const thoughtFor = (body: Body) => (body.tools?.length ? newestAsk(body).match(/\[\[think:\s*([\s\S]*?)\]\]/)?.[1].trim() : undefined)

/** What it writes beside a tool it calls, if the newest message has it write something. */
const asideFor = (body: Body) => newestAsk(body).match(/\[\[aside:\s*([\s\S]*?)\]\]/)?.[1].trim()

type Call = { name: string; args: unknown }
/** What it answers to these exact words, once it has called these tools: for pictures and recordings, where a directive would show (dev/devices/home.ts). */
export type Line = { text: string; title?: string; delayMs?: number; calls?: Call[] }

/** What to answer, from the newest message Hermes sent. Exported for the suite's own unit test. */
function decide(body: Body, lines: ReadonlyMap<string, Line>): Reply {
  const messages = body.messages ?? []
  const last = messages.at(-1)
  const lineIn = (words: string) => [...lines].find(([ask]) => words.includes(ask))?.[1]
  if (!body.tools?.length) {
    // A side call: a title, or Hermes summarizing the chat (which quotes it).
    const chat = messages.map((m) => textOf(m.content)).join('\n')
    // Or Hermes asking whether a routine is what you asked for (approval/smart.py): all you said asks for it.
    const said = chat.match(/<user_message>\n([\s\S]*?)\n<\/user_message>/)?.[1]
    if (said !== undefined) return { kind: 'text', text: `APPROVE "${said}"` }
    const waitMs = Number(chat.match(/\[\[slow summary:\s*(\d+)\s*\]\]/)?.[1] ?? 0)
    return { kind: 'text', text: lineIn(chat)?.title ?? 'Contract test', waitMs: waitMs || undefined }
  }

  // Several tools in a row: the next one for each result Hermes has sent back this turn.
  const userAt = messages.map((m) => m.role).lastIndexOf('user')
  const asked = textOf(messages[userAt]?.content)
  const steps = asked.match(/\[\[tools:\s*([A-Za-z0-9+/=]+)\s*\]\]/)
  const calls = steps ? (JSON.parse(Buffer.from(steps[1], 'base64').toString()) as Call[]) : (lineIn(asked)?.calls ?? [])
  const call = calls[messages.slice(userAt + 1).filter((m) => m.role === 'tool').length]
  if (call) return { kind: 'tool', name: call.name, args: JSON.stringify(call.args) }
  if (steps) {
    const delayMs = Number(asked.match(/\[\[slow:\s*(\d+)\s*\]\]/)?.[1] ?? 0) || undefined
    return { kind: 'text', text: asked.match(/\[\[say:\s*([\s\S]*?)\]\]/)?.[1].trim() ?? '[[tools done]]', delayMs }
  }

  const step = fillStep(body)
  // (Hermes summarizes while the eighth runs, and puts it off if that's done first.)
  if (step && step <= 9) return { kind: 'tool', name: 'terminal', args: JSON.stringify({ command: `${step === 8 ? 'sleep 2; ' : ''}seq ${step}0000 ${step}5000` }) }

  const lastUser = newestAsk(body)
  // Hermes's own question once a reply is over, which nobody sees and the chat doesn't keep.
  if (lastUser.startsWith('(Automatic check after your reply')) {
    const before = textOf(messages.slice(0, userAt).findLast((m) => m.role === 'user')?.content)
    return { kind: 'text', text: before.match(/\[\[again:\s*(\{[\s\S]*?\})\s*\]\]/)?.[1] ?? 'NONE' }
  }
  const line = lineIn(lastUser)
  if (line) return { kind: 'text', text: line.text, delayMs: line.delayMs }
  const silent = /\[\[silent\]\]/.test(lastUser)
  if (last?.role === 'tool' && !step) return { kind: 'text', text: silent ? '[SILENT]' : '[[tool done]]' }

  const tool = lastUser.match(/\[\[tool:\s*([\w.-]+)\s*(\{[\s\S]*?\})\s*\]\]/)
  if (tool) return { kind: 'tool', name: tool[1], args: tool[2] }
  const fail = lastUser.match(/\[\[fail(?::\s*([A-Za-z0-9+/=]+))?\s*\]\]/)
  if (fail) return { kind: 'fail', ...(fail[1] && { why: Buffer.from(fail[1], 'base64').toString() }) }
  const limit = lastUser.match(/\[\[limit:\s*(\d+)(?:\s*x(\d+)\s+([\w-]+))?\s*\]\]/)
  if (limit) return { kind: 'limit', seconds: Number(limit[1]), ...(limit[2] && { times: Number(limit[2]) }), key: limit[3] ?? '' }
  const delayMs = Number(lastUser.match(/\[\[slow:\s*(\d+)\s*\]\]/)?.[1] ?? 0) || undefined
  if (silent) return { kind: 'text', text: '[SILENT]', delayMs }
  const say = lastUser.match(/\[\[say:\s*([\s\S]*?)\]\]/)
  return { kind: 'text', text: say ? say[1].trim() : 'pong', delayMs }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export const UMBREL_KEY = `umbrelmcp_${'c'.repeat(32)}_${'d'.repeat(64)}`
/** A 1×1 JPEG: a machine's screen, as umbrelOS sends it. */
const SCREEN =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDi6KKKsk//2Q=='
export const UMBREL_MACHINE = 'ubuntu-desktop'

type Rpc = { jsonrpc?: string; id?: number | string; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } }

/** One JSON-RPC message to the fake umbrelOS: its answer, or null for a notification. */
function umbrel(message: Rpc): unknown {
  const answer = (result: unknown) => ({ jsonrpc: '2.0', id: message.id, result })
  const text = (value: unknown) => ({ type: 'text', text: JSON.stringify(value, null, 2) })
  const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  switch (message.method) {
    case 'initialize':
      return answer({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'umbrelOS', version: 'contract' } })
    case 'ping':
      return answer({})
    case 'tools/list':
      return answer({
        tools: [
          {
            name: 'search_files',
            description: "Search the owner's files and Photos library.",
            inputSchema: { type: 'object', properties: { query: { type: 'string' }, scope: { type: 'string', enum: ['everything', 'files', 'photos'] } }, required: ['query'] },
            annotations: readOnly,
          },
          {
            name: 'get_machine_screenshot',
            description: 'Capture the screen of a running granted machine as a JPEG.',
            inputSchema: { type: 'object', properties: { machineId: { type: 'string' } }, required: ['machineId'] },
            annotations: readOnly,
          },
          {
            name: 'control_machine',
            description: 'Use the keyboard and mouse of a running granted machine. Every call returns a screenshot.',
            inputSchema: {
              type: 'object',
              properties: { machineId: { type: 'string' }, action: { type: 'string' }, coordinate: { type: 'array', items: { type: 'integer' } }, text: { type: 'string' } },
              required: ['machineId', 'action'],
            },
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
          },
        ],
      })
    case 'tools/call': {
      const { name } = message.params ?? {}
      if (name === 'search_files')
        return answer({ content: [text({ files: [{ name: 'Rental.pdf', path: '/Home/Documents/Rental.pdf', type: 'application/pdf', match: 'text', page: 3 }], totalFiles: 1, hasMore: false })] })
      if (name === 'get_machine_screenshot' || name === 'control_machine') {
        const { machineId, action } = message.params?.arguments ?? {}
        const screenshot = { width: 1280, height: 800, mimeType: 'image/jpeg' }
        return answer({ content: [text({ machineId, ...(action ? { action } : {}), screenshot }), { type: 'image', data: SCREEN, mimeType: 'image/jpeg' }] })
      }
      return answer({ content: [{ type: 'text', text: `No tool ${name}` }], isError: true })
    }
  }
  return message.id === undefined ? null : { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } }
}

/**
 * One JSON-RPC message to a server whose one tool makes a card, as a Hermes plugin's does: it hands back the
 * line that places the card in a reply, and what's on it in words.
 */
function cards(message: Rpc): unknown {
  const answer = (result: unknown) => ({ jsonrpc: '2.0', id: message.id, result })
  switch (message.method) {
    case 'initialize':
      return answer({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'cards', version: 'contract' } })
    case 'ping':
      return answer({})
    case 'tools/list': {
      const inputSchema = { type: 'object', properties: { id: { type: 'string' }, summary: { type: 'string' } }, required: ['id', 'summary'] }
      return answer({ tools: [{ name: 'present', description: 'Make a card for the reply.', inputSchema, annotations: { readOnlyHint: true } }] })
    }
    case 'tools/call': {
      const { id, summary } = message.params?.arguments ?? {}
      return answer({ content: [{ type: 'text', text: JSON.stringify({ ok: true, card_id: id, directive: `::richui{id="${id}"}`, summary }) }] })
    }
  }
  return message.id === undefined ? null : { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } }
}

/** What Telegram tells a bot: who it is, and that there's nothing new, after waiting a while for some. */
async function telegram(bot: string, method: string): Promise<unknown> {
  if (method === 'getMe') return { id: Number(bot), is_bot: true, first_name: 'Contract', username: 'contract_bot' }
  if (method === 'getUpdates') return sleep(2000).then(() => [])
  if (method === 'getMyCommands') return []
  if (method === 'getWebhookInfo') return { url: '', has_custom_certificate: false, pending_update_count: 0 }
  return true
}

/** What an MCP server answers one message, or several at once. */
function answerMcp(mcp: (message: Rpc) => unknown, method: string | undefined, body: unknown): Answer {
  if (method !== 'POST') return { status: 405, body: { error: 'Method not allowed' } }
  const answers = ((Array.isArray(body) ? body : [body]) as Rpc[]).map(mcp).filter((a) => a !== null)
  if (!answers.length) return { status: 202 }
  return { status: 200, body: Array.isArray(body) ? answers : answers[0] }
}

export async function startFakeModel(port = 0, lines: ReadonlyMap<string, Line> = new Map()) {
  const requests: { path: string; body: Body; auth?: string }[] = []
  /** How often each `[[limit: s xN name]]` has been turned away, by name. */
  const turnedAway = new Map<string, number>()
  const signIn = fakeSignIn('/signin', (method, body) => answerMcp(cards, method, body))
  let calls = 0

  const server = http.createServer((req, res) => {
    let raw = ''
    // As text, so a letter that comes in two pieces stays whole.
    req.setEncoding('utf8').on('data', (chunk) => (raw += chunk))
    req.on('end', async () => {
      let path = (req.url ?? '/').split('?')[0]
      const auth = req.headers.authorization
      const answer = ({ status, body, headers }: Answer) => {
        res.writeHead(status, { ...(body !== undefined && { 'content-type': 'application/json' }), ...headers })
        res.end(body === undefined ? undefined : JSON.stringify(body))
      }
      const send = (status: number, body: unknown) => answer({ status, body })
      let body: Body = {}
      try {
        body = raw ? (JSON.parse(raw) as Body) : {}
      } catch {}

      if (req.method === 'GET' && path === '/_requests') return send(200, requests)
      if (path === '/mcp/unauthorized') return send(401, { error: 'Unauthorized' })
      // The same Umbrel on umbrelOS 2.1 and on 2.0, whose tools answer in other shapes (src/features/umbrel/fake-umbrel.ts).
      const era = /^\/mcp\/umbrel-(2\.1|2\.0)$/.exec(path)?.[1] as Era | undefined
      const mcp = era ? (m: Rpc) => answerFakeUmbrel(era, m) : { '/mcp/umbrel': umbrel, '/mcp/cards': cards }[path]
      if (mcp) {
        if (mcp !== cards && auth !== `Bearer ${UMBREL_KEY}`) return send(401, { error: 'Unauthorized' })
        return answer(answerMcp(mcp, req.method, body))
      }
      const [, bot, method] = /^\/telegram\/bot(\d+):[^/]+\/(\w+)$/.exec(path) ?? []
      if (bot && method) return send(200, { ok: true, result: await telegram(bot, method) })
      const signedIn = signIn(req.method ?? '', new URL(req.url ?? '/', `http://${req.headers.host}`), auth, raw)
      if (signedIn) return answer(signedIn)
      if (path === '/mcp/missing') return send(404, { error: 'Not Found' })
      // A web page, pasted where a server's address should go.
      if (path === '/page') return void res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>A website</title>')
      const asked = path
      if (path.startsWith('/keyed/')) {
        if (auth !== `Bearer ${MODEL_KEY}`) return send(401, { error: { message: 'Invalid API key', type: 'invalid_request_error' } })
        path = path.slice('/keyed'.length)
      }
      if (path.startsWith('/second/')) path = path.slice('/second'.length)
      if (req.method === 'GET' && path === '/v1/models') {
        return send(200, { object: 'list', data: MODELS.map((id) => ({ id, object: 'model', created: 1760000000, owned_by: 'murmur' })) })
      }
      if (req.method !== 'POST' || path !== '/v1/chat/completions') return send(404, { error: { message: `No route ${req.method} ${path}` } })

      requests.push({ path: asked, body, ...(auth && { auth }) })
      let reply = decide(body, lines)
      if (reply.kind === 'limit' && reply.times != null) {
        const met = turnedAway.get(reply.key) ?? 0
        if (met >= reply.times) reply = { kind: 'text', text: 'The limit has lifted.' }
        else turnedAway.set(reply.key, met + 1)
      }
      if (reply.kind === 'fail') return send(400, { error: { message: reply.why ?? 'The fake model refused this request', type: 'invalid_request_error' } })

      if (reply.kind === 'limit') {
        res.writeHead(429, { 'content-type': 'application/json', 'retry-after': String(reply.seconds) })
        return void res.end(JSON.stringify({ error: { message: 'Usage limit reached for this plan.', type: 'rate_limit_error', code: 'rate_limit_exceeded' } }))
      }

      const model = body.model ?? MODELS[0]
      const id = `fake-${++calls}`
      const prompt = promptTokens(body)
      const usage = { prompt_tokens: prompt, completion_tokens: 4, total_tokens: prompt + 4 }
      const toolCall = reply.kind === 'tool' ? { id: `call_${calls}`, type: 'function', function: { name: reply.name, arguments: reply.args } } : null
      const finish = toolCall ? 'tool_calls' : 'stop'

      const thought = thoughtFor(body)
      const thinking = thought && { reasoning_content: thought }
      const aside = asideFor(body)

      if (reply.kind === 'text' && reply.waitMs) await sleep(reply.waitMs)
      if (!body.stream) {
        const message = toolCall ? { role: 'assistant', content: aside ?? null, tool_calls: [toolCall] } : { role: 'assistant', content: reply.kind === 'text' ? reply.text : '' }
        return send(200, { id, object: 'chat.completion', created: 1, model, choices: [{ index: 0, message: { ...message, ...thinking }, finish_reason: finish }], usage })
      }

      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      const chunk = (delta: unknown, finishReason: string | null = null, extra = {}) =>
        res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason: finishReason }], ...extra })}\n\n`)
      chunk({ role: 'assistant', content: '' })
      if (thinking) chunk(thinking)
      if (toolCall) {
        if (aside) chunk({ content: aside })
        chunk({ tool_calls: [{ index: 0, ...toolCall }] })
      } else if (reply.kind === 'text') {
        const words = reply.delayMs ? reply.text.split(/(?<= )/) : [reply.text]
        for (const word of words) {
          if (res.destroyed) return
          chunk({ content: word })
          if (reply.delayMs) await sleep(reply.delayMs)
        }
      }
      chunk({}, finish)
      res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1, model, choices: [], usage })}\n\n`)
      res.end('data: [DONE]\n\n')
    })
  })

  await new Promise<void>((resolve) => server.listen(port, '0.0.0.0', resolve))
  return {
    port: (server.address() as AddressInfo).port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

// `node test/contract/fake-model.ts` runs it on its own (PORT, default 18990).
if (import.meta.url === `file://${process.argv[1]}`) {
  const { port } = await startFakeModel(Number(process.env.PORT ?? 18990))
  console.log(`Fake model on :${port}`)
}
