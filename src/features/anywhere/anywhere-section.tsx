import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Plus } from 'lucide-react'
import { ListGroup, ListRow } from '@/ui/list'
import { Spinner } from '@/ui/spinner'
import { PhoneIcon } from '@/ui/icons'
import { isNative, native } from '@/lib/native'
import { useAnywhere, useAnywhereActions, type Phone } from '@/state/anywhere'
import { ask } from '@/features/settings/ask'
import { Tile } from '@/features/settings/page'
import { relay } from '@/features/native/relay'
import { androidDevice, thisDevice } from '@/features/native/words'
import { AddPhoneSheet } from './add-phone-sheet'
import { desktop } from '@/lib/desktop'
import { storesOpen } from '@/features/get-app/where'
import { phoneWords, whatItIs } from './words'

// Settings → Devices: the phones and tablets Murmur's own app runs on, and
// the way to add one, a code the device scans. One list and nothing to turn
// on: adding the first device is what starts it (in the code it's Anywhere,
// docs/ANYWHERE.md), and removing one is how it's taken back. In the desktop
// app it works only while the computer is awake and Murmur is open, and the
// words under the list say so. Where this Murmur can't do it at all (no
// library for this machine, an Intel Mac's desktop app among them), Settings
// has no row for it and this page says so.

/** While the page is open, who's here is asked again this often. */
const LOOK_MS = 10_000

export function AnywhereSection() {
  const anywhere = useAnywhere({ every: LOOK_MS })
  const { turn, forget } = useAnywhereActions()
  const [starting, setStarting] = useState(false)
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
    return <p className="px-4 text-subhead text-pretty text-ink-2">{data ? 'Murmur’s app can’t connect to this Murmur.' : 'Can’t reach Murmur. Check your connection, then try again.'}</p>
  }

  /** Adding a device is what starts it: where it isn't on yet, the same tap turns it on. */
  const add = async () => {
    if (starting) return
    if (!data.on) {
      setStarting(true)
      try {
        await turn.mutateAsync(true)
      } catch {
        toast.error('Couldn’t get a code. Try again.')
        return
      } finally {
        setStarting(false)
      }
    }
    setAdding(true)
  }

  const remove = async (phone: Phone) => {
    const yes = await ask({
      title: `Remove ${phone.name}?`,
      body: 'It won’t open this Murmur until you add it again.',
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
      <ListGroup footer={whatItIs(desktop?.platform, storesOpen(data))}>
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
        <ListRow
          icon={
            <Tile>
              <Plus size={16} strokeWidth={2.25} />
            </Tile>
          }
          title={<span className={starting ? 'text-ink-3' : 'text-accent'}>Add a device</span>}
          trailing={starting ? <Spinner size={16} /> : undefined}
          onClick={starting ? undefined : () => void add()}
        />
      </ListGroup>

      <AddPhoneSheet open={adding && data.on} onOpenChange={setAdding} />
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
