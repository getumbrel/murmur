import { useSyncExternalStore } from 'react'
import { deviceChoice } from '@/lib/device-choice'

// Light, dark, or whatever the device is set to.
//
// <html data-theme="light|dark"> forces one; no attribute follows the system.
// The tokens in styles.css (and brand.css, buddy.css) read it that way.

export type ThemePref = 'system' | 'light' | 'dark'

/** Fired on window when the theme changes, for surfaces that copy the tokens (inline previews). */
export const THEME_EVENT = 'murmur:theme'

/** The browser chrome around the app: the same colours as --bg. */
const CHROME = { light: '#fbfbfa', dark: '#0b0b0c' } as const

function apply(pref: ThemePref) {
  const root = document.documentElement
  // Swap in one frame: colour transitions (bars, rows) would otherwise fade
  // through each other at different speeds.
  const still = document.createElement('style')
  still.textContent = '*,*::before,*::after{transition:none!important}'
  document.head.append(still)
  if (pref === 'system') delete root.dataset.theme
  else root.dataset.theme = pref
  // The desktop window's own chrome (background, caption buttons) follows too.
  window.murmurDesktop?.setTheme?.(pref)
  void getComputedStyle(root).color
  requestAnimationFrame(() => requestAnimationFrame(() => still.remove()))
  // Each theme-color meta answers for its own scheme unless one is forced.
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const scheme = pref !== 'system' ? pref : meta.media.includes('dark') ? 'dark' : 'light'
    meta.content = CHROME[scheme]
  }
  const scheme = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')
  if (scheme) scheme.content = pref === 'system' ? 'light dark' : pref
  window.dispatchEvent(new Event(THEME_EVENT))
}

export const useTheme = deviceChoice<ThemePref>('murmur:theme', ['system', 'light', 'dark'], 'system', apply)

/** Whether Murmur is drawn dark right now: the choice made here, else the device's. */
export function useDark() {
  const [pref] = useTheme()
  const system = useSyncExternalStore(
    subscribeScheme,
    () => matchMedia(DARK).matches,
    () => false,
  )
  return pref === 'dark' || (pref === 'system' && system)
}

const DARK = '(prefers-color-scheme: dark)'
const subscribeScheme = (l: () => void) => {
  const list = matchMedia(DARK)
  list.addEventListener('change', l)
  return () => list.removeEventListener('change', l)
}
