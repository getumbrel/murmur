import { useState } from 'react'
import { toast } from 'sonner'
import { create } from 'zustand'
import { Button } from '@/ui/button'
import { Sheet } from '@/ui/sheet'
import { useAgent } from '@/state/agents'
import { chatOfLive, runSlash, useChats } from '@/state/chats'

// Running out of room where an agent lives. Hermes says so in its own words,
// a command to type among them, as a notice that stays. Here it's a line that
// can be put off, and a sheet that shows how little is left and asks the one
// question Hermes has: may this agent's old chats be cleared to make room,
// today and as more of them age? Either answer is kept by Hermes and ends the
// asking on every device. Putting it off asks again in a week.

/** Hermes's name for the notice. */
export const LOW_SPACE = 'sessions.auto_prune'

export type LowSpace = {
  /** What's left and what there is, as Hermes writes sizes ("1.2 GB"). */
  free?: string
  total?: string
  /** How full, 0–1. */
  used?: number
  /** A chat untouched this long counts as old. */
  days?: number
  /** How many would go today, and about how much room that makes. */
  chats?: number
  room?: string
  /** False when clearing old chats wouldn't make enough room to matter. */
  helps: boolean
}

const SIZE = String.raw`(\d+(?:\.\d+)?) ?(GB|MB)`
const bytes = (n: string, unit: string) => Number(n) * (unit === 'GB' ? 1024 : 1)
const size = (n: string, unit: string) => `${n.replace(/\.0$/, '')} ${unit}`

/** What Hermes's notice says, read out of its sentences. Whatever isn't found is left unsaid. */
export function readLowSpace(n: { text?: unknown; detail?: unknown }): LowSpace {
  const said = [n.detail, n.text].filter((s): s is string => typeof s === 'string').join('\n')
  const disk = new RegExp(`${SIZE} free of ${SIZE}`).exec(said)
  const free = disk ?? new RegExp(`${SIZE} free`).exec(said)
  const days = /more than (\d+) days/.exec(said)
  const gone = new RegExp(`would remove (only )?about ${SIZE} of history \\((\\d+)`).exec(said)
  const used = disk && bytes(disk[3], disk[4]) > 0 ? 1 - bytes(disk[1], disk[2]) / bytes(disk[3], disk[4]) : undefined
  return {
    free: free ? size(free[1], free[2]) : undefined,
    total: disk ? size(disk[3], disk[4]) : undefined,
    used: used === undefined ? undefined : Math.min(1, Math.max(0, used)),
    days: days ? Number(days[1]) : undefined,
    chats: gone ? Number(gone[4]) : undefined,
    room: gone ? size(gone[2], gone[3]) : undefined,
    helps: !gone?.[1] && !/will not help/.test(said),
  }
}

type Asked = { facts: LowSpace; chat?: string }
const useLowSpace = create<{ asked?: Asked; open: boolean }>(() => ({ open: false }))

type Answer = 'on' | 'off' | 'later'

/** Tell Hermes, through the chat that heard the question. Throws when it couldn't be told. */
async function answer(chat: string, choice: Answer) {
  await runSlash(chat, `/autoprune ${choice}`, { quiet: true })
}

/** The notice, as Murmur says it. `session` is the live chat that heard it, which is where the answer goes. */
export function showLowSpace(n: { text?: unknown; detail?: unknown }, id: string, session?: string, hermes?: string | null) {
  const chat = session ? chatOfLive(session, hermes) : undefined
  const facts = readLowSpace(n)
  useLowSpace.setState({ asked: { facts, chat } })
  toast.warning('Low on space', {
    id,
    duration: Infinity,
    description: facts.free ? `${facts.free} left` : undefined,
    cancel: {
      label: 'Later',
      onClick: () => {
        if (chat) void answer(chat, 'later').catch(() => {})
      },
    },
    action: { label: 'Details', onClick: () => useLowSpace.setState({ open: true }) },
  })
}

/** Mounted once: the sheet opens from the notice. */
export function LowSpaceHost() {
  const { asked, open } = useLowSpace()
  const chat = asked?.chat
  const agent = useAgent(chat ? useChats.getState().chats[chat]?.profile : undefined)
  const [saving, setSaving] = useState<Answer>()
  const [failed, setFailed] = useState(false)
  const facts = asked?.facts ?? { helps: false }
  const offer = facts.helps && !!chat

  const close = (choice: Answer) => {
    if (saving) return
    setFailed(false)
    if (!chat) return useLowSpace.setState({ open: false })
    if (choice === 'later') {
      useLowSpace.setState({ open: false })
      return void answer(chat, 'later').catch(() => {})
    }
    setSaving(choice)
    answer(chat, choice)
      .then(() => {
        useLowSpace.setState({ open: false })
        if (choice === 'on') {
          toast('Old chats will be cleared', {
            action: { label: 'Undo', onClick: () => void answer(chat, 'off').catch(() => toast.error('Couldn’t undo that. Try again.')) },
          })
        }
      })
      .catch(() => setFailed(true))
      .finally(() => setSaving(undefined))
  }

  const old = facts.days ? `chats you haven’t touched in ${facts.days} days` : 'chats you haven’t touched in a long while'
  const whose = agent ? `${agent.name} can clear out ${old}` : `Hermes can clear out ${old}`
  const today =
    facts.chats && facts.room
      ? // (Hermes keeps the room it clears for what comes next. It isn't handed back to the computer, so no more is promised.)
        ` Today that’s ${facts.chats} ${facts.chats === 1 ? 'chat' : 'chats'}, about ${facts.room} that new chats can then use.`
      : ''

  return (
    <Sheet open={open} onOpenChange={(o) => !o && close('later')} title="Low on space" hideTitle>
      <div className="pb-1">
        <Meter used={facts.used} />
        <div className="mt-6 text-center">
          <h2 className="text-title font-semibold tracking-[-0.02em] text-balance">
            {facts.free ? `Only ${facts.free} left` : 'Almost out of space'}
          </h2>
          <p className="mx-auto mt-1.5 max-w-80 text-subhead text-balance text-ink-2">
            {offer
              ? `${whose}, and go on clearing them as they get old. Pinned chats always stay.${today}`
              : `The computer Hermes runs on is almost full${facts.total ? ` (${facts.total} in all)` : ''}.${facts.helps ? '' : ' Clearing old chats wouldn’t make much room: something else is filling it.'} Free some space on it and this goes away.`}
          </p>
        </div>
        {offer && (
          <p role={failed ? 'alert' : undefined} className="mx-auto mt-3 max-w-80 text-center text-footnote text-balance text-ink-3">
            {failed ? (
              <span className="text-danger">Couldn’t save that. Check that Hermes is running, then try again.</span>
            ) : (
              'Not sure yet? Close this, and you’ll be asked again in a week.'
            )}
          </p>
        )}
        <div className="mt-7 grid gap-2">
          {offer ? (
            <>
              <Button variant="danger" size="lg" onClick={() => close('on')} loading={saving === 'on'} disabled={saving === 'off'}>
                Clear old chats
              </Button>
              <Button variant="ghost" size="lg" className="text-ink-2" onClick={() => close('off')} loading={saving === 'off'} disabled={saving === 'on'}>
                Keep everything
              </Button>
            </>
          ) : (
            <Button size="lg" onClick={() => close('later')}>
              OK
            </Button>
          )}
        </div>
      </div>
    </Sheet>
  )
}

/** How full it is, drawn: the little that's left is the part that isn't filled. */
function Meter({ used }: { used?: number }) {
  if (used === undefined) return null
  return (
    <div
      role="img"
      aria-label={`${Math.round(used * 100)}% full`}
      className="mx-auto mt-2 h-2.5 w-full max-w-64 overflow-hidden rounded-full bg-fill-3"
    >
      <div className="h-full origin-left animate-fade rounded-full bg-warning" style={{ width: `${Math.max(4, used * 100)}%` }} />
    </div>
  )
}
