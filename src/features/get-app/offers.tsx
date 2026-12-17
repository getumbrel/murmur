import { useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { PhoneIcon } from '@/ui/icons'
import { isNative } from '@/lib/native'
import { useMedia } from '@/lib/use-media'
import { useAnywhere } from '@/state/anywhere'
import { useMurmurUpdate } from '@/state/update'
import { OfferBanner, OfferCard } from '@/features/home/offer'
import { UpdateBanner, UpdateCard } from '@/features/update/nudge'
import { APP_STORE_LINKS, type AppStore } from '@shared/native-app'
import { openGetApp } from './get-app-sheet'
import { phoneBanner, pocketCard } from './where'
import { bannerWords, pocketWords } from './words'

// The two quiet ways Murmur offers its own app: a card at the foot of the
// wide sidebar, which opens Get the app (code to the store, then Add a
// device), and on a phone's browser a slim banner at the top of Home, which
// goes straight to that phone's store. Neither is drawn until Murmur's server
// has said Devices can be had here (where.ts), and never inside the app.
// A newer Murmur in the Umbrel's App Store takes their place, inside the app
// too (features/update).

/** "Murmur in your pocket" opens Get the app, until a device has been added. */
function PocketCard() {
  return <OfferCard words={pocketWords} glyph={<PhoneIcon size={22} />} onClick={openGetApp} />
}

export function SidebarOffer() {
  const newer = useMurmurUpdate()
  const anywhere = useAnywhere().data
  return (
    <AnimatePresence initial={false} mode="wait">
      {newer ? <UpdateCard key="update" /> : pocketCard(anywhere, isNative) && <PocketCard key="pocket" />}
    </AnimatePresence>
  )
}

/** Closed for this visit. For an update, only the version that was on offer. */
function useClosedBanner(key: string) {
  const [closed, setClosed] = useState(() => {
    try {
      return sessionStorage.getItem(key)
    } catch {
      return null
    }
  })
  const close = (value: string) => {
    setClosed(value)
    try {
      sessionStorage.setItem(key, value)
    } catch {
      // Private mode: it's closed until the page is.
    }
  }
  return [closed, close] as const
}

/** "Get Murmur's app" goes straight to that phone's store. */
function AppBanner({ store, onClose }: { store: AppStore; onClose: () => void }) {
  const link = { href: APP_STORE_LINKS[store], target: '_blank', rel: 'noopener noreferrer' }
  return <OfferBanner words={bannerWords} link={link} onClose={onClose} />
}

export function HomeBanner() {
  const newer = useMurmurUpdate()
  const anywhere = useAnywhere().data
  const touch = useMedia('(pointer: coarse)')
  const [closed, close] = useClosedBanner('murmur:app-banner-closed')
  const [dismissed, dismiss] = useClosedBanner('murmur:update-banner-closed')
  const store = phoneBanner({ userAgent: navigator.userAgent, touch, native: isNative, anywhere, closed: closed === '1' })

  return (
    <AnimatePresence initial={false} mode="wait">
      {newer
        ? newer !== dismissed && <UpdateBanner key="update" onClose={() => dismiss(newer)} />
        : store && <AppBanner key="banner" store={store} onClose={() => close('1')} />}
    </AnimatePresence>
  )
}
