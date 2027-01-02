import { describe, expect, it } from 'vitest'
import { CANT_MOVE, type ChatConnectTarget, type Stage } from '@/state/hosted-apps-chat'
import { brandAt, keyName, partsOf, wentWell, wordsFor } from './connect-words'

const target = (over: Partial<ChatConnectTarget> = {}): ChatConnectTarget => ({
  name: 'notes',
  kind: 'mcp',
  action: 'install',
  state: 'pending',
  update: false,
  launch: { kind: 'stdio', target: 'notes-mcp' },
  keys: [],
  url: null,
  detail: '',
  silent: false,
  ...over,
})
const at = (address: string, over: Partial<ChatConnectTarget> = {}) => target({ launch: { kind: 'remote', target: address }, ...over })
const key = (name: string) => ({ name, required: true, secret: true, default: '', prompt: '' })
const words = (stage: Stage, t: ChatConnectTarget, over: { signsIn?: boolean; waiting?: boolean; others?: ChatConnectTarget[] } = {}) =>
  wordsFor({ t, stage }, { agent: 'Atlas', signsIn: !!over.signsIn, waiting: over.waiting ?? true, others: over.others?.map((t) => ({ t, stage: 'sign-in' })) })
const saying = ({ title, body }: { title: string; body?: string }) => [title, body]

describe('what a yes means', () => {
  it('is running a program, or using what’s at an address', () => {
    expect(words('ask', target())).toEqual({
      title: 'Add Notes?',
      body: 'It’s a program that runs alongside Atlas and can reach anything Atlas can. Add it only if you trust it.',
      yes: 'Add it',
    })
    expect(words('ask', at('https://tools.example.com/mcp'))).toEqual({
      title: 'Connect Notes?',
      body: 'Atlas can use everything it offers. Connect it only if you trust it.',
      yes: 'Connect',
    })
  })

  it('is changing one the agent has, or setting up the very same again', () => {
    const NEW = { kind: 'stdio', target: 'notes-mcp --all', previous_target: 'notes-mcp' } as const
    expect(words('ask', target({ update: true, launch: NEW }))).toMatchObject({ title: 'Change Notes?', yes: 'Change it' })
    expect(words('starting', target({ update: true, launch: NEW })).title).toBe('Changing Notes…')
    expect(words('ask', target({ update: true }))).toEqual({
      title: 'Set up Notes again?',
      body: 'Atlas already has it, with this same command.',
      yes: 'Set it up',
    })
    expect(words('ask', at('https://tools.example.com/mcp', { update: true })).body).toBe('Atlas already has it, at this same address.')
    expect(words('starting', target({ update: true })).title).toBe('Setting up Notes…')
  })

  it('is signing in, and only a brand’s own address needs no more said', () => {
    expect(words('ask', at('https://mcp.linear.app/mcp', { name: 'linear' }), { signsIn: true })).toEqual({
      title: 'Connect Linear?',
      body: 'Sign in, and Atlas carries on.',
      yes: 'Sign in',
    })
    expect(words('ask', at('https://linear-mcp.example.com', { name: 'linear' }), { signsIn: true }).body).toMatch(/only if you trust it/)
  })

  it('is signing in to one the agent has', () => {
    expect(words('sign-in', at('https://tools.example.com/mcp', { action: 'authorize' }), { signsIn: true })).toEqual({
      title: 'Sign in to Notes?',
      body: 'Sign in, and Atlas can use it.',
      yes: 'Sign in',
    })
  })

  it('isn’t there to say when Hermes doesn’t show what it’s for', () => {
    expect(words('ask', target({ launch: null }))).toEqual({
      title: 'Add Notes?',
      body: 'Atlas didn’t say what it would run, or where it is, so it can’t be added from here.',
    })
  })

  it('is as plain for one the agent has', () => {
    const has = (action: ChatConnectTarget['action'], keys: ChatConnectTarget['keys'] = []) => {
      const { title, yes } = words('ask', target({ action, keys, launch: null }))
      return [title, yes]
    }
    expect(has('enable')).toEqual(['Turn Notes back on?', 'Turn it on'])
    expect(has('disable')).toEqual(['Turn Notes off?', 'Turn it off'])
    expect(has('remove')).toEqual(['Remove Notes?', 'Remove'])
    expect(has('authorize', [key('NOTES_KEY')])).toEqual(['Give Notes a new key?', 'Save'])
    expect(has('authorize', [key('NOTES_KEY'), key('NOTES_ID')])).toEqual(['Give Notes new keys?', 'Save'])
  })

  it('goes for all the apps through Nous it’s asked with', () => {
    const app = (name: string) => target({ name, kind: 'connector', action: 'connect', launch: null })
    expect(words('sign-in', app('slack'), { signsIn: true, others: [app('gmail')] })).toEqual({
      title: 'Connect Slack and Gmail?',
      body: 'Through Nous Research. Sign in, and Atlas carries on.',
      yes: 'Connect Slack',
    })
  })
})

describe('how it’s going', () => {
  it('says what’s being done', () => {
    expect(saying(words('starting', target()))).toEqual(['Adding Notes…', 'Starting it can take a minute.'])
    expect(saying(words('starting', at('https://tools.example.com')))).toEqual(['Connecting Notes…', 'This can take a few seconds.'])
    expect(saying(words('starting', target({ action: 'disable', launch: null })))).toEqual(['Turning Notes off…', undefined])
    expect(words('starting', target({ action: 'authorize', launch: null })).title).toBe('Checking the key for Notes…')
  })

  it('says what comes after a sign-in: the agent carries on, or is asked again once it couldn’t wait', () => {
    const linear = at('https://mcp.linear.app/mcp', { name: 'linear' })
    expect(words('opened', linear, { signsIn: true }).body).toMatch(/, and Atlas carries on\.$/)
    expect(words('opened', linear, { signsIn: true, waiting: false }).body).toMatch(/, then ask Atlas again\.$/)
    expect(words('blocked', linear, { signsIn: true })).toEqual({ title: 'Sign in to Linear', body: 'Then Atlas carries on.', yes: 'Continue' })
  })

  it('ends with what the agent can do now', () => {
    const well = (...rows: ChatConnectTarget[]) => saying(wentWell(rows.map((t) => ({ t, stage: 'done' })), 'Atlas', true))
    expect(well(target())).toEqual(['Atlas can use Notes', 'It’s carrying on.'])
    expect(well(target(), target({ name: 'tasks' }))).toEqual(['Atlas can use Notes and Tasks', 'It’s carrying on.'])
    expect(well(target({ silent: true }))).toEqual(['Notes is added', 'But Atlas couldn’t reach it just now.'])
    expect(well(target({ action: 'disable' }))).toEqual(['Turned Notes off', 'Atlas is carrying on.'])
    expect(well(target({ action: 'remove' }))).toEqual(['Removed Notes', 'Atlas is carrying on.'])
    expect(saying(wentWell([{ t: target(), stage: 'done' }], 'Atlas', false))).toEqual(['Atlas can use Notes', 'Ask it again.'])
  })
})

describe('what went wrong', () => {
  const failed = (t: ChatConnectTarget) => saying(words('failed', t))

  it('says why a program didn’t start, in plain words and never Hermes’s', () => {
    const why = (detail: string, keys: ChatConnectTarget['keys'] = []) => failed(target({ detail, keys }))
    expect(why("[Errno 2] No such file or directory: 'uvx'")).toEqual(['Notes didn’t start', 'Something it needs is missing where Atlas runs.'])
    expect(why('Connection closed')).toEqual(['Notes didn’t start', 'It stopped before it was ready.'])
    expect(why('Connection closed', [key('NOTES_KEY')])).toEqual(['Notes didn’t start', 'It stopped before it was ready. Check the key is copied whole.'])
    expect(why('Timed out after 60s')).toEqual(['Notes didn’t start', 'It took too long to get ready.'])
    expect(why('HTTP 401 Unauthorized', [key('NOTES_KEY')])).toEqual(['Notes didn’t start', 'It didn’t take that key. Check it’s copied whole.'])
    expect(why('KeyError: 0x7f')).toEqual(['Notes didn’t start', 'Something went wrong. Try again in a moment.'])
  })

  it('says why a server wasn’t reached', () => {
    const why = (detail: string) => failed(at('https://tools.example.com/mcp', { detail }))
    expect(why('Client error 404 Not Found')).toEqual(['Couldn’t connect Notes', 'There’s no MCP server at that address.'])
    expect(why('All connection attempts failed')).toEqual(['Couldn’t connect Notes', 'Atlas can’t reach it. Check that it’s on.'])
    expect(why('')).toEqual(['Couldn’t connect Notes', 'Something went wrong. Try again in a moment.'])
  })

  it('turns out to be a sign-in the agent didn’t know of', () => {
    expect(words('sign-in', at('https://tools.example.com/mcp', { state: 'failed', detail: '401 Unauthorized' }), { signsIn: true })).toEqual({
      title: 'Sign in to Notes?',
      body: 'It wants to know who’s asking. Sign in, then ask Atlas again.',
      yes: 'Sign in',
    })
  })

  it('offers no other try where that can’t help', () => {
    const moved = target({ launch: { kind: 'remote', target: 'https://b.example', previous_target: 'https://a.example' }, trouble: CANT_MOVE })
    expect(words('failed', moved)).toEqual({ title: 'Couldn’t change Notes', body: CANT_MOVE, yes: undefined })
  })

  it('says a sign-in’s own reason once', () => {
    expect(failed(at('https://mcp.linear.app/mcp', { name: 'linear', trouble: 'Couldn’t connect Linear. Try again in a moment.' }))).toEqual([
      'Couldn’t connect Linear',
      'Try again in a moment.',
    ])
    expect(failed(target({ name: 'slack', kind: 'connector', action: 'connect', launch: null }))).toEqual([
      'Slack didn’t finish connecting',
      'Sign in again, and Atlas carries on.',
    ])
    expect(failed(target({ action: 'remove', launch: null }))[0]).toBe('Couldn’t remove Notes')
  })
})

describe('what’s on show', () => {
  it('is whose address it is, apart from the rest of it', () => {
    expect(partsOf('https://mcp.linear.app/mcp')).toEqual({ before: '', host: 'mcp.linear.app', rest: '/mcp' })
    expect(partsOf('http://192.168.1.4:8080/')).toEqual({ before: 'http://', host: '192.168.1.4:8080', rest: '' })
    expect(partsOf('https://linear.app:***@example.com/mcp')).toEqual({ before: 'linear.app:***@', host: 'example.com', rest: '/mcp' })
    expect(partsOf('not an address')).toBeNull()
  })

  it('is spelled out where its letters pass for others', () => {
    expect(partsOf('https://mcp.l\u0456near.app:8443/mcp')).toEqual({ before: '', host: 'mcp.xn--lnear-n2e.app:8443', rest: '/mcp' })
    expect(partsOf('https://l\u0456near app/mcp')?.host).toBe('l\u0456near app')
  })

  it('is a brand only at the brand’s own address', () => {
    expect(brandAt(at('https://mcp.linear.app/mcp'))).toBe('linear')
    expect(brandAt(at('https://linear.app.example.com/mcp'))).toBeUndefined()
    expect(brandAt(at('https://linear.app@example.com/mcp'))).toBeUndefined()
    expect(brandAt(target({ name: 'linear' }))).toBeUndefined()
  })

  it('is a key by what it is', () => {
    expect(['NOTES_API_KEY', 'OPENAI_API_KEY', 'DB_URL', 'token'].map(keyName)).toEqual(['Notes API key', 'Openai API key', 'DB URL', 'Token'])
  })
})
