import { useEffect, useSyncExternalStore } from 'react'
import { ios, standalone } from '@/lib/device'
import { WIDE } from '@/lib/use-media'

/**
 * How much of a 100dvh screen the on-screen keyboard covers, in px, measured
 * once for the whole app. While it's up, <html> carries `data-keyboard` and
 * `--keyboard`, and a screen with a composer takes `calc(100dvh -
 * var(--keyboard))` (the `keyboard:` variant), so the composer sits right on
 * the keyboard.
 *
 * What's left above the keyboard is the visual viewport, and 100dvh doesn't
 * move when the keyboard comes up: older iOS lays the keyboard over the page,
 * iOS 26 shrinks the window instead. Either way the browser scrolls the page
 * to keep the field in view, taking the header with it, so while the keyboard
 * is up the page is only as tall as the screen and sits at the top.
 *
 * iOS doesn't always say when the keyboard goes: a hidden page hears nothing
 * (leave the app with the keyboard up), and a Home Screen app can hear about
 * it mid-animation and never again. A keyboard kept on iOS's last word leaves
 * the composer floating halfway up an empty screen. So it's only ever up while
 * you're typing in something, and it's measured again whenever the page comes
 * back, focus moves, or the keyboard has had time to settle.
 */
export function useKeyboardInset() {
  return useSyncExternalStore(subscribe, current, none)
}

/** Follows the keyboard for a sheet that stands on it (`over-keys` in styles.css), what's being typed still in sight. */
export function OverKeys() {
  const keyboard = useKeyboardInset()
  useEffect(() => {
    const field = document.activeElement
    if (keyboard > 0 && field instanceof HTMLInputElement) field.scrollIntoView({ block: 'nearest' })
  }, [keyboard])
  return null
}

let inset = 0
const current = () => inset
const none = () => 0
const listeners = new Set<() => void>()
let unwatch: (() => void) | undefined

function subscribe(listener: () => void) {
  listeners.add(listener)
  unwatch ??= watch()
  return () => {
    listeners.delete(listener)
    if (listeners.size) return
    unwatch?.()
    unwatch = undefined
  }
}

// Longer than the keyboard takes to come up or go away.
const SETTLE_MS = 500
const MIN_KEYBOARD = 150
// Taller than any toolbar the keys wear, shorter than what a fold takes.
const MAX_TOOLBAR = 80

/** The app can see the keyboard's toolbar even when WebKit reports only the keys.
 * Both heights start at the top of the screen, so the same space is never taken twice. */
export function keyboardInset(full: number, visible: number, scale: number, nativeTop: number) {
  // Between displays WebKit can report a zero or negative height and leave it there.
  const viewport = visible > 0 ? visible : full
  // On folding shut the viewport can lose more than the keyboard: a third of
  // it again the first time, half the next. More than a toolbar is missing
  // room, not a toolbar. Trust the docked guide, but not one still sliding up
  // from the bottom of the window.
  let bottom = viewport
  if (nativeTop > 0 && full - nativeTop > MIN_KEYBOARD) {
    bottom = nativeTop - viewport > MAX_TOOLBAR ? nativeTop : Math.min(viewport, nativeTop)
  }
  const covered = full - bottom
  // Smaller gaps are browser chrome settling, and pinch zoom isn't a keyboard.
  return covered > MIN_KEYBOARD && scale < 1.01 ? Math.round(covered) : 0
}

/** A sheet that does shrink to stand on the keys (styles.css), so it needs the page where it was. */
const OVER_KEYS = '.over-keys'

function watch() {
  const vv = window.visualViewport
  if (!vv) return () => {}
  const full = document.createElement('div')
  full.style.cssText = 'position:fixed;top:0;height:100dvh;width:0;visibility:hidden;pointer-events:none'
  document.body.append(full)

  // The Home Screen app can lose the keys but keep their toolbar when the
  // connection form changes layout. End editing with the old display.
  const layout = ios && standalone() ? matchMedia(WIDE) : null
  const endEditing = () => {
    const field = document.activeElement
    if (field instanceof HTMLInputElement && field.closest('[data-keyboard-fields]')) field.blur()
  }
  layout?.addEventListener('change', endEditing)

  const measure = () => {
    const top = parseFloat(document.documentElement.style.getPropertyValue('--keyboard-top'))
    set(typing() ? keyboardInset(full.offsetHeight, vv.height, vv.scale, top) : 0)
    // Connect keeps its action outside the scrollable instructions. Once the keyboard has
    // settled, reveal the field within those instructions, including its label and any error.
    const field = document.activeElement
    const column = field?.closest('[data-keyboard-fields]')
    // On return iOS can pan the page a toolbar's height *after* reporting the final
    // keyboard size. These screens scroll inside their own bounds, never as a page.
    if (inset && vv.pageTop > 0 && (column || field?.matches('[data-composer]') || field?.closest(OVER_KEYS))) {
      window.scrollTo(0, 0)
      // Android can bring the field into view before the page has shrunk to fit, by moving
      // what's seen within a page that never scrolled: the header is off the top, with empty
      // room under the field. Scrolling the page can't undo that. Showing its top does.
      if (vv.offsetTop > 0) document.documentElement.scrollIntoView()
    }
    if (inset && column && field) {
      const box = column.getBoundingClientRect()
      const input = field.getBoundingClientRect()
      if (input.top < box.top + 24 || input.bottom > box.bottom - 24) {
        column.scrollTop += (input.top + input.bottom - box.top - box.bottom) / 2
      }
    }
  }
  let frame = 0
  let settle = 0
  const update = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(measure)
    clearTimeout(settle)
    settle = window.setTimeout(measure, SETTLE_MS)
  }

  // Right away: a screen that replaces another with the keyboard up takes its place at once.
  measure()
  update()
  vv.addEventListener('resize', update)
  vv.addEventListener('scroll', update)
  addEventListener('resize', update)
  addEventListener('pageshow', update)
  document.addEventListener('visibilitychange', update)
  document.addEventListener('focusin', update)
  document.addEventListener('focusout', update)
  // 100dvh itself can settle a beat after the keyboard does.
  const ro = new ResizeObserver(update)
  ro.observe(full)
  return () => {
    cancelAnimationFrame(frame)
    clearTimeout(settle)
    layout?.removeEventListener('change', endEditing)
    vv.removeEventListener('resize', update)
    vv.removeEventListener('scroll', update)
    removeEventListener('resize', update)
    removeEventListener('pageshow', update)
    document.removeEventListener('visibilitychange', update)
    document.removeEventListener('focusin', update)
    document.removeEventListener('focusout', update)
    ro.disconnect()
    full.remove()
    set(0)
  }
}

function set(next: number) {
  if (next === inset) return
  inset = next
  const root = document.documentElement
  if (next) {
    root.style.setProperty('--keyboard', `${next}px`)
    root.dataset.keyboard = ''
    // The page gets no taller than what's left, so there's nothing to scroll away to. A sheet stays its height,
    // though: the browser has moved the page to show the field being typed in, and that's where it stays.
    if (!document.activeElement?.closest(`[data-sheet]:not(${OVER_KEYS})`)) window.scrollTo(0, 0)
  } else {
    root.style.removeProperty('--keyboard')
    delete root.dataset.keyboard
  }
  listeners.forEach((listener) => listener())
}

// Fields that don't bring up a keyboard to type in.
const KEYLESS = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'])

/** Whether something you type into has focus: the only time the keyboard can be up. */
function typing() {
  let el = document.activeElement
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement
  if (el instanceof HTMLTextAreaElement) return !el.readOnly
  if (el instanceof HTMLInputElement) return !el.readOnly && !KEYLESS.has(el.type)
  // A page inside this one (a preview, an agent's browser) keeps its own focus.
  return el instanceof HTMLIFrameElement || (el instanceof HTMLElement && el.isContentEditable)
}
