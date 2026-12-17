import { createContext, useCallback, useState } from 'react'

// Keep every link and its natural height. Only the rows around the window
// need to move. Wait for a pause in scrolling before swapping faces so even
// a long flick paints from the same small set of stills.
export const Nearby = createContext(true)
const rows = new Map<Element, (near: boolean) => void>()
const changes = new Map<Element, boolean>()
let observer: IntersectionObserver | undefined
let timer: ReturnType<typeof setTimeout> | undefined

function changed(entries: IntersectionObserverEntry[]) {
  for (const entry of entries) if (rows.has(entry.target)) changes.set(entry.target, entry.isIntersecting)
  clearTimeout(timer)
  timer = setTimeout(() => {
    changes.forEach((near, row) => rows.get(row)?.(near))
    changes.clear()
  }, 120)
}

export function useNearby(first: boolean) {
  const [near, setNear] = useState(first || typeof IntersectionObserver === 'undefined')
  const watch = useCallback((row: HTMLLIElement | null) => {
    if (!row || typeof IntersectionObserver === 'undefined') return
    observer ??= new IntersectionObserver(changed, { rootMargin: '96px 0px' })
    rows.set(row, setNear)
    observer.observe(row)
    return () => {
      observer?.unobserve(row)
      rows.delete(row)
      changes.delete(row)
      if (rows.size) return
      clearTimeout(timer)
      observer?.disconnect()
      observer = undefined
    }
  }, [])
  return { near, watch, wake: () => setNear(true) }
}

// The strip and By agent show the agent's state in the face itself. Wake
// it just before it comes into sight, including inside a sideways scroller.
const faces = new Map<Element, (near: boolean) => void>()
let faceObserver: IntersectionObserver | undefined

export function watchFace(el: Element, changed: (near: boolean) => void) {
  faceObserver ??= new IntersectionObserver((entries) => {
    for (const e of entries) faces.get(e.target)?.(e.isIntersecting)
  }, { rootMargin: '160px 0px', scrollMargin: '160px 96px' })
  faces.set(el, changed)
  faceObserver.observe(el)
  return () => {
    faces.delete(el)
    faceObserver?.unobserve(el)
    if (!faces.size) {
      faceObserver?.disconnect()
      faceObserver = undefined
    }
  }
}

export function useNearbyFace() {
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined')
  const [focused, setFocused] = useState(false)
  const [pressed, setPressed] = useState(false)
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el || typeof IntersectionObserver === 'undefined') return
    return watchFace(el, setNear)
  }, [])
  const watch = {
    ref,
    onFocusCapture: () => setFocused(true),
    onBlurCapture: () => setFocused(false),
    onPointerDownCapture: () => setPressed(true),
    onPointerUpCapture: () => setPressed(false),
    onPointerCancelCapture: () => setPressed(false),
    onLostPointerCapture: () => setPressed(false),
    onPointerLeave: () => setPressed(false),
  }
  return { near, still: !near && !focused && !pressed, watch }
}
