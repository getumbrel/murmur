import { lazy, memo, Suspense, useMemo } from 'react'
import { replyWords } from '@/features/chat/file-problem'
import { useMediaContext } from './context'
import { Markdown } from '@/features/chat/lazy-markdown'
import { MediaBlock } from './blocks'
import { splitMessage } from '@shared/message.ts'
import { OfferCard, SideChats } from '@/features/projects/cards'
import './media.css'

const PreviewFrame = lazy(() => import('./preview-frame').then((m) => ({ default: m.PreviewFrame })))

/**
 * An assistant reply: prose as markdown, with the files and widgets it
 * delivers (MEDIA:, ::preview) rendered in place.
 */
export const RichText = memo(function RichText({ text, streaming }: { text: string; streaming?: boolean }) {
  const { sessionId, profile } = useMediaContext()
  const segments = useMemo(() => splitMessage(streaming ? text : replyWords(text, sessionId, profile), streaming),
    [text, streaming, sessionId, profile])
  // (In the same box however many parts there are, so the first file in a reply being written leaves its words as they are.)
  return (
    <div className="flex flex-col gap-3">
      {segments.map((s, i) => {
        const last = i === segments.length - 1
        switch (s.kind) {
          case 'md':
            return <Markdown key={i} text={s.text} streaming={streaming && last} />
          // Each file says which it is, for the reply to be opened at it (what an agent made, from its page).
          case 'media':
            return (
              <div key={i} data-handed={s.path} className="min-w-0">
                <MediaBlock path={s.path} />
              </div>
            )
          case 'preview':
            return (
              <div key={i} data-handed={s.file} className="min-w-0">
                <Suspense fallback={<div className="media-skeleton h-44 rounded-md" />}>
                  <PreviewFrame file={s.file} />
                </Suspense>
              </div>
            )
          case 'chats':
            return <SideChats key={i} asks={s.asks} streaming={streaming} />
          case 'project':
            return <OfferCard key={i} offer={s.offer} reply={text} />
        }
      })}
    </div>
  )
})
