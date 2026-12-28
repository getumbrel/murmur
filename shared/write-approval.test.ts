// The requests are Hermes's own, word for word: 1.1.2's with the change, and
// 1.1.1's without (test/contract/approvals.contract.ts meets them live).
import { describe, expect, it } from 'vitest'
import { approvalText } from './approval-text.ts'
import { liveAsk, pageAsk } from './live.ts'
import { askText } from './notes.ts'
import { placeOf, readWriteApproval, writeNames } from './write-approval.ts'

const SAID = {
  ssh: (files: string) => `Write to SSH client config file(s): ${files}. The SSH config can carry ProxyCommand / Match exec directives that run commands, so writes require your approval.`,
  shell: (files: string) => `Write to shell startup file(s): ${files}. Shell startup files run their commands in every new login shell, so writes require your approval.`,
  instructions: (files: string) => `Write to protected agent-instruction file(s): ${files}. These files steer future agent behavior; approval is always required (not bypassed by auto-approve).`,
}
const KEY = { ssh: 'ssh_config_write', shell: 'shell_rc_write', instructions: 'protected_instruction_file' }

/** A request as 1.1.2 sends it: what it does and where, over the change, which comes again as a diff to draw. */
const asked = (kind: keyof typeof SAID, given: string, does: string, path: string, diff: string) => ({
  command: `${does} ${path}\n${diff}`,
  description: SAID[kind](given),
  patternKeys: [KEY[kind]],
  fileDiff: { path, partial: false, diff },
})
const nas = asked('ssh', '~/.ssh/config', 'write_file (new file)', '/opt/data/home/.ssh/config', '@@ -0,0 +1,3 @@\n+Host nas\n+  HostName 192.168.1.20\n+  User sam')
const soul = asked('instructions', 'SOUL.md', 'patch (replace)', '/opt/data/garden/SOUL.md', '@@ -1,2 +1,2 @@\n-You are calm and brief.\n+You are cheerful, and a little longer.\n Stay calm.')
const both = asked(
  'instructions',
  'SOUL.md, CLAUDE.md',
  'patch',
  '/opt/data/garden/SOUL.md, /opt/data/garden/CLAUDE.md',
  '@@ -1,7 +1,7 @@\n *** Update File: /opt/data/garden/SOUL.md\n @@\n-You are calm and brief.\n+You are cheerful.\n *** Add File: /opt/data/garden/CLAUDE.md\n+# Garden\n+Read AGENTS.md.',
)
const patch = (paths: string[], ...lines: string[]) => readWriteApproval(asked('instructions', 'SOUL.md', 'patch', paths.join(', '), ['@@ -1,9 +1,9 @@', ...lines].join('\n')))!

describe('a change to a file Hermes guards', () => {
  it('is known by its key, or by what a gateway Hermes says of it, with or without the change', () => {
    const made = { kind: 'ssh', files: [{ path: '~/.ssh/config', how: 'new', lines: [{ is: 'comes', text: 'Host nas\n  HostName 192.168.1.20\n  User sam' }] }] }
    expect(readWriteApproval(nas)).toEqual(made)
    expect(readWriteApproval({ ...nas, patternKeys: [] })).toEqual(made)
    for (const [kind, file] of [['ssh', '~/.ssh/config'], ['shell', '~/.zshrc, ~/.profile'], ['instructions', 'SOUL.md']] as const) {
      const before = { command: `<write to ${file}>`, description: SAID[kind](file) }
      expect(readWriteApproval(before)).toEqual({ kind, files: [{ path: file, lines: [] }] })
      expect(readWriteApproval({ ...before, patternKeys: [KEY[kind]] })).toEqual({ kind, files: [{ path: file, lines: [] }] })
    }
    // Never a command, whatever it's worded like.
    expect(readWriteApproval({ ...nas, description: 'recursive delete', patternKeys: [] })).toBeUndefined()
    expect(readWriteApproval({ ...nas, patternKeys: ['recursive delete'] })).toBeUndefined()
    expect(readWriteApproval({})).toBeUndefined()
  })

  it('says what goes, what comes and what stays, each part by itself', () => {
    expect(readWriteApproval(soul)?.files).toEqual([
      {
        path: '/opt/data/garden/SOUL.md',
        lines: [
          { is: 'goes', text: 'You are calm and brief.' },
          { is: 'comes', text: 'You are cheerful, and a little longer.' },
          { is: 'stays', text: 'Stay calm.' },
        ],
      },
    ])
    const two = asked('ssh', '/opt/data/home/.ssh/config', 'patch (replace all occurrences)', '/opt/data/home/.ssh/config', '@@ -3 +3 @@\n-  User sam\n+  User admin\n@@ -9,2 +9 @@\n-  Port 22\n-@@ -1 +1 @@')
    expect(readWriteApproval(two)?.files[0].lines).toEqual([
      { is: 'goes', text: '  User sam' },
      { is: 'comes', text: '  User admin' },
      { is: 'stays', text: '⋯' },
      { is: 'goes', text: '  Port 22\n@@ -1 +1 @@' },
    ])
  })

  it('says when there’s more than Hermes shows, and shows what it can', () => {
    const path = '/opt/data/garden/AGENTS.md'
    const rule = (n: number) => `Rule ${n}: water bed ${n} before nine in the morning.`
    const size = `full new content: 3982 bytes, sha256 ${'5c'.repeat(32)}`
    const missing = '⚠ partial preview: 2,578 characters not shown, check the size and hash above'
    // What's written under the question is cut short, but its diff is whole.
    const long = { ...soul, command: `write_file (new file) ${path}\n${size}\n@@ -0,0 +1,2 @@\n+${rule(1)}\n${missing}\nmorning.` }
    const diff = `@@ -0,0 +1,2 @@\n+${rule(1)}\n+${rule(2)}`
    expect(readWriteApproval({ ...long, fileDiff: { path, partial: false, diff } })).toEqual({
      kind: 'instructions',
      files: [{ path, how: 'new', lines: [{ is: 'comes', text: `${rule(1)}\n${rule(2)}` }] }],
    })
    // Its diff is cut too, past 40,000 characters.
    const cut = { path, partial: true, diff: `@@ -0,0 +1,900 @@\n+${rule(1)}\n ⋯\n+⋯morning.\n+${rule(900)}` }
    expect(readWriteApproval({ ...long, fileDiff: cut })).toMatchObject({
      cut: true,
      files: [{ lines: [{ text: rule(1) }, { is: 'stays', text: '⋯' }, { text: `⋯morning.\n${rule(900)}` }] }],
    })
    // No diff at all, only the new text under the question, with the middle missing from a long one.
    for (const why of ['(the current file could not be read)', '(the file holds a private key, hidden here: showing the new content)', '(current file too large to diff: showing the new content)']) {
      const only = (body: string) => readWriteApproval({ ...soul, fileDiff: undefined, command: `write_file ${path}\n${body}` })
      const shown = (text: string) => ({ kind: 'instructions', files: [{ path, lines: [{ is: 'comes', text }] }], cut: true })
      expect(only(`${why}\n# Garden\n@@ Dig`)).toEqual(shown('# Garden\n@@ Dig'))
      expect(only(`${size}\n${why}\n${rule(1)}\n${missing}\nmorning.\n${rule(2)}`)).toEqual(shown(`${rule(1)}\n⋯\nmorning.\n${rule(2)}`))
      // Never less for a line that's only worded like Hermes's own.
      expect(only(`${why}\n⚠ partial preview: ${rule(1)}`)).toEqual(shown(`⚠ partial preview: ${rule(1)}`))
    }
    // Nothing changes, so there's nothing more to it.
    for (const same of ['(no change)', '(only line endings change)']) {
      expect(readWriteApproval({ ...soul, fileDiff: undefined, command: `write_file ${path}\n${same}` })).toEqual({ kind: 'instructions', files: [{ path, lines: [] }] })
    }
    // Asked some new way: which file is still said, and that there's more.
    expect(readWriteApproval({ ...soul, command: `edit: ${path}` })).toEqual({ kind: 'instructions', files: [{ path: 'SOUL.md', lines: [] }], cut: true })
    expect(readWriteApproval({ patternKeys: [KEY.ssh] })).toEqual({ kind: 'ssh', files: [], cut: true })
  })

  it('says what a patch changes in each file, and what becomes of it', () => {
    expect(readWriteApproval(both)?.files).toEqual([
      { path: '/opt/data/garden/SOUL.md', lines: [{ is: 'goes', text: 'You are calm and brief.' }, { is: 'comes', text: 'You are cheerful.' }] },
      { path: '/opt/data/garden/CLAUDE.md', how: 'new', lines: [{ is: 'comes', text: '# Garden\nRead AGENTS.md.' }] },
    ])
    const [updated, moved, deleted] = patch(
      ['/opt/data/home/SOUL.md', '/opt/data/garden/CLAUDE.md', '/opt/data/garden/AGENTS.md', '/opt/data/garden/old/AGENTS.md'],
      ' ***Update File: ~/SOUL.md', ' @@ Voice @@', '-Calm.', '+Cheerful.', ' @@', '+Brief.', ' *** End of File',
      ' *** Move File: AGENTS.md -> old/AGENTS.md',
      ' *** Delete File: ./CLAUDE.md',
    ).files
    expect(updated).toEqual({
      path: '~/SOUL.md',
      lines: [{ is: 'goes', text: 'Calm.' }, { is: 'comes', text: 'Cheerful.' }, { is: 'stays', text: '⋯' }, { is: 'comes', text: 'Brief.' }],
    })
    expect(moved).toEqual({ path: '/opt/data/garden/AGENTS.md', how: 'moved', to: '/opt/data/garden/old/AGENTS.md', lines: [] })
    expect(deleted).toEqual({ path: '/opt/data/garden/CLAUDE.md', how: 'gone', lines: [] })
  })

  it('keeps a patch together when it can’t be sure which lines are whose', () => {
    // A link by another name, one that isn't there, and a file it says nothing of.
    for (const [paths, file] of [[['/opt/data/SOUL.md'], 'notes.md'], [['/opt/data/SOUL.md'], '/SOUL.md'], [['/a/SOUL.md', '/a/b/SOUL.md'], 'SOUL.md']] as const) {
      expect(patch([...paths], ` *** Update File: ${file}`, '-Calm.', '+Cheerful.').files).toEqual([
        { path: paths.join(', '), lines: [{ is: 'stays', text: `*** Update File: ${file}` }, { is: 'goes', text: 'Calm.' }, { is: 'comes', text: 'Cheerful.' }] },
      ])
    }
    // A line that reads like another file's stays in the one it's in.
    expect(patch(['/a/SOUL.md'], ' *** Update File: SOUL.md', ' *** Delete File: b.md', '+Cheerful.').files).toEqual([
      { path: '/a/SOUL.md', lines: [{ is: 'stays', text: '*** Delete File: b.md' }, { is: 'comes', text: 'Cheerful.' }] },
    ])
  })

  it('names the file that’s really written, whatever the agent calls it', () => {
    const path = (given: string, real: string) => readWriteApproval(asked('ssh', given, 'patch (replace)', real, '@@ -1 +1 @@\n+User sam'))!.files[0].path
    expect(path('~/.ssh/config', '/opt/data/home/.ssh/config')).toBe('~/.ssh/config')
    expect(path('config', '/opt/data/home/.ssh/config')).toBe('/opt/data/home/.ssh/config')
    expect(path('~/notes.txt', '/opt/data/home/.ssh/config')).toBe('/opt/data/home/.ssh/config')
    const names = (...paths: string[]) => writeNames({ kind: 'ssh', files: paths.map((one) => ({ path: one, lines: [] })) })
    expect(names('~/.ssh/config')).toBe('~/.ssh/config')
    expect(names('/a/SOUL.md, /b/CLAUDE.md')).toBe('SOUL.md and CLAUDE.md')
    expect(names('/a/SOUL.md', '/b/SOUL.md')).toBe('SOUL.md')
    expect(names('/a', '/b', '/c', '/d')).toBe('a, b and 2 others')
    expect(names()).toBe('')
    expect(placeOf('/opt/data/home/.ssh/config')).toEqual({ name: '.ssh/config', folder: '/opt/data/home' })
    expect(placeOf('~/.bashrc')).toEqual({ name: '~/.bashrc', folder: '' })
    expect(placeOf('~/site.v2/AGENTS.md')).toEqual({ name: 'AGENTS.md', folder: '~/site.v2' })
    expect(placeOf('SOUL.md')).toEqual({ name: 'SOUL.md', folder: '' })
  })

  it('reads the same wherever it shows, and a locked phone leaves the answer to the card', () => {
    const all = ['once', 'session', 'always', 'deny'] as const
    expect(approvalText({ who: 'Atlas', ...nas, choices: [...all] })).toEqual({
      title: 'Atlas wants to edit SSH settings',
      command: '~/.ssh/config',
      prose: true,
      choices: all,
      write: readWriteApproval(nas),
    })
    // From before Hermes sent the change: which file, and nothing about more to it.
    expect(approvalText({ who: 'Atlas', command: '<write to ~/.ssh/config>', description: nas.description, choices: [...all] })).toEqual({
      title: 'Atlas wants to edit SSH settings',
      command: '~/.ssh/config',
      prose: true,
      choices: all,
      write: { kind: 'ssh', files: [{ path: '~/.ssh/config', lines: [] }] },
    })
    expect(approvalText({ ...soul, fileDiff: { ...soul.fileDiff, partial: true } })).toMatchObject({ title: 'Your agent wants to edit agent instructions', command: 'SOUL.md', cut: true })
    for (const [kind, request, line, words] of [
      ['ssh', nas, 'Wants to edit SSH settings', 'Edit SSH settings · ~/.ssh/config'],
      ['ssh', { command: '<write to ~/.ssh/config>', description: nas.description }, 'Wants to edit SSH settings', 'Edit SSH settings · ~/.ssh/config'],
      ['shell', asked('shell', '~/.bashrc', 'patch (replace)', '/opt/data/home/.bashrc', '@@ -1,0 +2 @@\n+export A=1'), 'Wants to edit terminal settings', 'Edit terminal settings · ~/.bashrc'],
      ['instructions', both, 'Wants to edit agent instructions', 'Edit agent instructions · SOUL.md and CLAUDE.md'],
    ] as const) {
      const params = { request_id: 'r', command: request.command, description: request.description, choices: [...all], ...('fileDiff' in request && { file_diff: request.fileDiff }) }
      const gateway = { ...params, gateway: true, kind: 'approval', execution_generation: 1 }
      for (const p of [{ ...params, pattern_key: KEY[kind], pattern_keys: [KEY[kind]] }, gateway]) {
        expect(askText('approval', p)).toBe(line)
        for (const version of ['1.1.1', '1.1.2']) {
          const source = { hermes: 'h', chat: 'c', version }
          for (const ask of [liveAsk('id', 'approval', p, { ...source, terminal: true }), pageAsk('id', p, source)]) {
            expect(ask).toEqual({ key: expect.any(String), words })
          }
        }
      }
    }
  })
})
