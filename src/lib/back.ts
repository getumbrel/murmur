// Android's Back, the gesture or the button. What's open over the screen closes first, as it does with Escape: a sheet
// steps back and then goes, a menu or a photo goes, a call folds up, a search ends. Then Back goes through the screens
// that were open before this one, and from one opened by itself (a notification's chat) up, as the chevron on it does.
// Only from Home does it leave Murmur.
//
// Android shows where Back leads while the finger is still on its way, so Murmur's app is told beforehand whether the next
// one is the page's (`back` on the bridge, src/lib/native.ts), and hands that one over as `murmur:back`.

import { native } from './native'
import { backKey } from './use-escape'

/** What closes with Escape. `data-over` is for what has no role that says so. */
const LAYER = ':is([role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-over])'
/** The way back drawn on the screen (src/ui/bar.tsx), not on one waiting beneath it. */
const UP = '[data-up]:not([inert] *)'
const EITHER = `${LAYER}, ${UP}`

// (A sheet on its way out isn't open any more.)
const open = () => !!document.querySelector(`${LAYER}:not([data-state="closed"])`)
const up = () => document.querySelector<HTMLElement>(UP)

/**
 * Hears Back from now on, and keeps the app told whose the next one is. `screens` are the ones there have been
 * (src/lib/transitions.ts): the app's own page has only the one.
 */
export function hearBack(screens?: Pick<typeof import('./transitions'), 'previous' | 'onMove'>) {
  const tell = native?.back
  if (!tell) return

  /** False when there's nothing left to go back from. */
  const goBack = () => {
    // (Escape says it was taken as any key does, by having its default prevented.)
    if (open() && !(document.activeElement ?? document.body).dispatchEvent(backKey())) return true
    if (screens?.previous()) {
      history.back()
      return true
    }
    const way = up()
    way?.click()
    return !!way
  }
  addEventListener('murmur:back', (e) => {
    if (goBack()) e.preventDefault()
  })

  let ours = false
  const look = () => {
    const now = open() || !!screens?.previous() || !!up()
    if (now === ours) return
    ours = now
    tell(now)
  }
  screens?.onMove(look)
  // (Only what comes or goes with one of these in it counts: the words of a reply arriving never have the page searched.)
  const has = (node: Node) => node instanceof Element && (node.matches(EITHER) || !!node.querySelector(EITHER))
  new MutationObserver((changes) => {
    if (changes.some((c) => [...c.addedNodes, ...c.removedNodes].some(has))) look()
  }).observe(document.body, { childList: true, subtree: true })
  look()
}
