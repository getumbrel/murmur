import { createContext, useCallback, useContext, useEffect, useRef, type ReactNode, type RefObject } from 'react'
import type { AlbumPhoto } from './lightbox'

// Every photo and video in a chat is one album: open any photo and the rest are a swipe away, in the order
// they stand in the thread. Each one on the page keeps itself on the list while it's showing; the album is
// read off the page at the moment a photo opens.

type Entry = { el: RefObject<HTMLElement | null>; photo: RefObject<AlbumPhoto | undefined> }

const Ctx = createContext<Set<Entry> | null>(null)

/** Around a chat: what's shown inside it opens as one album. */
export function ChatAlbum({ children }: { children: ReactNode }) {
  const all = useRef(new Set<Entry>())
  return <Ctx.Provider value={all.current}>{children}</Ctx.Provider>
}

export type Opened = {
  album: AlbumPhoto[]
  start: number
  thumbnail: (index: number) => HTMLElement | undefined
}

const sizeOf = (el: HTMLElement) => {
  const [w, h] =
    el instanceof HTMLImageElement
      ? [el.naturalWidth, el.naturalHeight]
      : el instanceof HTMLVideoElement
        ? [el.videoWidth, el.videoHeight]
        : [0, 0]
  return w && h ? { w, h } : undefined
}

/**
 * Puts a photo or video on its chat's album (once `photo` is ready to show), and returns how to open the album at
 * it: nothing when it stands alone, or outside a chat.
 */
export function useChatAlbum(el: RefObject<HTMLElement | null>, photo: AlbumPhoto | undefined): () => Opened | undefined {
  const all = useContext(Ctx)
  const latest = useRef(photo)
  latest.current = photo

  useEffect(() => {
    if (!all) return
    const entry: Entry = { el, photo: latest }
    all.add(entry)
    return () => {
      all.delete(entry)
    }
  }, [all, el])

  return useCallback(() => {
    const mine = el.current
    const me = latest.current
    if (!all || !mine || !me) return
    const shown = [...all]
      .filter((e) => e.el.current?.isConnected && e.photo.current)
      .sort((a, b) => (a.el.current!.compareDocumentPosition(b.el.current!) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
    // (The same picture twice in a chat is in the album once: as the one that was tapped, if that's it.)
    const seen = new Set([me.src])
    const kept = shown.filter((e) => {
      if (e.el.current === mine) return true
      const src = e.photo.current!.src
      if (seen.has(src)) return false
      seen.add(src)
      return true
    })
    if (kept.length < 2) return
    const els = kept.map((e) => e.el.current!)
    return {
      album: kept.map((e, i) => ({ ...e.photo.current!, size: sizeOf(els[i]) })),
      start: els.indexOf(mine),
      thumbnail: (i) => (els[i]?.isConnected ? els[i] : undefined),
    }
  }, [all, el])
}
