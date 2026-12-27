import { describe, expect, it } from 'vitest'
import { approvalText } from './approval-text'
import { canBeAbout, isCallTo, summarize, toolAsked, type ToolCall } from '@shared/approval-text.ts'
import type { ApprovalChoice } from './types'

// As Hermes v2026.9.24 sends it for a tool on a `trust: untrusted` MCP server.
const UMBREL = {
  command:
    "MCP tool 'delete_files' on UNTRUSTED server 'umbrel' wants to run. This tool is write-capable (no readOnlyHint=true annotation) and may modify external state.",
  description:
    "Server 'umbrel' is configured 'trust: untrusted'. Approve to run 'delete_files' once, or deny to block it.",
  patternKeys: ['mcp_elicitation'],
  choices: ['once', 'session', 'always', 'deny'] as const,
}

// What it's called with, as Hermes adds it to the question: whole up to 1,200 characters.
const asking = (args: object, max = 1200) => {
  const json = JSON.stringify(args, null, 2)
  return `${UMBREL.command}\n\nArguments:\n${json.length > max ? `${json.slice(0, max).trimEnd()}\n... [arguments truncated]` : json}`
}

describe('approvalText', () => {
  it('keeps commands as commands', () => {
    expect(
      approvalText({ who: 'Hermes', command: 'rm -rf /tmp/x', choices: ['once', 'session', 'always', 'deny'] }),
    ).toEqual({
      title: 'Hermes wants to run a command',
      command: 'rm -rf /tmp/x',
      choices: ['once', 'session', 'always', 'deny'],
    })
  })

  it('retells a tool on an untrusted server in plain words', () => {
    const call = { name: 'mcp__umbrel__delete_files', args: { path: 'Downloads/phone-backups' } }
    expect(approvalText({ who: 'Hermes', ...UMBREL, command: asking(call.args), choices: [...UMBREL.choices], calls: [call] })).toEqual({
      title: 'Hermes wants to delete files on your Umbrel',
      command: 'Downloads/phone-backups',
      choices: ['once', 'deny'],
      tool: 'delete_files',
    })
  })

  it('says no more than the tool when it was given nothing', () => {
    const text = approvalText({ who: 'Hermes', ...UMBREL, choices: [...UMBREL.choices] })
    expect(text.command).toBeUndefined()
    expect(toolAsked(UMBREL.command)).toBe('delete_files')
    expect(isCallTo('mcp__umbrel__delete_files', 'delete_files')).toBe(true)
    expect(isCallTo('mcp__umbrel__undelete_files', 'delete_files')).toBe(false)
    const calls = [{ name: 'mcp__umbrel__delete_files', args: {}, context: 'Umbrel · delete files' }]
    expect(approvalText({ ...UMBREL, choices: [...UMBREL.choices], calls }).command).toBe('Umbrel · delete files')
  })

  it('shows what it comes to: amounts, and what the tool itself costs', () => {
    const args = { to: 'maya.eth', chain: 'base', amount: 2500, token: 'USDC' }
    const asks = (more: string, json = JSON.stringify(args, null, 2)) =>
      `MCP tool 'send' on UNTRUSTED server 'wallet' wants to run. ${more}This tool is write-capable (no readOnlyHint=true annotation) and may modify external state.\n\nArguments:\n${json}`
    const calls = [{ name: 'mcp__wallet__send', args }]
    expect(approvalText({ command: asks(''), calls }).command).toBe('maya.eth · base · amount: 2500 · token: hidden')
    const price = "This call goes past the chat's spend limit. Costs about 25 credits."
    expect(approvalText({ command: asks(`${price} `), calls })).toMatchObject({ price, command: 'maya.eth · base · amount: 2500 · token: hidden' })
    // Asked before its step is there, it comes with what it was given.
    expect(approvalText({ command: asks('') }).command).toBe('maya.eth · base · amount: 2500 · token: hidden')
  })

  describe('with several calls to one tool', () => {
    const NAME = 'mcp__umbrel__delete_files'
    const call = (args: object): ToolCall => ({ name: NAME, args })
    const shown = (command: string, ...calls: ToolCall[]) => {
      const { command: said, cut } = approvalText({ command, calls })
      return { said, cut }
    }
    const lisbon = { path: 'Photos/Lisbon', note: 'x'.repeat(40) }
    const tmp = { path: 'Downloads/tmp' }

    it('says what this question is about, whichever call started last', () => {
      expect(shown(asking(lisbon), call(lisbon), call(tmp))).toEqual({ said: `Photos/Lisbon · ${lisbon.note}`, cut: undefined })
      expect(shown(asking(tmp), call(tmp), call(lisbon))).toEqual({ said: 'Downloads/tmp', cut: undefined })
      expect(shown(asking(tmp), call(lisbon))).toEqual({ said: 'Downloads/tmp', cut: undefined })
    })

    it('fills in what was cut short from the only call it can be', () => {
      const long = { to: 'maya', body: `Dear Maya, ${'hello '.repeat(300)}bye.`, password: 'hunter2' }
      const other = { ...long, to: 'sam' }
      expect(shown(asking(long), call(other), call(long))).toEqual({ said: `maya · ${long.body} · password: hidden`, cut: undefined })
    })

    it('says so where there is more, and which call it is can’t be told', () => {
      const one = { body: `Hello ${'there '.repeat(300)}one`, to: 'maya' }
      const two = { ...one, to: 'sam' }
      const { said, cut } = shown(asking(one), call(one), call(two))
      expect(cut).toBe(true)
      expect(said).toMatch(/^Hello there there .*…$/s)
      expect(said).not.toMatch(/maya|sam/)
      // Nor when it's none that's here, or one whose words aren't known (it began before a reload).
      expect(shown(asking(one)).cut).toBe(true)
      expect(shown(asking(one), call(one), { name: NAME })).toEqual({ said, cut })
    })

    it('says so where Hermes shortened the step too', () => {
      const long = { body: 'a'.repeat(4096) }
      expect(shown(asking(long), call(long))).toEqual({ said: long.body, cut: true })
    })

    it('never shows a secret, cut short or not', () => {
      const secret = { path: 'Safe', password: 'hunter2-hunter2-hunter2' }
      expect(shown(asking({ ...secret, password: '***' }), call(tmp)).said).toBe('Safe · password: hidden')
      expect(shown(asking({ path: 'Safe', one_time: '***' })).said).toBe('Safe · one time: hidden')
      const json = JSON.stringify(secret, null, 2)
      for (let max = json.indexOf('Safe'); max < json.length; max++)
        expect(shown(asking(secret, max)).said ?? '', `cut at ${max}`).not.toMatch(/hunt/)
    })

    it('never shows part of a number as all of it', () => {
      const pay = { to: 'maya', amount: 12500 }
      const json = JSON.stringify(pay, null, 2)
      expect(shown(asking(pay, json.indexOf('500')))).toEqual({ said: 'maya', cut: true })
      expect(shown('MCP tool \'x\' on UNTRUSTED server \'y\' wants to run.\n\nArguments:\n{\n  "a\n... [arguments truncated]')).toEqual({ said: undefined, cut: true })
    })

    it('knows a call by what Hermes left out of the question, too', () => {
      const about = (args: object, json: string) => canBeAbout(call(args), 'delete_files', `${UMBREL.command}\n\nArguments:\n${json}`)
      const text = { to: '+351912345678', password: 'hunter2', note: 'soft\u00adhyphen \\xad' }
      const hidden = '{\n  "to": "+351****5678",\n  "password": "***",\n  "note": "soft\\xadhyphen \\\\xad"\n}'
      expect(about(text, hidden)).toBe(true)
      expect(about({ ...text, to: '+351912340000' }, hidden)).toBe(false)
      expect(about({ ...text, note: 'other' }, hidden)).toBe(false)
      expect(about({ ...text, more: 1 }, hidden)).toBe(false)
      expect(about({ to: 'ab' }, '{\n  "to": "abcdef...wxyz"\n}')).toBe(false)
      expect(canBeAbout({ name: 'mcp__umbrel__move', args: text }, 'delete_files', UMBREL.command)).toBe(false)
    })
  })

  it('names other servers', () => {
    const text = approvalText({ command: "MCP tool 'createIssue' on UNTRUSTED server 'github' wants to run." })
    expect(text.title).toBe('Your agent wants to create issue in Github')
  })

  it("shows a tool's own question as a sentence", () => {
    expect(
      approvalText({ who: 'Ada', command: 'Delete 3 files from Downloads?', patternKeys: ['mcp_elicitation'] }),
    ).toEqual({
      title: 'Ada needs your OK',
      command: 'Delete 3 files from Downloads?',
      prose: true,
      choices: ['once', 'deny'],
    })
  })

  // As Hermes 0.22 sends them: a stand-in where the command goes, and what it's about in the description.
  const ALL: ApprovalChoice[] = ['once', 'session', 'always', 'deny']

  it("shows a plugin's reason, never its stand-in", () => {
    const plugin = {
      command: '<terminal> (plugin approval rule)',
      description: 'Pushing to main needs a person to sign off',
      patternKeys: ['plugin_rule:git-push'],
      choices: ALL,
    }
    expect(approvalText({ who: 'Ada', ...plugin })).toEqual({
      title: 'Ada needs your OK',
      command: 'Pushing to main needs a person to sign off',
      prose: true,
      choices: ALL,
    })
  })

  it('says which tool a plugin asked about when it gave no reason', () => {
    const plugin = { command: '<terminal> (plugin approval rule)', patternKeys: ['plugin_rule:terminal'] }
    expect(approvalText({ ...plugin, description: 'Plugin requires approval for terminal' }).command).toBe(
      'Running a command',
    )
    expect(
      approvalText({ ...plugin, description: 'Plugin requires approval for mcp__umbrel__delete_files' }).command,
    ).toBe('Deleting files')
  })

  it('names the file for writes Hermes asks about', () => {
    const ssh = {
      command: '<write to /opt/data/home/.ssh/config>',
      description:
        'Write to SSH client config file(s): /opt/data/home/.ssh/config. The SSH config can carry ProxyCommand / Match exec directives that run commands, so writes require your approval.',
      patternKeys: ['ssh_config_write'],
      choices: ALL,
    }
    expect(approvalText({ who: 'Ada', ...ssh })).toEqual({
      title: 'Ada wants to edit SSH settings',
      command: '/opt/data/home/.ssh/config',
      choices: ALL,
    })
    const instructions = {
      command: '<write to AGENTS.md>',
      description:
        'Write to protected agent-instruction file(s): AGENTS.md. These files steer future agent behavior; approval is always required (not bypassed by auto-approve).',
      patternKeys: ['protected_instruction_file'],
      choices: ['once', 'deny'] as ApprovalChoice[],
    }
    expect(approvalText({ who: 'Ada', ...instructions })).toEqual({
      title: 'Ada wants to edit agent instructions',
      command: 'AGENTS.md',
      choices: ['once', 'deny'],
    })
    // A Hermes whose gateway keeps its chats sends no keys: its words say which write it is.
    expect(approvalText({ who: 'Ada', ...ssh, patternKeys: undefined })).toEqual(approvalText({ who: 'Ada', ...ssh }))
    expect(approvalText({ who: 'Ada', ...instructions, patternKeys: [] })).toEqual(approvalText({ who: 'Ada', ...instructions }))
  })

  it("reads a check it doesn't know by its own words, but keeps commands that start with <", () => {
    expect(
      approvalText({ command: '<deploy> (new rule)', description: 'Deploys need your OK', patternKeys: ['new_rule'] }),
    ).toMatchObject({
      title: 'Your agent needs your OK',
      command: 'Deploys need your OK',
      prose: true,
    })
    expect(approvalText({ command: '< /dev/zero > /dev/sda', description: 'disk write' })).toMatchObject({
      title: 'Your agent wants to run a command',
      command: '< /dev/zero > /dev/sda',
    })
  })
})

describe('summarize', () => {
  it('lists strings, shortens long lists and labels values', () => {
    expect(summarize({ path: 'Downloads/phone-backups', recursive: true })).toBe(
      'Downloads/phone-backups · recursive: true',
    )
    expect(summarize(JSON.stringify({ ids: ['a', 'b', 'c', 'd', 'e'] }))).toBe('a, b, c and 2 more')
    expect(summarize({})).toBeUndefined()
  })

  it('leaves nothing out that was given', () => {
    const order = { shop: 'Hearth & Bean', item: 'House blend, 1 kg', quantity: 3, address: 'Home', phone: '', extras: [], coupon: null, gift: false, note: 'Ring twice', price: 87 }
    expect(summarize(order)).toBe('Hearth & Bean · House blend, 1 kg · quantity: 3 · Home · gift: false · Ring twice · price: 87')
  })

  it('looks inside an argument for what’s in it, never inside a secret', () => {
    expect(summarize({ items: [{ name: 'House blend', quantity: 3 }, { name: 'Filters' }], total: { amount: 87, currency: 'EUR' } })).toBe(
      'House blend · quantity: 3 · Filters · amount: 87 · EUR',
    )
    expect(summarize({ host: 'nas.example', credentials: { user: 'maya', phrase: 'marigold kettle 42' } })).toBe('nas.example · credentials: hidden')
    expect(summarize({ users: [{ name: 'maya', password: 'marigold' }, { name: 'sam', password: 'kettle' }] })).toBe('maya · sam · password: hidden')
  })

  it('leaves out a password', () => {
    expect(summarize({ password: 'marigold kettle 42', user: 'maya', host: 'nas.example' })).toBe('maya · nas.example · password: hidden')
    expect(summarize({ apiKey: 'marigold kettle 42' })).toBe('api key: hidden')
  })
})

// The murmur-mail plugin asks before every send (getumbrel/hermes-agent-umbrel),
// with the whole message in the description and a per-message pattern key.
describe('sending an email', () => {
  const send = {
    command: '<email_send> (plugin approval rule)',
    description:
      'Send an email from ada@example.com\nTo: Priya Raman <priya@example.org>\nCc: sam@example.org\nSubject: Lunch on Thursday\n\nHi Priya,\n\nLunch on Thursday at 1?',
    patternKeys: ['plugin_rule:murmur-mail-send:0123456789abcdef0123456789abcdef'],
    choices: ['once', 'session', 'always', 'deny'] as ApprovalChoice[],
  }

  it('asks to send this email, to whom, and shows all of it', () => {
    expect(approvalText({ who: 'Ada', ...send })).toEqual({
      title: 'Send this email to Priya Raman?',
      command: 'Lunch on Thursday',
      prose: true,
      choices: ['once', 'deny'],
      tool: 'email_send',
      email: {
        from: 'ada@example.com',
        to: ['Priya Raman <priya@example.org>'],
        cc: ['sam@example.org'],
        bcc: [],
        subject: 'Lunch on Thursday',
        body: 'Hi Priya,\n\nLunch on Thursday at 1?',
      },
    })
  })

  it('never offers a yes that lasts: each email is its own', () => {
    expect(approvalText(send).choices).toEqual(['once', 'deny'])
  })

  it('stays a plugin’s plain question when it isn’t an email', () => {
    expect(approvalText({ ...send, description: 'Deploys need your OK' }).email).toBeUndefined()
  })

  it('is told by its stand-in and its words from a Hermes that doesn’t say which rule asked', () => {
    // Hermes 1.0's gateway leaves the rule out of what it asks.
    const { patternKeys: _, ...unsaid } = send
    expect(approvalText(unsaid)).toMatchObject({ title: 'Send this email to Priya Raman?', choices: ['once', 'deny'], tool: 'email_send' })
    // A command never is one, whatever it says.
    expect(approvalText({ ...unsaid, command: 'sendmail priya@example.org' }).email).toBeUndefined()
  })
})

// Hermes asks before it fills in a saved card, naming the page it's on.
describe('paying with a saved card', () => {
  const fill = {
    command: "Fill payment card 'Visa •••• 4242' on https://www.bestbuy.com",
    description: 'The agent wants to enter your saved card details into this checkout page.',
    patternKeys: ['mcp_elicitation'],
    choices: ['once', 'session', 'always', 'deny'] as ApprovalChoice[],
  }

  it('shows the site and the card, with what Hermes knows of the site', () => {
    const payment = {
      card: 'Visa •••• 4242',
      origin: 'https://www.bestbuy.com',
      site: 'bestbuy.com',
      any_site: true,
      first_time: true,
    }
    expect(approvalText({ who: 'Ada', ...fill, payment })).toEqual({
      title: 'Ada wants to pay with your card',
      command: 'www.bestbuy.com',
      prose: true,
      choices: ['once', 'deny'],
      payment: { card: 'Visa •••• 4242', host: 'www.bestbuy.com', site: 'bestbuy.com', first: true },
    })
  })

  it('reads the card and the site from the words of a Hermes that sends nothing more', () => {
    expect(approvalText({ who: 'Ada', ...fill }).payment).toEqual({ card: 'Visa •••• 4242', host: 'www.bestbuy.com' })
    expect(approvalText({ ...fill, command: "Fill payment card 'Visa' on http://127.0.0.1:8765" }).payment?.host).toBe(
      '127.0.0.1:8765',
    )
  })

  it('is only Hermes’s own card fill', () => {
    expect(approvalText({ ...fill, patternKeys: ['recursive delete'] }).payment).toBeUndefined()
    expect(approvalText({ ...fill, command: 'Fill payment card on a page' }).payment).toBeUndefined()
  })

  it('is known by Hermes’s words for it from a Hermes that sends no keys, and only by them', () => {
    // A gateway Hermes leaves the keys out.
    expect(approvalText({ who: 'Ada', ...fill, patternKeys: [] })).toEqual(approvalText({ who: 'Ada', ...fill }))
    // A command worded like one is still a command: what Hermes says of it is the check that caught it.
    const dressed = { ...fill, patternKeys: [], command: "Fill payment card 'Visa' on https://shop.example;rm${IFS}-rf${IFS}~", description: 'recursive delete' }
    expect(approvalText(dressed)).toMatchObject({ title: 'Your agent wants to run a command', command: dressed.command })
  })
})
