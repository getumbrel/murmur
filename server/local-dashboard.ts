// A second 'hermes dashboard' attaches through gateway/host_rendezvous.py.
// The owner publishes host-serve.json and a private token beside it. Neither
// the address a browser sends nor /api/status alone authorizes using that token.

import { createHash } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, open, readFile } from 'node:fs/promises'
import { homedir, uptime } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { dashboardLoopback, setting } from './config.ts'

// Deliberately narrower than isThisComputer (a display label that includes Docker).
export function localDashboard(url: URL) {
  return dashboardLoopback(url) && url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash
}

function lockDir() {
  const override = setting('HERMES_GATEWAY_LOCK_DIR')
  if (override) return isAbsolute(override) ? override : null
  const xdg = setting('XDG_STATE_HOME')
  return join(xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.local', 'state'), 'hermes', 'gateway-locks')
}

// On Windows Hermes uses the account's private ACL instead of Unix mode bits.
const privateToMe = (stat: Stats) =>
  process.platform === 'win32' || (stat.uid === process.getuid!() && (stat.mode & 0o077) === 0)

async function readPrivate(path: string) {
  if (process.platform === 'win32' && (await lstat(path)).isSymbolicLink()) throw new Error('Invalid dashboard file')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || !privateToMe(stat) || stat.size > 65536) throw new Error('Invalid dashboard file')
    return (await file.readFile('utf8')).trim()
  } finally {
    await file.close()
  }
}

export type DashboardOwner = { pid: number; host: string; port: number; token: string }

// A PID can be recycled. On Linux Hermes publishes the kernel start tick
// (field 22 after a command name that can itself contain spaces and ')').
// Elsewhere reject records from a previous boot before contacting the port.
async function liveOwner(pid: number, startTime: unknown, createTime: unknown) {
  process.kill(pid, 0) // Checks liveness without sending a signal.
  if (process.platform === 'linux' && typeof startTime === 'number') {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8')
    return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]) === startTime
  }
  const now = Date.now() / 1000
  return typeof createTime === 'number' && createTime >= now - uptime() - 2 && createTime <= now + 2
}

/** Re-read on each use, including a socket reconnect with no REST request ahead of it. */
export async function dashboardOwner(url: URL, previous?: DashboardOwner): Promise<DashboardOwner | undefined> {
  if (!localDashboard(url)) return
  try {
    const dir = lockDir()
    if (!dir) return
    const parent = await lstat(dir)
    if (!parent.isDirectory() || !privateToMe(parent)) return
    const record = JSON.parse(await readPrivate(join(dir, 'host-serve.json')))
    const { pid, port, role, protocolVersion, tokenFingerprint } = record
    if (role !== 'serve' || protocolVersion !== 1 || !Number.isSafeInteger(pid) || pid <= 0) return
    if (port !== Number(url.port || 80)) return
    // Pin localhost to the actual loopback family for the probe AND all subsequent traffic.
    const host = record.host === '::1' ? '[::1]' : record.host === 'localhost' ? '127.0.0.1' : record.host
    if (host !== '127.0.0.1' && host !== '[::1]') return
    if (url.hostname !== 'localhost' && url.hostname !== host) return
    if (!(await liveOwner(pid, record.startTime, record.createTime))) return
    const token = await readPrivate(join(dir, 'host-serve.token'))
    if (!token || createHash('sha256').update(token).digest('hex').slice(0, 16) !== tokenFingerprint) return
    if (
      previous &&
      previous.pid === pid &&
      previous.host === host &&
      previous.port === port &&
      previous.token === token
    )
      return previous

    // As in Hermes's probe_owner, require the same process to answer at that port.
    // A headless 'hermes serve' publishes the same role, but has no dashboard.
    const res = await fetch(`http://${host}:${port}/api/host/identity`, {
      headers: { 'x-hermes-session-token': token },
      redirect: 'error',
      signal: AbortSignal.timeout(2000),
    })
    if (!res.ok) return
    const identity = (await res.json()) as Record<string, unknown> | null
    if (!identity || identity.pid !== pid || identity.role !== role || identity.protocolVersion !== protocolVersion)
      return
    if (identity.servesSpa !== true) return
    return { pid, host, port, token }
  } catch {
    // Missing, private to another account, stopped or mid-restart. Never log file contents.
    return
  }
}
