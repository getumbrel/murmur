// A newer Murmur takes the app offer's place at the top of Home on a phone
// and at the foot of the wide sidebar. Both go away once it's installed.

import { linkOut } from '@/lib/device'
import { murmurInStore } from '@/state/update'
import { AppTile, OfferBanner, OfferCard } from '@/features/home/offer'
import { updateBannerWords, updateCardWords } from './words'

export function UpdateBanner({ onClose }: { onClose: () => void }) {
  return <OfferBanner words={updateBannerWords} link={linkOut(murmurInStore())} onClose={onClose} update />
}

export function UpdateCard() {
  return <OfferCard words={updateCardWords} glyph={<AppTile size={30} update />} link={linkOut(murmurInStore())} />
}
