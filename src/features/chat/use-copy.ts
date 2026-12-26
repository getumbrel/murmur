import { useCallback, useEffect, useRef, useState } from 'react'
import { haptic } from '@/lib/haptics'

/**
 * Put text on the clipboard. Murmur is often served over plain http (e.g.
 * umbrel.local), where `navigator.clipboard` doesn't exist; there it falls
 * back to the browser's own copy command. Resolves false if neither worked.
 * The text can be a promise of it, for text that takes a moment to get.
 */
export async function copyText(text: string | Promise<string>) {
  if (typeof text !== 'string') {
    // Text that's still on its way: the browser is promised it now, while the tap that asked still counts.
    if (window.isSecureContext && navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
      try {
        const blob = text.then((t) => new Blob([t], { type: 'text/plain' }))
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })])
        return true
      } catch {
        /* fall through */
      }
    }
    try {
      text = await text
    } catch {
      return false
    }
  }
  if (window.isSecureContext && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      /* fall through */
    }
  }
  return copyByCommand(text)
}

/**
 * The browser's own copy command, handed the text as it asks what to copy. Nothing is selected for it and the focus
 * stays where it is. (From a sheet, a hidden field to copy from can't work: the sheet takes the focus straight back,
 * and the command copies nothing.) That it asked is what says it copied, not its answer: that's yes with nothing
 * copied, and in Safari no with this copied.
 */
function copyByCommand(text: string) {
  let asked = false
  const give = (e: ClipboardEvent) => {
    e.preventDefault()
    e.stopImmediatePropagation()
    e.clipboardData?.setData('text/plain', text)
    asked = true
  }
  // With nothing selected, Safari asks only a page that says it has something to copy.
  const offer = (e: Event) => e.preventDefault()
  document.addEventListener('beforecopy', offer, true)
  document.addEventListener('copy', give, true)
  try {
    document.execCommand('copy')
  } catch {
    /* it didn't ask */
  }
  document.removeEventListener('beforecopy', offer, true)
  document.removeEventListener('copy', give, true)
  return asked
}

/** Copy text to the clipboard; `copied` stays true briefly for feedback. */
export function useCopy() {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const copy = useCallback(async (text: string) => {
    if (!(await copyText(text))) return false
    // Copied: felt as the check appears.
    haptic()
    setCopied(true)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopied(false), 1600)
    return true
  }, [])

  return { copied, copy }
}
