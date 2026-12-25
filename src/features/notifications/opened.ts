// A place opened from outside the page in Murmur's iPhone and Android apps: a tapped notification, New chat on the Home
// Screen. The page that's there takes it (`preventDefault()`) and goes there itself, at once. When it doesn't, the app
// loads the page anew there: a Murmur from before this, or a page that has to be loaded anew.

import { HERMES_PARAM, hermesIds, hrefHere } from '@/hermes/instance'
import { served } from '@/lib/anew'

/** What lies over the screens (a sheet, a photo, a question) and wouldn't go with them. (A call does: it's part of its chat.) */
const OVER = '[role="dialog"]:not(.talk), [role="alertdialog"], [role="menu"]'

/** Murmur has been updated since this page loaded: loaded anew, it's the new one. */
let updated = false

async function look() {
  const version = (await served())?.version
  if (version) updated = version !== __MURMUR_VERSION__
}

/** It's from a Hermes added on another device since this page loaded, which would read it as the first one's. */
function unknown(href: string) {
  const hermes = new URL(href, location.origin).searchParams.get(HERMES_PARAM)
  return !!hermes && !hermesIds().includes(hermes)
}

export function onOpened(go: (href: string) => void) {
  const opened = (event: Event) => {
    const href = (event as CustomEvent<string>).detail
    if (updated || unknown(href) || document.querySelector(OVER)) return
    go(hrefHere(href))
    event.preventDefault()
    void look()
  }
  window.addEventListener('murmur:open', opened)
  return () => window.removeEventListener('murmur:open', opened)
}
