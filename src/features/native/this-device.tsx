import { useState } from 'react'
import { ConfirmCard } from '@/ui/confirm-card'
import { ListGroup, ListRow } from '@/ui/list'
import { Note } from '@/features/connection/fields'
import { Picture } from './found'
import type { Device, Found } from './relay'
import { anywhereWords, forgetWords, murmurWords } from './words'

// "This iPhone's Murmur" (or "This phone's Murmur"), from Murmur's own Settings: which Murmur this device
// opens, as one row, and the way to let go of it. Forgetting sits by itself
// under the row, as iOS puts "Forget This Network", well away from the
// buttons that go on; it asks first, and changes nothing on the Murmur itself.

export function ThisDevice({
  server,
  device,
  onForget,
}: {
  server: Pick<Found, 'host' | 'where'> & { anywhere?: boolean }
  device?: Device
  /** Forgets it; rejects when the app couldn't. */
  onForget: () => Promise<unknown>
}) {
  const [failed, setFailed] = useState(false)
  const { title, detail } = murmurWords(server)
  const words = forgetWords(device)
  return (
    <div className="animate-rise [animation-delay:120ms]">
      <ListGroup>
        <ListRow icon={<Picture where={server.where} size={29} />} title={title} subtitle={detail} />
      </ListGroup>
      {/* Learned at home without a word, so it's said once, here, where someone would look. */}
      {server.anywhere && server.where !== 'anywhere' && <p className="mt-2 px-4 text-footnote text-ink-2">{anywhereWords}</p>}
      <ConfirmCard
        className="mt-8"
        {...words}
        onConfirm={async () => {
          setFailed(false)
          try {
            await onForget()
          } catch (e) {
            setFailed(true)
            throw e
          }
        }}
      />
      <Note tone="danger">{failed && 'Couldn’t forget it. Try again.'}</Note>
    </div>
  )
}
