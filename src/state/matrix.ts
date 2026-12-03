// Texting an agent on Matrix. The agent signs in to a Matrix account of its
// own (any server), and only its owner can message it there, end to end
// encrypted.
//
// Murmur's server does the Matrix side (server/matrix.ts): it finds the
// account's server, signs the agent in once and keeps only the sign-in it gets
// back (never the password), has Hermes vouch for its own device so Matrix
// apps trust it, then opens an encrypted chat with the owner and invites them.
// That chat is the agent's home on Matrix, so routines can report there too.
//
// Hermes doesn't keep who the agent is on Matrix where Murmur can read it, so
// the agent's ui_meta does, under 'murmur-matrix'.

import { useEffect } from 'react'
import { create } from 'zustand'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, hermesHeaders, SESSION_CHECK, within } from '@/hermes/rest'
import { rpc } from '@/hermes/gateway'
import { HERMES_GONE, hermesOf, profileOf } from '@/hermes/instance'
import { listProfiles } from '@/hermes/compat'

// ── Status ──────────────────────────────────────────────────────────────────

export type MatrixState = 'off' | 'starting' | 'connected' | 'problem'

/** Who the agent is on Matrix, who it's for, and the chat it opened with them. */
export type MatrixAccount = { userId: string; owner?: string; room?: string }

/** `signedOut`: Matrix no longer accepts the agent's sign-in (its password changed, or it was signed out elsewhere). */
export type MatrixStatus = { state: MatrixState; account?: MatrixAccount; problem?: string; signedOut?: boolean }

type Platform = {
  id: string
  enabled: boolean
  configured: boolean
  gateway_running: boolean
  state: string | null
  error_code?: string | null
  error_message?: string | null
}

const META_KEY = 'murmur-matrix'
/** Hermes's messaging routes can take 15s or more to answer; past this, they're not going to. */
const SLOW_MS = 45_000
const q = (profile: string) => `?profile=${encodeURIComponent(profile)}`
export const matrixKey = (agentId: string) => ['matrix', agentId] as const

export function statusFrom(p: Platform | undefined): MatrixStatus {
  if (!p?.enabled || !p.configured) return { state: 'off' }
  switch (p.state) {
    case 'connected':
      return { state: 'connected' }
    case 'pending_restart':
    case 'connecting':
    case 'starting':
    case 'retrying':
    case null:
    case undefined:
      return { state: 'starting' }
    case 'gateway_stopped':
      return { state: 'problem', problem: 'Messaging is switched off in Hermes.' }
    case 'unavailable':
      return { state: 'problem', problem: 'Matrix can’t run on this Hermes.' }
    default:
      return /token|login|auth|forbidden/i.test(`${p.error_code ?? ''} ${p.error_message ?? ''}`)
        ? { state: 'problem', problem: 'Signed out of Matrix.', signedOut: true }
        : { state: 'problem', problem: 'Matrix isn’t answering right now.' }
  }
}

async function storedAccount(agentId: string): Promise<MatrixAccount | undefined> {
  try {
    const profiles = await listProfiles<{
      name: string
      is_default: boolean
      ui_meta?: Record<string, unknown> | null
    }>({}, hermesOf(agentId))
    const meta = profiles.find((p) => p.name === agentId)?.ui_meta?.[META_KEY] as Partial<MatrixAccount> | undefined
    if (typeof meta?.userId === 'string' && meta.userId)
      return { userId: meta.userId, owner: meta.owner || undefined, room: meta.room || undefined }
  } catch {
    // Nice to have: the status stands without it.
  }
  return undefined
}

async function readMatrix(agentId: string): Promise<MatrixStatus> {
  const [{ platforms }, account] = await Promise.all([
    api.get<{ platforms: Platform[] }>(`/api/messaging/platforms${q(agentId)}`, within(SLOW_MS)),
    storedAccount(agentId),
  ])
  const status = statusFrom(platforms.find((x) => x.id === 'matrix'))
  return status.state === 'off' ? status : { ...status, account }
}

/** Matrix status for one agent. Re-checks every few seconds while it settles. */
export function useMatrix(agentId: string, { enabled = true } = {}) {
  const qc = useQueryClient()
  const phase = useMatrixSetups((s) => s.byAgent[agentId]?.phase)
  // A finished setup changes what Hermes reports.
  useEffect(() => {
    if (phase === 'invited' || phase === 'joined') void qc.invalidateQueries({ queryKey: matrixKey(agentId) })
  }, [phase, agentId, qc])
  return useQuery({
    queryKey: matrixKey(agentId),
    queryFn: () => readMatrix(agentId),
    enabled,
    staleTime: 10_000,
    refetchInterval: (query) => (query.state.data?.state === 'starting' ? 3_000 : false),
  })
}

// ── Talking to Murmur's server ──────────────────────────────────────────────

/** A field to fix, said in words; `needs` asks for a field the form doesn't show yet. */
export class MatrixError extends Error {
  field: MatrixField | null
  needs?: 'server' | 'recoveryKey'
  constructor(message: string, field: MatrixField | null = null, needs?: 'server' | 'recoveryKey') {
    super(message)
    this.field = field
    this.needs = needs
  }
}

export type MatrixField = 'address' | 'password' | 'server' | 'recoveryKey' | 'owner'

const UNREACHABLE = 'Can’t reach Murmur. Check your connection, then try again.'

async function murmur<T>(agentId: string, method: string, path: string, body?: unknown, timeout = 30_000): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, {
      method,
      cache: 'no-store',
      signal: AbortSignal.timeout(timeout),
      headers: hermesHeaders(body ? { 'content-type': 'application/json' } : {}, hermesOf(agentId)),
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new MatrixError(UNREACHABLE)
  }
  const data = (await res.json().catch(() => null)) as {
    error?: unknown
    field?: MatrixField | null
    needs?: 'server' | 'recoveryKey'
  } | null
  if (data?.error === 'hermes_gone') window.dispatchEvent(new Event(HERMES_GONE))
  if (res.status === 401 && data?.error === 'signed_out') window.dispatchEvent(new Event(SESSION_CHECK))
  if (!res.ok)
    throw new MatrixError(
      typeof data?.error === 'string' && res.status !== 409
        ? data.error
        : 'Something went wrong setting up Matrix. Try again.',
      data?.field ?? null,
      data?.needs,
    )
  return data as T
}

// ── Setting up ──────────────────────────────────────────────────────────────

export type SetupPhase =
  /** Saving the account to Hermes, waiting for it to sign in and vouch for itself, then inviting the owner. */
  | 'saving'
  /** The owner has an invite; waiting for them to join. */
  | 'invited'
  /** They're in. */
  | 'joined'
  | 'failed'

export type Setup = { phase: SetupPhase; account?: MatrixAccount; message?: string }

export const useMatrixSetups = create<{ byAgent: Record<string, Setup> }>(() => ({ byAgent: {} }))
const put = (agentId: string, setup: Setup | null) =>
  useMatrixSetups.setState((s) => {
    const { [agentId]: _, ...rest } = s.byAgent
    return { byAgent: setup ? { ...rest, [agentId]: setup } : rest }
  })

/** The agent's account, signed in: a setup Murmur's server holds until it's saved or let go. */
export type SignedIn = { setup: string; userId: string; server: string }

export type SignIn = { address: string; password: string; server?: string; recoveryKey?: string; name?: string }

/** Check the agent's account and sign it in (nothing is saved to Hermes yet). */
export function signInMatrix(agentId: string, form: SignIn) {
  return murmur<SignedIn>(agentId, 'POST', '/murmur/matrix/sign-in', { profile: profileOf(agentId), ...form }, 45_000)
}

/** Let a signed-in account go without saving it (the sheet was closed, or the person went back). */
export function forgetSignIn(agentId: string, setup: string) {
  void murmur(agentId, 'POST', '/murmur/matrix/cancel', { profile: profileOf(agentId), setup }).catch(() => {})
}

/**
 * Save the signed-in account for the agent, let only `owner` message it, and
 * invite them to a chat with it. Hermes takes a while to sign in and set up
 * encryption, so this waits on the server for up to a minute and a half.
 */
export async function connectMatrix(agentId: string, setup: string, owner: string, name: string) {
  put(agentId, { phase: 'saving' })
  try {
    const { account } = await murmur<{ account: MatrixAccount }>(
      agentId,
      'POST',
      '/murmur/matrix/connect',
      { profile: profileOf(agentId), setup, owner, name },
      100_000,
    )
    rememberOwner(owner)
    put(agentId, { phase: 'invited', account })
    return account
  } catch (error) {
    // A field to fix goes back to the form; anything else is the setup failing.
    put(
      agentId,
      error instanceof MatrixError && error.field ? null : { phase: 'failed', message: (error as Error).message },
    )
    throw error
  }
}

/** Whether the owner has joined the chat they were invited to (`null`: Murmur can't tell any more). */
export function useInvite(agentId: string) {
  const setup = useMatrixSetups((s) => s.byAgent[agentId])
  const waiting = setup?.phase === 'invited'
  const { data } = useQuery({
    queryKey: ['matrix-invite', agentId],
    queryFn: () =>
      murmur<{ joined: boolean | null }>(
        agentId,
        'GET',
        `/murmur/matrix/invite?profile=${encodeURIComponent(profileOf(agentId))}`,
      ),
    enabled: waiting,
    refetchInterval: 2_500,
    refetchIntervalInBackground: false,
    retry: false,
  })
  useEffect(() => {
    if (waiting && data?.joined) put(agentId, { ...setup, phase: 'joined' })
  }, [waiting, data?.joined])
  return setup
}

/** Put a finished or failed setup away. */
export const clearMatrixSetup = (agentId: string) => put(agentId, null)

// The owner's own address, offered again for the next agent.
const OWNER = 'murmur:matrix-owner'
export function lastOwner() {
  try {
    return localStorage.getItem(OWNER) ?? ''
  } catch {
    return ''
  }
}
function rememberOwner(owner: string) {
  try {
    localStorage.setItem(OWNER, owner)
  } catch {
    // Private mode: they type it again.
  }
}

// ── Disconnecting ───────────────────────────────────────────────────────────

/** Turn Matrix off for this agent: Hermes forgets the account, and the agent signs out of it. */
export async function disconnectMatrix(agentId: string) {
  await murmur(agentId, 'POST', '/murmur/matrix/disconnect', { profile: profileOf(agentId) }, 60_000)
  await rpc('profiles.configure', { name: agentId, ui_meta: { [META_KEY]: null } }).catch(() => {})
  clearMatrixSetup(agentId)
}

// ── Links ───────────────────────────────────────────────────────────────────

/**
 * A matrix.to link, which opens in whichever Matrix app the person uses. A
 * room's id says nothing about where it lives, so it carries the server of
 * someone in it (`via`).
 */
export function matrixLink(target: string, via?: string) {
  const server = via?.split(':').slice(1).join(':')
  return `https://matrix.to/#/${target}${target.startsWith('!') && server ? `?via=${encodeURIComponent(server)}` : ''}`
}

/** "@atlas:matrix.org" from what was typed ("atlas:matrix.org", " @Atlas:matrix.org "). Server names keep their case. */
export function normalizeAddress(raw: string) {
  const s = raw.trim().replace(/^@?/, '@')
  const at = s.indexOf(':')
  return at < 0 ? s.toLowerCase() : s.slice(0, at).toLowerCase() + s.slice(at)
}

/** Whether it looks like a Matrix address: @name:server. */
export const looksLikeAddress = (raw: string) => /^@[a-z0-9._=\-/+]+:[^\s:]+(?::\d+)?$/.test(normalizeAddress(raw))
