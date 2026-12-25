import { useState } from 'react'
import { Check } from 'lucide-react'
import { ConfirmCard } from '@/ui/confirm-card'
import { IconChip, ServerIcon } from '@/ui/icons'
import { ListGroup, ListRow } from '@/ui/list'
import { Spinner } from '@/ui/spinner'
import { Note } from '@/features/connection/fields'
import type { Device, Murmur } from './relay'
import { forgetWords, murmurWords, openProblem } from './words'

// "This iPhone's Murmur" (or "This phone's Murmur"), from Murmur's own
// Settings: the Murmur this device opens, as one row, and the way to let go
// of it. A device that knows several shows them all, a check on the one it
// opens; a tap on another opens that one instead, and it keeps the rest.
// Forgetting sits by itself under the rows, as iOS puts "Forget This
// Network", well away from the buttons that go on; it asks first, and is for
// the one this device opens now.

export function ThisDevice({
  murmurs,
  current,
  device,
  standing,
  onOpen,
  onForget,
}: {
  /** The Murmurs this device knows. */
  murmurs: Murmur[]
  /** The one it opens. */
  current: Murmur
  device?: Device
  /** How the one it opens stands, when that's why the page is showing ("Isn’t answering"): said on its row. */
  standing?: string
  /** Opens another of them; rejects when the app couldn't. */
  onOpen: (murmur: Murmur) => Promise<unknown>
  /** Forgets the one it opens; rejects when the app couldn't. */
  onForget: () => Promise<unknown>
}) {
  const [opening, setOpening] = useState<string>()
  const [failed, setFailed] = useState<'open' | 'forget'>()
  const words = forgetWords(device)
  const several = murmurs.length > 1

  const open = async (murmur: Murmur) => {
    if (opening) return
    setFailed(undefined)
    setOpening(murmur.id)
    try {
      await onOpen(murmur)
    } catch {
      setOpening(undefined)
      setFailed('open')
    }
  }

  return (
    <div className="animate-rise [animation-delay:120ms]">
      <ListGroup>
        {murmurs.map((murmur) => {
          const { title, detail } = murmurWords(murmur, murmurs.length)
          const mine = murmur.id === current.id
          return (
            <ListRow
              key={murmur.id}
              // A computer, wherever it is: where it lives is its name's to say, never a guess drawn as an Umbrel.
              icon={<IconChip icon={ServerIcon} size={29} />}
              title={title}
              subtitle={
                mine && standing ? (
                  <>
                    <span className="font-medium text-warning">{standing}</span>
                    {detail && ` · ${detail}`}
                  </>
                ) : (
                  detail
                )
              }
              // The one it opens is shown, not said: a check, as in any list where one of several is chosen.
              trailing={
                !several ? undefined : opening === murmur.id ? (
                  <Spinner size={16} />
                ) : mine ? (
                  <Check size={18} strokeWidth={2.5} className="flex-none text-accent" aria-label="Open now" />
                ) : undefined
              }
              onClick={several && !mine ? () => void open(murmur) : undefined}
            />
          )
        })}
      </ListGroup>
      <Note tone="danger">{failed === 'open' && openProblem}</Note>
      <ConfirmCard
        className="mt-8"
        {...words}
        onConfirm={async () => {
          setFailed(undefined)
          try {
            await onForget()
          } catch (e) {
            setFailed('forget')
            throw e
          }
        }}
      />
      <Note tone="danger">{failed === 'forget' && 'Couldn’t forget it. Try again.'}</Note>
    </div>
  )
}
