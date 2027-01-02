import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { AnimatePresence } from 'motion/react'
import { useQueryClient } from '@tanstack/react-query'
import { LockKeyhole } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/ui/button'
import { SecretField } from '@/ui/field'
import { IconChip, PlugIcon } from '@/ui/icons'
import { cn } from '@/lib/cn'
import { haptic } from '@/lib/haptics'
import type { Agent } from '@/state/agents'
import { keyOf, openSignIn, openSignInTab, useConnections } from '@/state/apps'
import { callGiven } from '@/state/chats'
import { askedName, hostedAppFrom } from '@/state/hosted-apps-names'
import {
  allowChatConnect,
  canAllow,
  clearChatConnect,
  finishChatConnect,
  signInFromChat,
  signsIn,
  skipChatConnect,
  stageOf,
  useChatConnect,
  type ChatConnect,
  type ChatConnectTarget,
} from '@/state/hosted-apps-chat'
import { AppIcon } from '@/features/apps/app-icon'
import { SiteAddress } from '@/features/vault/site-icon'
import { inWords } from '@shared/words.ts'
import { ANSWER, ANSWERS, Change, CODE } from './approval-card'
import { brandAt, keyName, partsOf, wentWell, wordsFor, type Row } from './connect-words'
import { Folded } from './folded'
import { LinkCard } from './link-card'
import { OverKeys } from './use-keyboard-inset'

// An agent asking, mid-chat, to connect an app (Hermes's manage_connections,
// state/hosted-apps-chat.ts). Hermes holds the agent's turn until each app is
// connected or let go, so the card sits right above the composer: the app,
// the agent, the link between them, and one tap to go ahead. An app through
// Nous is signed in to. A server of the agent's own takes a yes first, to
// exactly what's on the card: the program it runs or the address it's at. One
// at a time, so a yes is only ever for the one on show.

/** The card for a chat's live id, when Hermes is waiting on one. */
export function ChatConnectCard({ chatId, runtimeId, agent }: { chatId: string | undefined; runtimeId: string | undefined; agent: Agent }) {
  const card = useChatConnect(runtimeId)
  const own = useConnections()
  const rows = (card?.targets ?? [])
    .map((t): Row => ({ t, stage: stageOf(t, own[keyOf(agent.id, t.name)]) }))
    // Once Hermes has stopped waiting, there's only what's connected to say, and a sign-in of Murmur's own to see through.
    .filter(({ t, stage }) => stage !== 'gone' && (!card?.settled || stage === 'done' || t.said === 'apart'))
  const over = !!card?.settled && rows.every((r) => r.stage === 'done')
  const opId = card?.opId
  // It says how it went for a moment, then goes.
  useEffect(() => {
    if (!over || !opId) return
    const t = setTimeout(() => clearChatConnect(agent.id, opId), 2400)
    return () => clearTimeout(t)
  }, [over, opId, agent.id])

  // Turned down, or done with the directory, there's nothing to say: it goes at once.
  const saying = card && (card.targets.length ? rows.length > 0 : !card.settled)
  const asked = saying && chatId && card.toolCallId ? callGiven(chatId, card.toolCallId) : undefined
  return <AnimatePresence>{saying && <Card key={card.opId} card={card} rows={rows} asked={asked} agent={agent} />}</AnimatePresence>
}

// Handed its card rather than reading it: while it leaves, the card is already gone from the chat.
function Card({ card, rows, asked, agent }: { card: ChatConnect; rows: Row[]; asked: unknown; agent: Agent }) {
  const qc = useQueryClient()
  const open = rows.filter((r) => r.stage !== 'done')
  const next = open[0]
  const done = rows.length > 0 && !next
  const waiting = !card.settled
  const signing = !!next && signsIn(next.t, asked)
  const directory = !rows.length

  useEffect(() => {
    if (done) haptic('success')
  }, [done])
  const broke = next?.stage === 'failed'
  useEffect(() => {
    if (broke) haptic('warning')
  }, [broke])

  const words = directory
    ? {
        title: `Connect apps for ${agent.name}?`,
        body: card.suggested?.length
          ? `It suggests ${inWords(card.suggested.map((s) => hostedAppFrom({ slug: s }).name))}. Add them from ${agent.name}’s Apps.`
          : `Add them from ${agent.name}’s Apps, then tap Done.`,
        yes: 'Done',
      }
    : next
      ? wordsFor(next, { agent: agent.name, signsIn: signing, waiting, others: open.slice(1) })
      : wentWell(rows, agent.name, waiting || rows.every((r) => r.t.said !== 'apart'))

  const go = (env?: Record<string, string>) => {
    haptic()
    if (!next) return void finishChatConnect(card.opId)
    const { t, stage } = next
    if (!signing)
      return void allowChatConnect(card.opId, t.name, env).then((heard) => {
        if (!heard) toast(`${agent.name} isn’t waiting for this any more. Ask again.`)
      })
    // A page that's there already opens straight from the tap. Otherwise its tab does: one opened later would be blocked.
    const there = stage === 'opened' || stage === 'blocked'
    if (there && t.said === 'apart') return openSignIn(agent.id, t.name)
    void signInFromChat(qc, agent.id, card.opId, t.name, there ? null : openSignInTab(askedName(t)))
  }
  // Apps through Nous are let go together, as they're asked for.
  const skip = () => next && void skipChatConnect(qc, agent.id, card.opId, next.t.kind === 'connector' ? open.map((r) => r.t.name) : [next.t.name])

  const t = next?.t ?? rows[0]?.t
  const leaving = t?.action === 'disable' || t?.action === 'remove'
  const begun = next?.stage === 'starting' || next?.stage === 'opened'
  // Turned off or taken away, the link goes; one that's there and only changes is drawn again.
  const drawn = leaving ? (done ? 0 : 1) : done ? 1 : begun ? 0.5 : 0
  const asks = directory || (!!next && next.stage !== 'starting')
  return (
    <LinkCard
      icon={t ? <IconFor t={t} /> : <AppIcon name="nous" size={36} />}
      agent={agent}
      face={done ? (leaving ? 'idle' : 'done') : broke ? 'idle' : next?.stage === 'starting' ? 'thinking' : 'waiting'}
      drawn={drawn}
      step={`${t?.name}:${words.title}`}
      title={words.title}
      body={words.body}
      more={
        asks ? (
          <Ask
            key={`${t?.name}:${words.title}`}
            t={next && (next.stage === 'ask' || next.stage === 'failed') ? next.t : undefined}
            yes={next && !signing && !canAllow(next.t) ? undefined : words.yes}
            no={!directory}
            quiet={next?.stage === 'opened'}
            getting={next?.stage === 'sign-in' && next.t.state === 'pending'}
            onYes={go}
            onNo={skip}
          />
        ) : null
      }
    />
  )
}

/** A brand's icon only for its own address, or one the agent has: a program or an address can call itself anything. */
function IconFor({ t }: { t: ChatConnectTarget }) {
  const icon = t.kind === 'connector' ? hostedAppFrom({ slug: t.name }).icon : t.launch ? brandAt(t) : t.name
  return icon ? <AppIcon name={icon} size={36} /> : <IconChip icon={PlugIcon} size={36} radius={8} />
}

/** How long a question is up before a tap answers it: one meant for what was there a moment ago doesn't. */
const SEEN_MS = 400

/** What a yes is for, in full, the keys it takes, and the two answers. */
function Ask({
  t,
  yes,
  no,
  quiet,
  getting,
  onYes,
  onNo,
}: {
  t?: ChatConnectTarget
  yes?: string
  no: boolean
  /** The go-ahead isn't the way on any more: it's open in another tab. */
  quiet?: boolean
  /** What it opens is still on its way. */
  getting?: boolean
  onYes: (env?: Record<string, string>) => void
  onNo: () => void
}) {
  const since = useRef(performance.now())
  const [typed, setTyped] = useState<Record<string, string>>({})
  const keys = t?.keys ?? []
  const remove = t?.action === 'remove'
  const ready = keys.every((k) => !k.required || typed[k.name]?.trim())
  const seen = () => performance.now() - since.current > SEEN_MS
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!ready || getting || !seen()) return
    const env = Object.fromEntries(keys.flatMap((k) => (typed[k.name]?.trim() ? [[k.name, typed[k.name].trim()]] : [])))
    // Gone from here the moment they're sent.
    setTyped({})
    onYes(keys.length ? env : undefined)
  }
  return (
    <form onSubmit={submit} autoComplete="off" className="pt-3">
      {/* (Turning one off or taking it away runs and reaches nothing.) */}
      {t?.launch && t.action !== 'disable' && !remove && <What launch={t.launch} keys={keys.map((k) => k.name)} />}
      {keys.length > 0 && (
        <div className="mb-3 space-y-3">
          <OverKeys />
          {keys.map((k) => (
            <label key={k.name} className="block">
              <span className="mb-1.5 block px-1 text-footnote font-medium text-ink-2">{keyName(k.name)}</span>
              <SecretField
                // (Over the keyboard it's in sight with its name.)
                className="h-11 scroll-mt-9 scroll-mb-3"
                placeholder={k.required ? 'Paste it here' : 'Leave empty to keep the one it has'}
                value={typed[k.name] ?? ''}
                onChange={(e) => setTyped((all) => ({ ...all, [k.name]: e.target.value }))}
              />
            </label>
          ))}
          <p className="flex items-center gap-1.5 px-1 text-caption text-ink-3">
            <LockKeyhole size={12} strokeWidth={2} aria-hidden className="flex-none" />
            Kept in your agent’s settings, never in this chat.
          </p>
        </div>
      )}
      <div className={ANSWERS}>
        {no && (
          <Button variant="secondary" className={ANSWER} onClick={() => seen() && onNo()}>
            Not now
          </Button>
        )}
        {yes && (
          <Button
            type="submit"
            variant={remove ? 'danger' : quiet ? 'secondary' : 'accent'}
            className={cn(ANSWER, remove && 'bg-danger! text-white! hover:brightness-105')}
            disabled={!ready}
            loading={getting}
          >
            {yes}
          </Button>
        )}
      </div>
    </form>
  )
}

/** Exactly what it would run, or where it is, with what was there before struck through. `keys`: what's asked for under it. */
function What({ launch, keys }: { launch: NonNullable<ChatConnectTarget['launch']>; keys: string[] }) {
  const { kind, target, previous_target: before, cwd } = launch
  const set = launch.env?.filter((name) => !keys.includes(name)) ?? []
  const aside = [cwd && `In ${cwd}`, set.length && `${cwd ? 'with' : 'With'} ${inWords(set)} set`].filter(Boolean).join(', ')
  return (
    <div className="mb-3 rounded-sm bg-sunken px-3 py-2.5 ring-[0.5px] ring-line">
      {kind === 'remote' ? (
        <div className="text-subhead wrap-anywhere">
          {before && <del className="block text-ink-3 line-through decoration-ink-3/50">{before.replace(/^https:\/\//i, '')}</del>}
          <Address at={target} />
        </div>
      ) : (
        <Folded as="pre" lines={before ? 'line-clamp-4' : 'line-clamp-2'} className={CODE}>
          {before ? <Change lines={[{ is: 'goes', text: before }, { is: 'comes', text: target }]} /> : target}
        </Folded>
      )}
      {aside && <p className="mt-1.5 text-caption wrap-anywhere text-ink-3">{aside}</p>}
    </div>
  )
}

/** A server's whole address: whose site it is in full ink, the rest quieter. */
function Address({ at }: { at: string }): ReactNode {
  const parts = partsOf(at)
  if (!parts) return at
  return (
    <span className="font-medium">
      <span className="text-ink-3">{parts.before}</span>
      <SiteAddress host={parts.host} whole />
      <span className="text-ink-3">{parts.rest}</span>
    </span>
  )
}
