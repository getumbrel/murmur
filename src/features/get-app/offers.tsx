import { useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { X } from 'lucide-react'
import { MurmurMark } from '@/ui/brand'
import { PhoneIcon } from '@/ui/icons'
import { isNative } from '@/lib/native'
import { useMedia } from '@/lib/use-media'
import { useAnywhere } from '@/state/anywhere'
import { APP_STORE_LINKS } from '@shared/native-app'
import { openGetApp } from './get-app-sheet'
import { phoneBanner, pocketCard, storesOpen } from './where'
import { bannerWords, pocketWords } from './words'

// The two quiet ways Murmur offers its own app: a card at the foot of the
// wide sidebar, which opens Get the app (code to the store, then Add a
// device), and on a phone's browser a slim banner at the top of Home, which
// goes straight to that phone's store. Neither is drawn until Murmur's server
// has said Devices can be had here and the app can be got (where.ts), and
// never inside the app.

const ease = [0.16, 1, 0.3, 1] as const

/** "Murmur in your pocket": at the sidebar's foot, above its signature, until a device has been added. */
export function PocketCard() {
  const anywhere = useAnywhere().data
  const show = pocketCard(anywhere, isNative)
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.div
          key="pocket"
          className="flex-none overflow-hidden"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1, transition: { height: { type: 'spring', duration: 0.45, bounce: 0 }, opacity: { duration: 0.3, delay: 0.1 } } }}
          // A device has arrived: it folds away under the list as the list takes its room.
          exit={{ height: 0, opacity: 0, transition: { height: { type: 'spring', duration: 0.4, bounce: 0, delay: 0.08 }, opacity: { duration: 0.18, ease } } }}
        >
          <div className="px-2 pt-2">
            <button
              type="button"
              onClick={() => openGetApp(storesOpen(anywhere))}
              className="pressable flex w-full items-center gap-3 rounded-xl bg-fill-1 py-2.5 pr-3 pl-2.5 text-left select-none transition-colors duration-150 hover:bg-fill-2 focus-visible:-outline-offset-2 active:bg-fill-2"
            >
              {/* Centred on the Buddies' 40px column, as All agents' glyph is. */}
              <span className="grid w-10 flex-none place-items-center text-accent">
                <PhoneIcon size={22} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-footnote font-semibold tracking-[-0.01em] text-ink">{pocketWords.title}</span>
                <span className="block text-caption text-pretty text-ink-2">{pocketWords.line(storesOpen(anywhere))}</span>
              </span>
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/** Closed for this visit: it comes back on the next one. */
const CLOSED = 'murmur:app-banner-closed'
const closedThisVisit = () => {
  try {
    return sessionStorage.getItem(CLOSED) === '1'
  } catch {
    return false
  }
}

/** "Get Murmur's app": at the top of Home, in a phone's browser. */
export function AppBanner() {
  const anywhere = useAnywhere().data
  const touch = useMedia('(pointer: coarse)')
  const [closed, setClosed] = useState(closedThisVisit)
  const store = phoneBanner({ userAgent: navigator.userAgent, touch, native: isNative, anywhere, closed })
  const close = () => {
    setClosed(true)
    try {
      sessionStorage.setItem(CLOSED, '1')
    } catch {
      // Private mode: it's closed until the page is.
    }
  }

  return (
    <AnimatePresence initial={false}>
      {store && (
        <motion.div
          key="banner"
          className="overflow-hidden"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1, transition: { height: { type: 'spring', duration: 0.45, bounce: 0 }, opacity: { duration: 0.3, delay: 0.08 } } }}
          exit={{ height: 0, opacity: 0, transition: { height: { type: 'spring', duration: 0.38, bounce: 0 }, opacity: { duration: 0.16, ease } } }}
        >
          <aside aria-label={bannerWords.title} className="px-5 pt-1 pb-3">
            <div className="flex items-center gap-2 rounded-2xl bg-fill-1 py-2.5 pr-2.5 pl-1.5 ring-[0.5px] ring-line ring-inset">
              <button
                type="button"
                aria-label={bannerWords.close}
                onClick={close}
                className="pressable relative -mr-1 grid size-7 flex-none place-items-center rounded-full text-ink-3 before:absolute before:-inset-2 before:content-[''] hover:bg-fill-2 hover:text-ink-2"
              >
                <X size={15} strokeWidth={2.25} />
              </button>
              {/* The app's icon, as it'll sit on the phone. */}
              <span className="flex-none overflow-hidden rounded-[8px] ring-[0.5px] ring-line">
                <MurmurMark tile size={34} label="" />
              </span>
              {/* Small, as a phone's own app banners are; the line wraps sooner than it's cut short. */}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-footnote font-semibold tracking-[-0.01em]">{bannerWords.title}</span>
                <span className="block text-caption leading-snug text-ink-2">{bannerWords.line}</span>
              </span>
              <a
                href={APP_STORE_LINKS[store]}
                target="_blank"
                rel="noopener noreferrer"
                className="pressable touch-target relative inline-flex h-8 flex-none items-center rounded-full bg-accent px-3.5 text-footnote font-semibold tracking-[-0.01em] text-accent-ink select-none hover:brightness-105 active:brightness-95"
              >
                {bannerWords.action}
              </a>
            </div>
          </aside>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
