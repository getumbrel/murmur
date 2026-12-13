import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ios, linkOut, localDocument, standalone } from '@/lib/device'
import { isNative } from '@/lib/native'
import { Sheet } from '@/ui/sheet'
import { Spinner } from '@/ui/spinner'
import { mediaPathsOf } from '@shared/message.ts'
import { hermesOf } from '@/hermes/instance'
import { stillOn } from '@/state/kept'
import type { Row } from '@/state/chats'
import { FileCard, PlainText } from './blocks'
import { useMediaContext } from './context'
import { fileUrl, type FileRef } from './files'

// A Markdown link alone isn't a handoff. Match the whole path against
// what this chat actually delivered, or a successful write on its behalf.
export function delivered(path: string, rows: Row[]) {
  if (!/^\/[^/]/.test(path) || /[\\\0]|(?:^|\/)\.{1,2}(?:\/|$)/.test(path)) return false
  return rows.some(row => {
    if (!row.content) return false
    if (row.role === 'assistant') return mediaPathsOf(row.content).includes(path)
    if (row.role !== 'tool' || (row.tool_name !== 'write_file' && row.tool_name !== 'patch')) return false
    try {
      const result = JSON.parse(row.content)
      return !result.error && result.verified === true && result.resolved_path === path
    } catch {
      return false
    }
  })
}

type Chat = { profile: string; sessionId: string; path: string }
async function lookup(chat: Chat, signal: AbortSignal) {
  const valid = stillOn(hermesOf(chat.profile))
  const { readRows } = await import('@/state/chats')
  if (!valid() || signal.aborted) return
  const rows = await readRows(chat.sessionId, chat.profile, 0, { limit: 500, pictures: false })
  if (valid() && !signal.aborted && delivered(chat.path, rows)) return chat
}

export function DocumentLink({ href, children }: { href?: string; children?: ReactNode }) {
  const { sessionId, profile } = useMediaContext()
  const chat = useMemo(() => {
    if (!sessionId || !profile || !href?.startsWith('/') || href.startsWith('//')) return
    try {
      return { sessionId, profile, path: decodeURIComponent(href.split(/[?#]/)[0]) }
    } catch {
      return
    }
  }, [sessionId, profile, href])
  // The apps reach Murmur at a local address only this web view can read.
  const doc = href && (chat || isNative || (ios && standalone())) && localDocument(href)
  if (!doc) return <a {...(href ? linkOut(href) : {})}>{children}</a>
  return <LocalFile key={JSON.stringify([doc.href, sessionId, profile])} {...doc} chat={chat}>{children}</LocalFile>
}

function LocalFile({ href, name, readable, children, chat }: {
  href: string; name: string; readable: boolean; children: ReactNode; chat?: Chat
}) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState<string | FileRef | null>()
  useEffect(() => {
    if (!open || (!chat && !readable)) return
    const controller = new AbortController()
    const { signal } = controller
    // Only read on request. Show the words as written, never as a page.
    async function preview() {
      const file = chat && await lookup(chat, signal)
      if (chat && !file) return null
      if (!readable) return file ?? null
      const response = await fetch(file ? fileUrl(file) : href, { signal, mode: 'same-origin' })
      const type = response.headers.get('content-type') ?? ''
      if (!response.ok || /text\/html/i.test(type)) return null
      const reader = response.body?.getReader()
      if (!reader) return null
      const decoder = new TextDecoder()
      let result = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return result + decoder.decode()
        result += decoder.decode(value, { stream: true })
        if (result.length > 512 * 1024) {
          await reader.cancel()
          return null
        }
      }
    }
    preview()
      .then((value) => !signal.aborted && setText(value))
      .catch(() => !signal.aborted && setText(null))
    return () => controller.abort()
  }, [open, readable, href, chat])

  return (
    <>
      {chat ? (
        <button className="document-link text-start" type="button" onClick={() => setOpen(true)}>{children}</button>
      ) : (
        <a href={href} onClick={event => { event.preventDefault(); setOpen(true) }}>{children}</a>
      )}
      <Sheet
        title={name}
        open={open}
        onOpenChange={value => { setOpen(value); if (!value) setText(undefined) }}
        width={560}
        footer={
          !chat && !isNative && typeof navigator.share === 'function' && (
            <button
              type="button"
              className="pressable h-11 w-full rounded-full bg-fill-1 text-subhead font-medium"
              onClick={() => void navigator.share({ url: href }).catch(() => {})}
            >
              Share link
            </button>
          )
        }
      >
        {chat && text === null ? (
          <p className="text-subhead text-ink-2">This file isn’t available in this chat.</p>
        ) : (!chat && !readable) || text === null ? (
          <p className="text-subhead text-ink-2">This file can’t be previewed.</p>
        ) : text === undefined ? (
          <Spinner />
        ) : typeof text !== 'string' ? (
          <FileCard fileRef={text} />
        ) : (
          <div className="rounded-xl bg-fill-1 ring-[0.5px] ring-line">
            <PlainText text={text} />
          </div>
        )}
      </Sheet>
    </>
  )
}
