import { useAccess } from '@/state/access'
import { usePairing, useTelegram } from '@/state/telegram'
import { linkActive, phoneLabel, useLinks, useWhatsApp } from '@/state/whatsapp'
import { useMatrix, useMatrixSetups } from '@/state/matrix'
import type { Messenger } from '@shared/messengers.ts'

// Where texting an agent stands in each app Messaging holds, for its tile on
// the agent's page and its rows inside: on or off, a setup on its way, or
// someone waiting to be let in.

export type { Messenger }
export const MESSENGERS: Messenger[] = ['telegram', 'whatsapp', 'matrix']
export const MESSENGER_NAMES: Record<Messenger, string> = {
  telegram: 'Telegram',
  whatsapp: 'WhatsApp',
  matrix: 'Matrix',
}

export type Standing = {
  /** Still asking Hermes. */
  pending: boolean
  /** Hermes couldn’t be asked, which says nothing about whether it's on. */
  unread: boolean
  /** Connected and answering. */
  live: boolean
  /** A setup on its way, or one that ended while nobody was looking: where Messaging opens. */
  underway: boolean
  /** A setup's step, or what needs the person, in a word or two for the tile: "Waiting", "Invite sent". */
  step?: string
  /** Where it stands, in a line for its row: "Connected as @wren_bot", or what it is while it's off. */
  line: string
  /** It needs the person: a setup that didn't finish, a sign-in that ran out, someone asking. */
  attention: boolean
  /** People asking to message the agent there. */
  waiting: number
}

type Own = Pick<Standing, 'pending' | 'unread' | 'live' | 'underway' | 'step' | 'line'>

const UNFINISHED = 'Didn’t finish'
const SIGNED_OUT = 'Signed out'

/** What a row says while it's not on: what it is, or what's wrong. */
const offLine = (status: { state: string; problem?: string } | undefined, blurb: string) =>
  !status || status.state === 'off' ? blurb : (status.problem ?? 'Not connected right now')

function useTelegramOwn(agentId: string): Own {
  const { data, isPending, isLoadingError } = useTelegram(agentId)
  const pairing = usePairing(agentId)?.phase
  const live = data?.state === 'connected'
  const [step, line]: [string | undefined, string] =
    pairing === 'waiting' || pairing === 'starting'
      ? ['Waiting', 'Waiting for you in Telegram']
      : pairing === 'applying' || (!live && data?.state === 'starting')
        ? ['Connecting', 'Connecting…']
        : pairing === 'expired' || pairing === 'failed'
          ? [UNFINISHED, UNFINISHED]
          : [
              undefined,
              live
                ? data?.username
                  ? `Connected as @${data.username}`
                  : 'Connected'
                : offLine(data, 'Its own bot, made in a few taps'),
            ]
  return { pending: isPending, unread: isLoadingError, live, underway: !!pairing, step, line }
}

function useWhatsAppOwn(agentId: string): Own {
  const { data, isPending, isLoadingError } = useWhatsApp(agentId)
  const linking = useLinks((s) => s.byAgent[agentId]?.phase)
  const live = data?.state === 'connected'
  const who = phoneLabel(data?.account?.phone) ?? data?.account?.name
  const [step, line]: [string | undefined, string] = linkActive(linking)
    ? ['Linking', 'Waiting for your phone to scan the code']
    : linking === 'saving' || (!live && data?.state === 'starting')
      ? ['Connecting', 'Connecting…']
      : linking === 'expired' || linking === 'failed'
        ? [UNFINISHED, UNFINISHED]
        : [
            undefined,
            live ? (who ? `Connected · ${who}` : 'Connected') : offLine(data, 'Your WhatsApp, or a spare number'),
          ]
  return { pending: isPending, unread: isLoadingError, live, underway: !!linking, step, line }
}

function useMatrixOwn(agentId: string): Own {
  const { data, isPending, isLoadingError } = useMatrix(agentId)
  const setup = useMatrixSetups((s) => s.byAgent[agentId]?.phase)
  const live = data?.state === 'connected'
  const [step, line]: [string | undefined, string] =
    setup === 'saving' || (!live && data?.state === 'starting')
      ? ['Connecting', 'Connecting…']
      : setup === 'invited'
        ? ['Invite sent', 'Sent you an invite']
        : setup === 'failed'
          ? [UNFINISHED, UNFINISHED]
          : data?.signedOut
            ? [SIGNED_OUT, SIGNED_OUT]
            : [
                undefined,
                live
                  ? data?.account?.userId
                    ? `Connected as ${data.account.userId}`
                    : 'Connected'
                  : offLine(data, 'Encrypted, on any Matrix server'),
              ]
  return { pending: isPending, unread: isLoadingError, live, underway: !!setup, step, line }
}

export function useMessaging(agentId: string): Record<Messenger, Standing> {
  const asking = useAccess(agentId).data?.pending
  const own: Record<Messenger, Own> = {
    telegram: useTelegramOwn(agentId),
    whatsapp: useWhatsAppOwn(agentId),
    matrix: useMatrixOwn(agentId),
  }
  const standing = (m: Messenger): Standing => {
    const o = own[m]
    // Someone can only be waiting where it's answering.
    const waiting = o.live ? (asking?.filter((r) => r.platform === m).length ?? 0) : 0
    return {
      ...o,
      line: waiting ? `${waiting} waiting for you` : o.unread && !o.step ? 'Can’t check right now' : o.line,
      attention: !!waiting || o.step === UNFINISHED || o.step === SIGNED_OUT,
      waiting,
    }
  }
  return { telegram: standing('telegram'), whatsapp: standing('whatsapp'), matrix: standing('matrix') }
}

/** The tile's word: a setup on its way, then someone waiting, then how many are on. "Open", like the other tiles, when nobody can say. */
export function messagingNote(all: Record<Messenger, Standing>): string | undefined {
  const each = MESSENGERS.map((m) => all[m])
  const step = each.find((s) => s.step)?.step
  if (step) return step
  if (each.some((s) => s.pending)) return undefined
  const waiting = each.reduce((n, s) => n + s.waiting, 0)
  if (waiting) return `${waiting} waiting`
  const on = each.filter((s) => s.live).length
  return on ? `${on} on` : each.some((s) => s.unread) ? 'Open' : 'Off'
}

/** What an app's page shows while nothing is being set up there. Until Hermes has said how it stands, that's no offer to set it up. */
export const atRest = (status: { state: string } | undefined) =>
  !status ? 'checking' : status.state === 'off' ? 'intro' : 'connected'

/** Where Messaging opens: a setup on its way (or one that ended while it was shut), else its list. */
export function underway(all: Record<Messenger, Standing>): Messenger | undefined {
  return MESSENGERS.find((m) => all[m].underway)
}
