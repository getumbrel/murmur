import { useEffect, useState, type ReactNode } from 'react'
import { ios, linkOut, localDocument, standalone } from '@/lib/device'
import { isNative } from '@/lib/native'
import { Sheet } from '@/ui/sheet'
import { Spinner } from '@/ui/spinner'
import { baseName, isTextFile } from './files'
import { PlainText } from './blocks'

export function DocumentLink({ href, children }: { href?: string; children?: ReactNode }) {
  // The native app has its own way to open files and its own local address.
  const doc = href && ios && !isNative && standalone() && localDocument(href)
  if (!doc) return <a {...(href ? linkOut(href) : {})}>{children}</a>
  return <LocalFile key={doc.href} url={doc}>{children}</LocalFile>
}

function LocalFile({ url, children }: { url: URL; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState<string | null>()
  const { href, pathname } = url
  const name = baseName(pathname)
  const readable = isTextFile(name) || /\.log$/i.test(name)
  useEffect(() => {
    if (!open || !readable) return
    const controller = new AbortController()
    const { signal } = controller
    // Only read on request. Show the words as written, never as a page.
    fetch(href, { signal, mode: 'same-origin' })
      .then(async (response) => {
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
      })
      .then((value) => !signal.aborted && setText(value))
      .catch(() => !signal.aborted && setText(null))
    return () => controller.abort()
  }, [open, readable, href])

  return (
    <>
      <a
        href={href}
        onClick={(event) => {
          event.preventDefault()
          setOpen(true)
        }}
      >
        {children}
      </a>
      <Sheet
        title={name}
        open={open}
        onOpenChange={setOpen}
        width={560}
        footer={
          typeof navigator.share === 'function' && (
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
        {!readable || text === null ? (
          <p className="text-subhead text-ink-2">This file can’t be previewed.</p>
        ) : text === undefined ? (
          <Spinner />
        ) : (
          <div className="rounded-xl bg-fill-1 ring-[0.5px] ring-line">
            <PlainText text={text} />
          </div>
        )}
      </Sheet>
    </>
  )
}
