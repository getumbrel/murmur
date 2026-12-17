import { useEffect, useMemo, useState } from 'react'
import { mediaPathsOf } from '@shared/message.ts'
import { isImage, loadBlob, sourceKey, type Source } from '@/features/media/files'
import { keepRoom, roomOf } from '@/lib/room'
import { Markdown } from './lazy-markdown'
import type { ChatItem } from './types'

// A chat is drawn once, as it's going to look. What its first screen's size
// hangs on (the code that lays out its words, how big a picture never shown
// on this device is) is waited for a moment before any of it shows, rather
// than drawn around and moved when it comes.

/** The longest a chat is kept back. Past it, it's shown as it is, and what comes late takes its place then. */
const PATIENCE = 400
/** How far back a chat's first screen could reach. */
const LAST = 12

/** The pictures near the end of a chat whose size this device doesn't know. */
function unsized(items: ChatItem[], sessionId?: string, profile?: string): Source[] {
  return items
    .slice(-LAST)
    .flatMap((i): Source[] => {
      if (i.kind === 'assistant') return mediaPathsOf(i.text).map((path) => ({ path, sessionId, profile }))
      if (i.kind === 'tool') return (i.media ?? []).filter((m) => !/^(?:data|https?):/i.test(m)).map((path) => ({ path, sessionId, profile }))
      if (i.kind === 'user') return (i.attachments ?? []).flatMap((a) => (a.kind === 'image' && !a.url && a.path ? [{ path: a.path, profile }] : []))
      return []
    })
    .filter((ref) => 'path' in ref && isImage(ref.path) && !roomOf(sourceKey(ref)))
}

/** Finds out how big a picture is. (It's the same load its place in the chat will use.) */
async function measure(ref: Source) {
  const { url } = await loadBlob(ref)
  const img = new Image()
  img.src = url
  await img.decode()
  keepRoom(sourceKey(ref), img.naturalWidth, img.naturalHeight)
}

/** Whether a chat's messages can be drawn yet. Once they are, they stay. */
export function useDrawable(chat: string | undefined, items: ChatItem[], profile?: string) {
  const [drawn, setDrawn] = useState<string>()
  const empty = !chat || !items.length
  const missing = useMemo(() => (empty || drawn === chat ? [] : unsized(items, chat, profile)), [empty, drawn, chat, items, profile])
  const ready = empty || drawn === chat || (Markdown.ready() && !missing.length)
  useEffect(() => {
    if (empty || drawn === chat) return
    if (ready) return setDrawn(chat)
    let here = true
    const go = () => here && setDrawn(chat)
    const timer = setTimeout(go, PATIENCE)
    void Promise.allSettled([Markdown.preload(), ...missing.map(measure)]).then(go)
    return () => {
      here = false
      clearTimeout(timer)
    }
    // (Asked once as the chat comes: what's added to it meanwhile doesn't start the wait again.)
  }, [chat, empty, drawn])
  return ready
}
