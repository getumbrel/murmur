// A phone offers both answers only for one complete, identified action.
import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { readOnlyApprovals } from './live-fixtures.ts'
import { liveAsk, oldestAsk, pageAsk } from './live.ts'

const source = { hermes: 'h', chat: 'c', version: '1.0.0' }
const choices = ['once', 'deny']
const ask = (params: Record<string, unknown>) => liveAsk('outer', 'approval', { request_id: 'inner', choices, ...params }, source)

const terminal = { pattern_key: 'delete in root path', pattern_keys: ['delete in root path'] }

it('names both ids, the turn, the source and the action', () => {
  const p = { ...terminal, command: 'rm -rf /tmp/demo', request_id: 'inner', choices }
  expect(ask(p)).toMatchObject({ words: p.command, answers: choices })
  const keys = [ask(p), ask({ ...p, request_id: 'other' }), ask({ ...p, execution_generation: 4 }),
    ask({ ...p, command: 'ls' }), liveAsk('outer', 'approval', p, { ...source, chat: 'b' }),
    liveAsk('outer', 'approval', p, { ...source, hermes: 'other' }), liveAsk('another', 'approval', p, source)]
  expect(new Set(keys.map((a) => a?.key)).size).toBe(keys.length)
  for (const pattern_key of ['ssh_config_write', 'protected_instruction_file']) {
    expect(ask({ pattern_key, command: '<write to /tmp/a>' })?.answers).toBeUndefined()
    expect(ask({ pattern_key, command: '<write>' })?.answers).toBeUndefined()
  }
  const first = ask({ command: 'ls' })!
  const second = ask(p)!
  expect(oldestAsk([first, second, second], (item) => item)).toBe(second)
  expect(oldestAsk([first], (item) => item)).toBe(first)
})

it('leaves questions, tool wording, missing choices and partial commands for the page', () => {
  for (const params of readOnlyApprovals)
    expect(ask(params)?.answers, JSON.stringify(params)).toBeUndefined()
  for (const command of ['<email_send> (plugin approval rule)', '<card_fill>'])
    for (const tool_name of [undefined, 'email_send'])
      expect(ask({ command, description: 'Send this email?', tool_name })).toEqual({ key: expect.any(String), words: 'Needs your OK' })
  expect(ask({ command: 'a'.repeat(141) })?.words).toHaveLength(140)
  expect(ask({ command: 'a'.repeat(138) + '🐦🐦' })?.words).toBe('a'.repeat(138) + '…')
  for (const method of ['clarify', 'vault.code', 'vault.save_login', 'secret'])
    expect(liveAsk('id', method, { choices }, source)?.answers).toBeUndefined()
})

it('says what a connected tool does, never what it was given to type', () => {
  const command = `MCP tool 'fill' on UNTRUSTED server 'chrome' wants to run. This tool is write-capable (no readOnlyHint=true annotation) and may modify external state.\n\nArguments:\n${JSON.stringify({ uid: '1_23', value: 'marigold kettle 42' }, null, 2)}`
  expect(ask({ command })).toEqual({ key: expect.any(String), words: 'Fill in Chrome' })
})

it('requires the dashboard terminal rule and a complete printable line', () => {
  const command = 'rm -rf /tmp/demo'
  for (const change of [{ gateway: true }, { pattern_key: 'new' }, { pattern_keys: undefined },
    { pattern_keys: ['delete in root path', 'mcp_elicitation'] }, { tool: 'external' }, { file_diff: { path: '/tmp/a' } }, { request_id: '\u200b' }])
    expect(ask({ ...terminal, command, ...change })?.answers).toBeUndefined()
  for (const suffix of ['?', '...', '…', 'é', '  a', '\u034f', '\ufe0f', '\u2800', '\u3164', '\ud800', ' [REDACTED]', ' ' + 'W'.repeat(41)])
    expect(ask({ ...terminal, command: command + suffix })?.answers).toBeUndefined()
  const full = 'rm -rf /x ' + 'W'.repeat(40) + ' ' + 'W'.repeat(39)
  expect(ask({ ...terminal, command: full })?.answers).toEqual(choices)
  expect(ask({ ...terminal, command: full + 'W' })?.answers).toBeUndefined()
})

it('hashes all the words and fields, independent of object order', () => {
  const command = 'a'.repeat(4000)
  const expected = createHash('sha256').update(JSON.stringify(['h', 'c', 'approval', 'outer',
    { choices, command, request_id: 'inner' }])).digest('base64url')
  expect(ask({ command })?.key).toBe(expected)
  for (const change of [{ command: command + 'x' }, { description: 'other' }, { kind: 'other' },
    { tool: 'other' }, { tool_name: 'other' }, { payment: { card: 'other' } }, { email: { to: ['other'] } },
    { pattern_keys: ['other'] }, { pattern_key: 'other' }, { choices: ['deny'] }])
    expect(ask({ command, ...change })?.key).not.toBe(expected)
  expect(ask({ payment: { card: 'a', site: 'b' } })?.key).toBe(ask({ payment: { site: 'b', card: 'a' } })?.key)
})

it('uses the full list on a call in the same order as the server', async () => {
  const params = { command: 'rm -rf /tmp/demo', request_id: 'r', choices }
  const local = (rule: string) => pageAsk('id', { ...params, pattern_key: rule, pattern_keys: [rule] }, source)
  const first = local('find -delete')
  const second = local('recursive delete')
  expect(oldestAsk([first, second], (item) => item)).toBe(first)
  const { terminalRules } = await import('./terminal-rules.ts')
  for (const rule of terminalRules(source.version)!)
    expect(local(rule), rule).toMatchObject({ priority: true })
  expect(second).not.toHaveProperty('answers')
  expect(liveAsk('id', 'approval', { ...params, ...terminal }, { hermes: 'h', chat: 'c' })?.answers).toBeUndefined()
})
