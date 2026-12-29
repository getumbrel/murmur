import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, ChevronRight } from 'lucide-react'
import { ListGroup } from '@/ui/list'
import { PhoneIcon } from '@/ui/icons'
import { isNative, native, NATIVE_PAGE } from '@/lib/native'
import { APP_LATEST, olderThan } from '@shared/native-app'
import { Tile } from '@/features/settings/page'
import { relay } from './relay'
import { screenWords, thisDeviceTitle, updateOffer } from './words'

/**
 * Settings, inside Murmur's own app only (iPhone or Android): which Murmur this device opens,
 * and the way to the app's own page, where it can open another or let go of this one. It's
 * the device's, like Appearance and Notifications beside it, and nothing to do
 * with Settings › Server, which is where Hermes runs. A real link: the app
 * sees where it leads and shows its own page (shell.tsx) in Murmur's place.
 * Named as that page is, so the row and where it goes read as one thing.
 */
export function ThisDeviceSetting() {
  const { data } = useQuery({ queryKey: ['native', 'state'], queryFn: relay.state, enabled: isNative, staleTime: 60_000, retry: false })
  // A browser, or a build of the app that can't say: no row.
  if (!isNative || !data?.murmur) return null
  // A newer app is out than the one this is: offered here, quietly, where the app knows the way to it.
  const update = native && olderThan(native.version, APP_LATEST[native.platform]) ? native.update : undefined
  return (
    <ListGroup>
      <a
        href={NATIVE_PAGE}
        data-has-icon=""
        className="flex min-h-13 w-full items-center gap-3 px-4 py-2.5 transition-colors select-none hover:bg-fill-1 focus-visible:-outline-offset-2 active:bg-fill-2"
      >
        <span className="flex size-7 flex-none items-center justify-center">
          <Tile>
            <PhoneIcon size={19} />
          </Tile>
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body">{thisDeviceTitle(data.app.device, data.murmurs.length)}</span>
          {data.murmur.name && <span className="block truncate text-footnote text-ink-2">{data.murmur.name}</span>}
        </span>
        <ChevronRight size={18} className="-mr-1.5 flex-none text-ink-3" />
      </a>
      {update && (
        <button
          type="button"
          onClick={() => update.call(native)}
          className="flex min-h-13 w-full items-center gap-3 px-4 py-2.5 text-left transition-colors select-none hover:bg-fill-1 focus-visible:-outline-offset-2 active:bg-fill-2"
        >
          {/* (In line with the row above's words, past its icon.) */}
          <span className="size-7 flex-none" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-body text-accent">{screenWords('update-app', { device: data.app.device }).title}</span>
            <span className="block truncate text-footnote text-ink-2">{updateOffer}</span>
          </span>
          <ArrowUpRight size={18} className="-mr-1 flex-none text-ink-3" aria-hidden />
        </button>
      )}
    </ListGroup>
  )
}
