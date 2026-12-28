// The saved step can already name a second call when only one has started.
// Checks here must hold again when the phone sends its answer.
import { expect, it } from 'vitest'
import { liveAsk } from '../shared/live.ts'
import { terminalTurn, type Turn } from './terminal.ts'
import { createWatcher } from './watch.ts'

const source = { hermes: 'h', chat: 'c', version: '1.0.3' }
const command = 'rm -rf /tmp/demo'
const call = { id: 't', type: 'function', function: { name: 'terminal', arguments: JSON.stringify({ command }) } }
const rows: Turn['messages'] = [
  { id: 1, role: 'user', session_id: 'c', platform_message_id: 'turn' },
  { id: 2, role: 'assistant', session_id: 'c', tool_calls: [call] },
]
const turn = { session_id: 'c', profile: 'default', messages: rows }
const prompt = { execution_generation: 1, kind: 'approval', command, description: 'delete in root path', choices: ['once', 'deny', 'always', 'session'] }
const params = { ...prompt, gateway: true, request_id: 'p' }
const event = { session_id: 'c', admission_id: 'turn', execution_generation: 1 }
const step = { ...event, type: 'agent.step' }
const start = { ...event, type: 'tool.start', payload: { name: 'terminal', tool_name: 'terminal', tool_id: 't', tool_call_id: 't', args: { command } } }
const ask = { ...event, type: 'approval.request', payload: { ...prompt, prompt_id: 'p' } }
const events: Parameters<typeof terminalTurn>[3] = [step, start, ask]

it('requires one matching call still open on the same turn', () => {
  const check = (messages = rows, tail = events) => terminalTurn(source, 'default', { ...turn, messages }, tail, 'p', params)
  expect(check()).toBe(true)
  expect(check([], events)).toBe(false)
  expect(check(rows, [step, ask])).toBe(false)
  expect(check(rows, [step, start, ask, ask])).toBe(false)
  expect(check(rows, [step, start, ask, { ...event, type: 'approval.settled', payload: { prompt_id: 'p' } }])).toBe(false)
  expect(check(rows, [step, { ...start, payload: { ...start.payload, args: { command, cwd: '/tmp' } } }, ask])).toBe(false)
  expect(check(rows, [step, { ...start, admission_id: 'older' }, ask])).toBe(false)
  expect(check(rows, [step, { ...start, payload: { ...start.payload, name: 'mcp__demo__sample' } }, ask])).toBe(false)
  expect(check(rows, [step, start, { ...ask, payload: { ...ask.payload, command: 'other' } }])).toBe(false)
  for (const name of ['terminal', 'read_file']) {
    const second = { ...call, id: 'two', function: { ...call.function, name } }
    expect(check([rows[0], { ...rows[1], tool_calls: [call, second] }])).toBe(false)
  }
  for (const change of [{ name: 'tool_call' }, { arguments: '{' }, { arguments: JSON.stringify({ command: command + ' ' }) }]) {
    expect(check([rows[0], { ...rows[1], tool_calls: [{ ...call, function: { ...call.function, ...change } }] }])).toBe(false)
  }
})

it('also needs the exact rule, choices, version and generation', () => {
  const read = (delta = {}, origin = {}) => liveAsk('p', 'approval', { ...params, ...delta }, { ...source, terminal: true, ...origin })
  expect(read()?.answers).toEqual(['once', 'deny'])
  for (const delta of [{ choices: ['once', 'deny'] }, { choices: [...prompt.choices, 'other'] }, { description: prompt.description + ' ' },
    { execution_generation: undefined }, { tool: 'mcp' }, { file_diff: { path: '/tmp/a' } }, { pattern_key: 'ssh_config_write' }]) expect(read(delta)?.answers).toBeUndefined()
  expect(read({}, { version: '1.0.9' })?.answers).toBeUndefined()
  expect(read({}, { terminal: false })?.answers).toBeUndefined()
})

it('checks the saved turn again after subscribing for the press', async () => {
  const calls: string[] = []
  let attached = false
  const watcher = createWatcher({
    hermes: source.hermes,
    tell: () => {},
    call: async <T,>(method: string) => {
      calls.push(method)
      switch (method) {
        case 'profiles.list': return { profiles: [{ name: 'default' }] } as T
        case 'session.list': return { sessions: [{ id: 'c' }] } as T
        case 'session.active_list': return { sessions: [{ id: 'c', session_key: 'c', status: 'waiting' }] } as T
        case 'session.events.since': return { gatewayEvents: events, open_requests: [{ id: 'p', method: 'approval', params }] } as T
        case 'session.resume':
          attached = true
          return { session_id: 'c', prompts: [ask.payload] } as T
        case 'session.close': return {} as T
        default: throw Error(method)
      }
    },
    get: async <T,>(path: string) => {
      if (path === '/api/status') return { version: source.version } as T
      return attached ? null : turn as T
    },
  })
  const card = await watcher.selection('c')
  expect(card?.ask?.answers).toEqual(['once', 'deny'])
  expect(await watcher.answer('c', card!.ask!.key, 'once')).toBe('stale')
  expect(calls.slice(-3)).toEqual(['session.resume', 'session.events.since', 'session.close'])
  expect(calls).not.toContain('approval.respond')
})
