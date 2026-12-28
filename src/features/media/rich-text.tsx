import { memo, useMemo } from 'react'
import { cn } from '@/lib/cn'
import { replyWords } from '@/features/chat/file-problem'
import { useMediaContext } from './context'
import { Markdown } from '@/features/chat/lazy-markdown'
import { MediaBlock } from './blocks'
import { PreviewFrame } from './preview-frame'
import { splitMessage, type CardWords } from '@shared/message.ts'
import { OfferCard, SideChats } from '@/features/projects/cards'
import './media.css'

/**
 * An assistant reply: prose as markdown, with the files and widgets it
 * delivers (MEDIA:, ::preview) rendered in place. `cards` is what the plugins'
 * cards in it say, which are read here in words.
 */
export const RichText = memo(function RichText({ text, streaming, cards }: { text: string; streaming?: boolean; cards?: CardWords }) {
  const { sessionId, profile } = useMediaContext()
  const segments = useMemo(() => splitMessage(streaming ? text : replyWords(text, sessionId, profile), streaming, cards),
    [text, streaming, sessionId, profile, cards])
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
                <PreviewFrame file={s.file} />
              </div>
            )
          case 'chats':
            return <SideChats key={i} asks={s.asks} streaming={streaming} />
          case 'project':
            return <OfferCard key={i} offer={s.offer} reply={text} />
          case 'card':
            // Said once, however many of them there are in a row.
            return segments[i - 1]?.kind === 'card' ? null : (
              <p key={i} className={cn('text-footnote text-ink-3', streaming && 'animate-fade')}>
                Can’t show this part of the reply.
              </p>
            )
        }
      })}
    </div>
  )
})
