import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Plus } from 'lucide-react'
import { ListGroup, ListRow } from '@/ui/list'
import { Spinner } from '@/ui/spinner'
import { Toggle } from '@/ui/toggle'
import { AnywhereIcon, PhoneIcon } from '@/ui/icons'
import { isNative, native } from '@/lib/native'
import { useAnywhere, useAnywhereActions, type Phone } from '@/state/anywhere'
import { ask } from '@/features/settings/ask'
import { Tile } from '@/features/settings/page'
import { relay } from '@/features/native/relay'
import { androidDevice, thisDevice } from '@/features/native/words'
import { AddPhoneSheet } from './add-phone-sheet'
import { keptWords, phoneWords, WHAT_IT_IS } from './words'

// Settings → Anywhere: using Murmur away from home. One switch, and under it,
// while it's on, the phones that may come in and the way to add one. A phone
// at home adds itself (Murmur's own app does, the first time it opens
// Murmur there), so most people only ever meet the switch and their own
// phone's name. Where this Murmur can't do it (the desktop app), Settings has
// no row for it and this page says so.

/** While the page is open, who's here is asked again this often. */
const LOOK_MS = 10_000

export function AnywhereSection() {
  const anywhere = useAnywhere({ every: LOOK_MS })
  const { turn, forget } = useAnywhereActions()
  const [pending, setPending] = useState<boolean | null>(null)
  const [adding, setAdding] = useState(false)
  const mine = useThisDevice()

  if (anywhere.isPending) {
    return (
      <div className="grid min-h-40 place-items-center text-ink-3">
        <Spinner />
      </div>
    )
  }
  const data = anywhere.data
  if (!data?.available) {
    return <p className="px-4 text-subhead text-pretty text-ink-2">{data ? 'This Murmur can’t be used away from home.' : 'Can’t reach Murmur. Check your connection, then try again.'}</p>
  }
  const on = pending ?? data.on

  const change = async (next: boolean) => {
    if (pending !== null) return
    setPending(next)
    try {
      await turn.mutateAsync(next)
    } catch {
      toast.error(`Couldn’t turn Anywhere ${next ? 'on' : 'off'}. Try again.`)
    } finally {
      setPending(null)
    }
  }

  const remove = async (phone: Phone) => {
    const yes = await ask({
      title: `Remove ${phone.name}?`,
      body: 'It won’t reach Murmur away from home until you add it again.',
      action: 'Remove',
      destructive: true,
    })
    if (!yes) return
    try {
      await forget.mutateAsync(phone.id)
      toast(`Removed ${phone.name}`)
    } catch {
      toast.error(`Couldn’t remove ${phone.name}. Try again.`)
    }
  }

  return (
    <>
      <ListGroup
        footer={
          <>
            {WHAT_IT_IS}
            {!on && keptWords(data.phones.length) && ` ${keptWords(data.phones.length)}`}
          </>
        }
      >
        <ListRow
          icon={
            <Tile>
              <AnywhereIcon size={19} />
            </Tile>
          }
          title="Anywhere"
          trailing={<Toggle label="Anywhere" checked={on} onChange={(next) => void change(next)} />}
        />
      </ListGroup>

      {on && data.phones.length > 0 && (
        <ListGroup title="Phones">
          {data.phones.map((phone) => {
            const words = phoneWords(phone, { mine: phone.id === mine.id ? mine.name : undefined })
            return (
              <ListRow
                key={phone.id}
                icon={
                  <Tile>
                    <PhoneIcon size={19} />
                  </Tile>
                }
                title={phone.name}
                subtitle={
                  <>
                    {words.lead && <span className={words.here ? 'font-medium text-success' : undefined}>{words.lead}</span>}
                    {words.lead && ' · '}
                    {words.rest}
                  </>
                }
                detail="Remove"
                onClick={() => void remove(phone)}
              />
            )
          })}
        </ListGroup>
      )}

      {on && (
        <ListGroup footer="A phone adds itself the first time Murmur’s app opens at home.">
          <ListRow
            icon={
              <Tile>
                <Plus size={16} strokeWidth={2.25} />
              </Tile>
            }
            title={<span className="text-accent">Add a phone</span>}
            onClick={() => setAdding(true)}
          />
        </ListGroup>
      )}

      <AddPhoneSheet open={adding && on} onOpenChange={setAdding} />
    </>
  )
}

/**
 * In Murmur's own app (iPhone or Android): this device's own id among the
 * phones, and the app's word for the device ("this iPhone", "this phone").
 * The relay says which device it is; until it has, Android's web view says
 * whether it's a phone or a tablet. In a browser, neither.
 */
export function useThisDevice() {
  const id = native?.anywhere?.id?.toLowerCase()
  const { data } = useQuery({ queryKey: ['native', 'state'], queryFn: relay.state, enabled: isNative && !!id, staleTime: 60_000, retry: false })
  return { id, name: thisDevice(data?.app.device ?? (native?.platform === 'android' ? androidDevice(navigator.userAgent) : undefined)) }
}
