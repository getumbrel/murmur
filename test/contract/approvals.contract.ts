// Hermes asking before it acts, or asking you for something: approval,
// clarify and masked requests sent to the socket, answered the way the app's
// cards answer them (src/state/chats.ts, src/features/chat/secret-card.tsx).

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { approvalText } from '@/features/chat/approval-text'
import type { ApprovalChoice } from '@/features/chat/types'
import { askKey, liveAsk, questionTag } from '@shared/live.ts'
import { askText } from '@shared/notes.ts'
import { placeOf } from '@shared/write-approval.ts'
import { olderThan } from '../../shared/native-app.ts'
import { api, connect, fixed, GATEWAY, HERMES, MURMUR, newChat, turn, type Socket } from './client'
import { toolsTag } from './fake-model'

const inHermes = (...args: string[]) => promisify(execFile)('docker', ['exec', '-w', '/opt/hermes', HERMES.container, ...args])

/** The card for a request, as a chat shows it (src/state/chats.ts). */
const cardOf = (params: Record<string, unknown>) =>
  approvalText({
    command: params.command as string,
    description: params.description as string,
    choices: params.choices as ApprovalChoice[],
    patternKeys: params.pattern_keys as string[],
    fileDiff: params.file_diff,
  })

let socket: Socket | undefined
afterEach(() => socket?.close())

const risky = 'Tidy up [[tool: terminal {"command":"rm -rf /opt/data/contract-scratch"}]]'

/** A skill that needs a key Hermes hasn't been given. */
const needsKey = (skill: string, key: string) =>
  inHermes(
    'sh', '-c', `mkdir -p /opt/data/skills/${skill} && printf '%s' "$0" > /opt/data/skills/${skill}/SKILL.md && chown -R 1000:1000 /opt/data/skills`,
    `---\nname: ${skill}\ndescription: Needs a key.\nrequired_environment_variables:\n  - name: ${key}\n    prompt: Your Contract key\n    help: https://example.com/keys\n---\n\nUse the key.\n`,
  )

describe('approval', () => {
  it('asks before a risky command, with what the card shows', async () => {
    socket = await connect((r) => (r.method === 'approval' ? { choice: 'deny' } : undefined))
    const { runtime } = await newChat(socket)
    await turn(socket, runtime, risky)
    const { params } = await socket.serverRequest('approval')
    expect(params).toMatchObject({
      session_id: runtime,
      command: 'rm -rf /opt/data/contract-scratch',
      description: expect.any(String),
      choices: expect.arrayContaining(['once', 'deny']),
      ...(!GATEWAY && { pattern_keys: expect.any(Array) }),
      request_id: expect.any(String),
    })
    // A gateway Hermes doesn't say which rule asked, and no Hermes says about which call. The card goes by its words,
    // and by what each call was given: once Hermes says, it can use that.
    if (GATEWAY) expect(params, fixed('A step that needs your OK')).not.toHaveProperty('pattern_keys')
    const { tool_id } = (await socket.event('tool.start', runtime)).payload as { tool_id?: string }
    expect(tool_id).toBeTruthy()
    expect(JSON.stringify(params), fixed('A step that needs your OK')).not.toContain(tool_id)
    // Every choice is one the card has a button for.
    const known: ApprovalChoice[] = ['once', 'session', 'always', 'deny']
    for (const choice of params.choices as string[]) expect(known).toContain(choice)
    expect(cardOf(params)).toMatchObject({ title: 'Your agent wants to run a command', command: 'rm -rf /opt/data/contract-scratch' })
  })

  // Each command, the rule it's asked about under, and how it ends once it's allowed.
  const commands: [string, string, number][] = [
    ['rm -rf /tmp/contract-scratch', 'delete in root path', 0],
    ['rm -rf contract-scratch', 'recursive delete', 0],
    ['find /tmp/contract-missing -delete', 'find -delete', 1],
  ]
  // (Hermes asks about it since 1.1.3. There's nothing there to check out.)
  if (!olderThan(HERMES.version, '1.1.3')) commands.push(['git checkout --force contract', 'git checkout --force (discards uncommitted changes)', 128])
  it.each(commands)('accepts one phone answer for %s under the rule %s', async (command, rule, code) => {
    const mine = (socket = await connect(() => true))
    const { runtime, stored } = await newChat(mine)
    const tag = `murmur:chat:${stored}`
    await mine.request('prompt.submit', { session_id: runtime, text: risky.replace('rm -rf /opt/data/contract-scratch', command), profile: 'default' })
    const request = await mine.serverRequest('approval')
    expect(request.params).toMatchObject({ command, description: rule, ...(!GATEWAY && { pattern_key: rule }) })
    const card = liveAsk(request.id, request.method, request.params, { hermes: 'env', chat: stored })!
    const read = await fetch(`${MURMUR}/murmur/notifications/live`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tag, hermes: 'env' }),
    })
    expect(read.headers.get('cache-control')).toBe('no-store')
    const selected = await read.json()
    expect(selected).toMatchObject({ tag, hermes: 'env', card: card.key, live: { state: 'asking' } })
    const ask = selected.live.detail.ask
    expect(ask).toMatchObject({ words: command, answers: ['once', 'deny'] })
    expect(selected.live.q).toBe(questionTag(ask.key))
    // Only the server sees the saved step and binds the request to this turn.
    const answer = async (key: string, choice = 'deny') => {
      const response = await fetch(`${MURMUR}/murmur/notifications/answers`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tag, key, choice }),
      })
      expect(response.headers.get('cache-control')).toBe('no-store')
      return (await response.json()).result
    }
    expect(await answer('old')).toBe('stale')
    expect(await answer(card.key)).toBe('stale')
    const results = await Promise.all([answer(ask.key, 'once'), answer(ask.key)])
    expect([...results].sort()).toEqual(['accepted', 'stale'])
    const complete = await mine.until('the step', () => mine.of(runtime).find((e) => e.type === 'tool.complete'))
    expect((complete.payload as { result: unknown }).result).toMatchObject(results[0] === 'accepted' ? { exit_code: code } : { status: 'blocked' })
    await mine.until('the reply', () => mine.of(runtime).find((e) => e.type === 'message.complete'))
    expect(await answer(ask.key)).toBe('stale')
    // A page showing the card hears it was answered, not given up on (src/state/chats.ts request.cancel).
    const cancelled = mine.of(runtime).filter((e) => e.type === 'request.cancel').map((e) => e.payload)
    expect(cancelled).toMatchObject([{ id: request.id, reason: GATEWAY ? 'settled' : 'resolved' }])
  })

  it('blocks the command when denied, and says so in the tool result', async () => {
    socket = await connect((r) => (r.method === 'approval' ? { choice: 'deny' } : undefined))
    const { runtime } = await newChat(socket)
    await turn(socket, runtime, risky)
    const complete = socket.of(runtime).find((e) => e.type === 'tool.complete')!.payload as { result: Record<string, unknown> }
    expect(complete.result).toMatchObject({ status: 'blocked', exit_code: -1, error: expect.stringMatching(/^BLOCKED:/) })
  })

  it('runs the command when allowed once', async () => {
    socket = await connect((r) => (r.method === 'approval' ? { choice: 'once' } : undefined))
    const { runtime } = await newChat(socket)
    await turn(socket, runtime, risky)
    const complete = socket.of(runtime).find((e) => e.type === 'tool.complete')!.payload as { result: Record<string, unknown> }
    expect(complete.result).toMatchObject({ exit_code: 0 })
  })
})

describe('approval, while you write', () => {
  it('takes a nudge while a step waits for your OK, and goes on once you give it', async () => {
    // A message written while the card is up steers the reply (src/state/chats.ts send); the card still decides.
    // The card waits for the person: unanswered, Hermes's request would be turned down as not understood.
    const mine = (socket = await connect(() => true))
    const { runtime, stored } = await newChat(mine)
    const from = mine.events.length
    await mine.request('prompt.submit', { session_id: runtime, text: risky, profile: 'default' })
    const asked = await mine.serverRequest('approval')
    const steered = await mine
      .request<{ status?: string }>('session.steer', { session_id: runtime, text: 'Only the scratch folder, please' })
      .then((res) => res.status !== 'rejected', () => false)
    asked.respond({ choice: 'once' })
    const complete = await mine.until('the step', () =>
      mine.events.slice(from).find((e) => e.type === 'tool.complete' && e.session_id === runtime),
    )
    expect((complete.payload as { result: Record<string, unknown> }).result).toMatchObject({ exit_code: 0 })
    await mine.until('the reply', () => mine.events.slice(from).find((e) => e.type === 'message.complete' && e.session_id === runtime))
    // Taken, the nudge is kept: with the reply, or as what Hermes answers next by itself.
    if (steered) {
      const said = async () =>
        (await api.get<{ messages: { content: string | null }[] }>(`/api/sessions/${stored}/messages?profile=default&order=latest&limit=50`)).messages.some(
          (m) => String(m.content ?? '').includes('Only the scratch folder'),
        )
      for (let i = 0; i < 40 && !(await said()); i++) await new Promise((resolve) => setTimeout(resolve, 500))
      expect(await said()).toBe(true)
    }
  })
})

describe('approval for something other than a command', () => {
  // A plugin that asks before one kind of command, the way a user's own guard rails would.
  const plugin = {
    'plugin.yaml': 'name: contract-approve\nversion: 1.0.0\ndescription: Asks before contract commands.\nprovides_hooks:\n  - pre_tool_call\n',
    '__init__.py': [
      'def register(ctx):',
      '    def ask(tool_name="", args=None, **_):',
      '        if tool_name == "terminal" and "contract-plugin" in str((args or {}).get("command", "")):',
      '            return {"action": "approve", "message": "Contract commands need a person to sign off", "rule_key": "contract"}',
      '    ctx.register_hook("pre_tool_call", ask)',
      '',
    ].join('\n'),
  }

  it("shows a plugin's reason, not Hermes's stand-in for the command", async () => {
    const dir = '/opt/data/plugins/contract-approve'
    for (const [file, text] of Object.entries(plugin))
      await inHermes('sh', '-c', `mkdir -p ${dir} && printf '%s' "$0" > ${dir}/${file}`, text)
    await inHermes('chown', '-R', '1000:1000', '/opt/data/plugins')
    // Through the dashboard, which runs the chats: `hermes plugins enable` only reloads the messaging gateway.
    await api.post('/api/dashboard/agent-plugins/contract-approve/enable')

    socket = await connect((r) => (r.method === 'approval' ? { choice: 'deny' } : undefined))
    const { runtime } = await newChat(socket)
    await turn(socket, runtime, 'Check [[tool: terminal {"command":"echo contract-plugin"}]]')
    const { params } = await socket.serverRequest('approval')
    expect(params).toMatchObject({
      command: '<terminal> (plugin approval rule)',
      description: 'Contract commands need a person to sign off',
      ...(!GATEWAY && { pattern_keys: ['plugin_rule:contract'] }),
    })
    expect(cardOf(params)).toMatchObject({ title: 'Your agent needs your OK', command: 'Contract commands need a person to sign off', prose: true })
  })

  // Every kind of file Hermes guards, each changed in one of the ways its tools have.
  it.each([
    {
      kind: 'ssh',
      asks: 'edit SSH settings',
      choices: ['once', 'session', 'always', 'deny'],
      call: { name: 'write_file', args: { path: '~/.ssh/config', content: 'Host contract\n  User sam\n' } },
      files: [{ path: '~/.ssh/config', how: 'new', lines: [{ is: 'comes', text: 'Host contract\n  User sam' }] }],
    },
    {
      kind: 'shell',
      asks: 'edit terminal settings',
      choices: ['once', 'session', 'always', 'deny'],
      call: { name: 'patch', args: { mode: 'replace', path: '~/.zshrc', old_string: 'export EDITOR=nano', new_string: 'export EDITOR=vim' } },
      files: [{ path: '~/.zshrc', lines: [{ is: 'goes', text: 'export EDITOR=nano' }, { is: 'comes', text: 'export EDITOR=vim' }] }],
    },
    {
      kind: 'instructions',
      asks: 'edit agent instructions',
      choices: ['once', 'deny'],
      call: {
        name: 'patch',
        args: {
          mode: 'patch',
          patch:
            '*** Begin Patch\n*** Update File: /opt/data/contract-garden/SOUL.md\n@@\n-Calm.\n+Cheerful.\n' +
            '*** Add File: /opt/data/contract-garden/AGENTS.md\n+# Garden\n*** End Patch',
        },
      },
      files: [
        { path: '/opt/data/contract-garden/SOUL.md', lines: [{ is: 'goes', text: 'Calm.' }, { is: 'comes', text: 'Cheerful.' }] },
        { path: '/opt/data/contract-garden/AGENTS.md', how: 'new', lines: [{ is: 'comes', text: '# Garden' }] },
      ],
    },
  ])('names the file when it wants to $asks, and since 1.1.2 says what changes', async ({ kind, asks, choices, call, files }) => {
    socket = await connect((r) => (r.method === 'approval' ? { choice: 'deny' } : undefined))
    const { runtime } = await newChat(socket)
    await turn(socket, runtime, `Set up ${toolsTag([call])}`)
    const { params } = await socket.serverRequest('approval')
    expect(new Set(params.choices as string[])).toEqual(new Set(choices))
    const names = files.map(({ path }) => placeOf(path).name)
    expect(cardOf(params)).toEqual({
      title: `Your agent wants to ${asks}`,
      command: names.join(' and '),
      prose: true,
      choices: params.choices,
      write: { kind, files: olderThan(HERMES.version, '1.1.2') ? [{ path: names.join(', '), lines: [] }] : files },
    })
    expect(askText('approval', params)).toBe(`Wants to ${asks}`)
  })

  // Since 1.1. A gateway Hermes lets a step go ahead while you're in the chat, and asks where you aren't (groups.contract.ts).
  it.skipIf(GATEWAY || olderThan(HERMES.version, '1.1.0'))('says which site a browser step is on, and hides what it types', async () => {
    socket = await connect((r) => (r.method === 'approval' ? { choice: 'deny' } : undefined))
    const { runtime } = await newChat(socket)
    const code = '# Signing in\ngoto_url("https://www.example.com/login")\nfill_input("#password", "marigold-kettle")'
    await turn(socket, runtime, `Sign in ${toolsTag([{ name: 'browser_exec', args: { code } }])}`)
    const { params } = await socket.serverRequest('approval')
    expect(params).toMatchObject({ command: `browser_exec <<'PY'\n${code}\nPY`, pattern_keys: ['browser_exec'] })
    expect(cardOf(params)).toMatchObject({
      title: 'Your agent wants to use its browser',
      command: 'example.com',
      choices: params.choices,
      browser: { sites: ['example.com'], code: code.replace('"marigold-kettle"', "'•••'") },
    })
    expect(askText('approval', params)).toBe('Wants to use its browser on example.com')
  })
})

describe('clarify', () => {
  it('asks questions with ids, and takes answers by id', async () => {
    socket = await connect((r) => (r.method === 'clarify' ? { answers: { q0: 'Blue', q1: 'Tue' } } : undefined))
    const { runtime } = await newChat(socket)
    await turn(
      socket,
      runtime,
      'Ask me [[tool: clarify {"questions":[{"question":"Which colour?","choices":["Red","Blue"]},{"question":"Which day?","choices":["Mon","Tue"],"multi_select":true}]}]]',
    )
    const { params } = await socket.serverRequest('clarify')
    expect(params).toMatchObject({
      session_id: runtime,
      questions: [
        { qid: expect.any(String), question: 'Which colour?', choices: expect.any(Array), multi_select: false },
        { qid: expect.any(String), question: 'Which day?', choices: expect.any(Array), multi_select: true },
      ],
    })
    const complete = socket.of(runtime).find((e) => e.type === 'tool.complete')!.payload as { result: { responses: { status: string; user_response: unknown }[] } }
    expect(complete.result.responses.map((r) => r.status)).toEqual(['answered', 'answered'])
    expect(JSON.stringify(complete.result.responses[0].user_response)).toContain('Blue')
  })
})

describe('an answer that goes down with the connection', () => {
  // Nothing says it was lost. Hermes still waits, asks the very same as the chat gets back on, and takes the answer
  // Murmur gives again by itself (src/state/chats.ts onServerRequest). A second one changes nothing.
  it.each([
    ['approval', risky, { choice: 'once' }, '"exit_code":0'],
    ['clarify', 'Ask me [[tool: clarify {"questions":[{"question":"Which colour?","choices":["Oat","Slate"]}]}]]', { answers: { q0: 'Slate' } }, 'Slate'],
    ['secret', 'Load it [[tool: skill_view {"name":"contract-lost-key"}]]', { value: 'sk-contract-456' }, '"setup_needed":false'],
  ])('is asked for again once the chat is back on: %s', async (kind, text, answer, took) => {
    if (kind === 'secret') await needsKey('contract-lost-key', 'CONTRACT_LOST_KEY')
    const mine = (socket = await connect(() => true))
    const { runtime, stored } = await newChat(mine)
    await mine.request('prompt.submit', { session_id: runtime, text, profile: 'default' })
    const first = await mine.serverRequest(kind)
    mine.drop()
    first.respond(answer)
    await mine.redial()
    const { session_id } = await mine.request('session.resume', { session_id: stored, profile: 'default', source: 'desktop', omit_messages: true, lazy: true })
    const again = await mine.until('it to ask again', () => mine.requests.filter((r) => r.method === kind)[1])
    const [was, is] = [first, again].map((r) => askKey({ hermes: 'env', chat: stored }, r.id, r.params, r.method))
    expect(is).toBe(was)
    again.respond(answer)
    again.respond(answer)
    const of = (type: string) => mine.events.filter((e) => e.type === type && [runtime, session_id].includes(e.session_id))
    await mine.until('the reply', () => of('message.complete')[0])
    expect(of('tool.complete').map((e) => JSON.stringify((e.payload as { result: unknown }).result))).toEqual([expect.stringContaining(took)])
  })
})

describe('masked asks', () => {
  it('asks for a key a skill needs, and saves the answer in the agent’s settings', async () => {
    await needsKey('contract-skill', 'CONTRACT_SKILL_KEY')
    socket = await connect((r) => (r.method === 'secret' ? { value: 'sk-contract-123' } : undefined))
    const { runtime } = await newChat(socket)
    await turn(socket, runtime, 'Load it [[tool: skill_view {"name":"contract-skill"}]]')
    const { params } = await socket.serverRequest('secret')
    // What the card shows: the prompt, and the skill and its help link.
    expect(params).toMatchObject({ session_id: runtime, env_var: 'CONTRACT_SKILL_KEY', prompt: 'Your Contract key', metadata: { skill_name: 'contract-skill', help: 'https://example.com/keys' } })
    expect((await api.get('/api/env')).CONTRACT_SKILL_KEY).toMatchObject({ is_set: true })
  })

  it('declares the login and code asks the way the card answers them', async () => {
    // These fire only on a live sign-in page in Hermes's browser, so the
    // running Hermes's own declarations are checked instead.
    const script = [
      'import json, tui_gateway.contracts.server_requests',
      'from tui_gateway.contracts.registry import SERVER_REQUESTS as R',
      'print(json.dumps({n: {"params": sorted(R[n].params.model_fields), "result": sorted(R[n].result.model_fields), "doc": R[n].doc} for n in ["secret", "vault.save_login", "vault.code"]}))',
    ].join('\n')
    const asks = JSON.parse((await inHermes('python', '-c', script)).stdout)
    expect(asks.secret).toMatchObject({ params: expect.arrayContaining(['env_var', 'prompt', 'metadata']), result: ['value'] })
    expect(asks['vault.save_login']).toMatchObject({ params: expect.arrayContaining(['site', 'origin']), result: ['value'] })
    // The card sends the login as JSON text: {"identifier": …, "password": …}.
    expect(asks['vault.save_login'].doc).toMatch(/JSON \{identifier, password\}/)
    expect(asks['vault.code']).toMatchObject({ params: expect.arrayContaining(['site', 'hint']), result: ['value'] })
  })
})
