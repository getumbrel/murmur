// Freeze the exact terminal vocabulary at each release boundary. A new
// description or a new version needs a fresh look at Hermes's source.
import { expect, it } from 'vitest'
import { terminalRules } from './terminal-rules.ts'

it('checks the 116 keys in 0.21.4 by name', () => {
  const keys = terminalRules('0.21.4')!
  expect(keys.size).toBe(116)
  expect([...keys].slice(0)).toEqual([
    'PowerShell destructive delete (Remove-Item)',
    'PowerShell encoded command execution',
    'SQL DELETE without WHERE',
    'SQL DROP',
    'SQL TRUNCATE',
    'Windows PowerShell destructive delete',
    'Windows cmd destructive delete',
    'Windows destructive delete (recursive/quiet switch)',
    'access to Hermes secrets (Windows path)',
    'access to SSH keys (Windows path)',
    'arbitrary program execution via ag --pager',
    'arbitrary program execution via man --html',
    'arbitrary program execution via man --pager',
    'arbitrary program execution via man -H',
    'arbitrary program execution via man -P',
    'arbitrary program execution via rg --hostname-bin',
    'arbitrary program execution via rg --pre',
    'arbitrary program execution via sort --compress-program',
    'chmod +x followed by immediate execution',
    'cloud metadata endpoint access (instance credentials)',
    'command parser limit exceeded',
    'command parser limit or malformed executable payload',
    'copy/move file into sensitive credential/SSH/shell-rc path',
    'copy/move file into system config path',
    'delete backups (wbadmin)',
    'delete in root path',
    'delete volume shadow copies (vssadmin)',
    'disk copy',
    'disk partitioning (diskpart)',
    'docker compose restart/stop/kill/down (container lifecycle)',
    'docker context use (switches default daemon for future commands)',
    'docker restart/stop/kill (container lifecycle)',
    'docker with daemon redirect (--context: alternate daemon)',
    'docker with remote daemon redirect (-H/--host)',
    'docker/podman daemon redirect via environment (DOCKER_HOST/CONTAINER_HOST)',
    'dynamic shell word may expand to arbitrary program execution flag',
    'execute remote content via Invoke-Expression',
    'execute remote content via command substitution',
    'execute remote script via process substitution',
    'find -delete',
    'find -exec/-execdir rm',
    'find dynamic shell word may expand to destructive flag',
    'force kill processes',
    'force kill processes (Stop-Process -Force)',
    'force kill processes (killall -KILL)',
    'force kill processes (killall -s KILL)',
    'force kill processes (taskkill /F)',
    'force stop service (Stop-Service -Force)',
    'fork bomb',
    'format drive (format.com)',
    'format filesystem',
    'format filesystem (Format-Volume)',
    'git branch force delete',
    'git branch force delete (long flags)',
    'git branch force delete (long flags, force-first)',
    'git clean with force (deletes untracked files)',
    'git force push (rewrites remote history)',
    'git force push short flag (rewrites remote history)',
    'git reset --hard (destroys uncommitted changes)',
    'grant Everyone access (icacls)',
    'hermes update (restarts gateway, kills running agents)',
    'in-place edit of Hermes config/env',
    'in-place edit of Hermes config/env (long flag)',
    'in-place edit of Hermes config/env (perl/ruby)',
    'in-place edit of sensitive credential/SSH/shell-rc path',
    'in-place edit of sensitive credential/SSH/shell-rc path (long flag)',
    'in-place edit of sensitive credential/SSH/shell-rc path (perl/ruby)',
    'in-place edit of system config',
    'in-place edit of system config (long flag)',
    'kill all processes',
    'kill hermes/gateway process (self-termination)',
    'kill process via backtick pgrep/pidof expansion (self-termination)',
    'kill process via pgrep/pidof expansion (self-termination)',
    'kill processes by regex (killall -r)',
    'modify boot configuration (bcdedit /set)',
    'overwrite project env/config file',
    'overwrite project env/config via redirection',
    'overwrite project env/config via tee',
    'overwrite system config',
    'overwrite system file via redirection',
    'overwrite system file via tee',
    'package manager uninstall',
    'pipe decoded content to shell (possible command obfuscation)',
    'pipe openssl-decoded content to shell (possible command obfuscation)',
    'pipe remote content to PowerShell (iwr | iex)',
    'pipe remote content to shell',
    'pipe tr-transformed output to shell (possible command obfuscation)',
    'pipe xxd-decoded content to shell (possible command obfuscation)',
    'podman remote mode (-r/--remote: remote daemon)',
    'podman with remote daemon redirect (--url/--connection/--identity)',
    'recursive chown to root',
    'recursive chown to root (long flag)',
    'recursive delete',
    'recursive delete (flags after operands)',
    'recursive delete (long flag)',
    'recursive world/other-writable (long flag)',
    'registry delete (reg delete)',
    'registry value delete (Remove-ItemProperty -Force)',
    'reset ACLs recursively (icacls /reset)',
    'script execution via -e/-c flag',
    'script execution via heredoc',
    'shell command via -c/-lc flag',
    'shell execution via heredoc',
    'start gateway outside systemd (use \'systemctl --user restart hermes-gateway\')',
    'stop/delete service (sc)',
    'stop/restart hermes gateway (kills running agents)',
    'stop/restart hermes gateway via shell-spliced verb (kills running agents)',
    'stop/restart hermes launchd service (kills running agents)',
    'stop/restart system service',
    'sudo with combined-flag privilege escalation',
    'sudo with privilege flag (stdin/askpass/shell/list)',
    'wipe disk (Clear-Disk)',
    'wipe free space (cipher /w)',
    'world/other-writable permissions',
    'write to block device',
    'xargs with rm',
  ])
})

it('checks the 119 keys in 0.21.6 by name', () => {
  const keys = terminalRules('0.21.6')!
  expect(keys.size).toBe(119)
  expect([...keys].slice(116)).toEqual([
    'invisible or bidirectional Unicode control character (possible obfuscation)',
    'pipe a credential file into a curl/wget upload (possible exfiltration)',
    'upload a secret or credential file via curl/wget (possible exfiltration)',
  ])
})

it('checks the 122 keys in 0.23.0 by name', () => {
  const keys = terminalRules('0.23.0')!
  expect(keys.size).toBe(122)
  expect([...keys].slice(119)).toEqual([
    'PowerShell destructive delete (alias after pipe)',
    'Windows PowerShell destructive delete (later in the script)',
    'delete volume shadow copies (wmic)',
  ])
})

it('checks the 144 keys in 0.23.2 by name', () => {
  const keys = terminalRules('0.23.2')!
  expect(keys.size).toBe(144)
  expect([...keys].slice(122)).toEqual([
    'AppleScript can close or quit apps without saving, delete or move files, send keystrokes, or run shell commands (osascript)',
    'command too complex to scan fully; review before running',
    'create a file in a sensitive credential/SSH/shell-rc path',
    'delete/move/wipe Hermes home or session store',
    'docker compose rm (container destruction)',
    'docker/podman container/system prune, podman system reset (deletes stopped containers and unused data)',
    'docker/podman rm (container destruction)',
    'docker/podman volume rm/prune (volume data destruction)',
    'execute a just-downloaded file',
    'hermes config set approval settings',
    'link a file into a sensitive credential/SSH/shell-rc path',
    'modify Hermes session store via sqlite3',
    'osascript program comes from a script file, pipe, carrier or expansion and cannot be reviewed',
    'overwrite Hermes session/credential store',
    'registry value write (Set-ItemProperty / New-ItemProperty)',
    'registry write (reg add/import/copy/restore/load/unload)',
    'registry write (regedit /s silent .reg import)',
    'registry write (setx persistent environment variable)',
    'registry write (sp/ni/Set-Item/New-Item on a registry path)',
    'reverse shell via /dev/tcp or /dev/udp redirect',
    'reverse shell via netcat -e/-c',
    'reverse shell via socat EXEC:/SYSTEM:',
  ])
})

it('checks the 145 keys in 1.0.5 by name: 0.23.2’s and a remote power-off over ssh', () => {
  const keys = terminalRules('1.0.5')!
  expect(keys.size).toBe(145)
  expect([...keys].filter((key) => !terminalRules('0.23.2')!.has(key))).toEqual(['shut down or reboot a remote host (ssh)'])
})

it('keeps every point release with the right list and leaves other checks out', () => {
  for (const [version, first] of [
    ['0.21.4', '0.21.4'],
    ['0.21.5', '0.21.4'],
    ['0.21.6', '0.21.6'],
    ['0.21.7', '0.21.6'],
    ['0.22.0', '0.21.6'],
    ['0.22.1', '0.21.6'],
    ['0.22.2', '0.21.6'],
    ['0.22.3', '0.21.6'],
    ['0.22.4', '0.21.6'],
    ['0.22.5', '0.21.6'],
    ['0.22.6', '0.21.6'],
    ['0.22.7', '0.21.6'],
    ['0.23.0', '0.23.0'],
    ['0.23.1', '0.23.0'],
    ['0.23.2', '0.23.2'],
    ['0.23.3', '0.23.2'],
    ['0.23.4', '0.23.2'],
    ['0.23.5', '0.23.2'],
    ['0.23.6', '0.23.2'],
    ['1.0.0', '0.23.2'],
    ['1.0.1', '0.23.2'],
    ['1.0.2', '0.23.2'],
    ['1.0.3', '0.23.2'],
    ['1.0.4', '0.23.2'],
    ['1.0.5', '1.0.5'],
    ['1.0.6', '1.0.5'],
    ['1.0.7', '1.0.5'],
    ['1.0.8', '1.0.5'],
  ]) {
    const rules = terminalRules(version)!
    expect(rules).toBe(terminalRules(first))
    for (const other of ['ssh_config_write', 'shell_rc_write', 'protected_instruction_file', 'plugin_rule:contract',
      'plugin_rule:murmur-mail-send:fd72e84deeac182872add790c824fef3', 'mcp_elicitation', 'email_send', 'payment',
      'cua:click:local', 'execute_code', 'card_fill', 'fill_payment_card', 'plugin_rule:custom',
      'plugin_rule:murmur-mail-send:1', 'untrusted_tool', 'new_rule', 'unknown']) expect(rules.has(other)).toBe(false)
  }
  for (const v of [undefined, '', '0.21.3', '0.22.8', '1.0.9', '1.0.8+canary']) expect(terminalRules(v)).toBeUndefined()
})
