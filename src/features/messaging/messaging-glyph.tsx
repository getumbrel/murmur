import type { ReactNode } from 'react'
import { ChatIcon, IconChip } from '@/ui/icons'
import { TelegramGlyph } from '@/features/telegram/telegram-glyph'
import { WhatsAppGlyph } from '@/features/whatsapp/whatsapp-glyph'
import { MatrixGlyph } from '@/features/matrix/matrix-glyph'
import type { Messenger } from './standing'

/** Each app Messaging holds, as its own mark. */
export function MessengerGlyph({ messenger, size, ring }: { messenger: Messenger; size: number; ring?: boolean }) {
  const glyphs: Record<Messenger, ReactNode> = {
    telegram: <TelegramGlyph size={size} ring={ring} />,
    whatsapp: <WhatsAppGlyph size={size} ring={ring} />,
    matrix: <MatrixGlyph size={size} ring={ring} />,
  }
  return glyphs[messenger]
}

/**
 * Messaging's tile icon, the way Apps draws its own: a little folder of the
 * apps you can text the agent from right now, or the lit chip beside it until
 * there's one.
 */
export function MessagingGlyph({ on }: { on: Messenger[] }) {
  if (!on.length) return <IconChip icon={ChatIcon} size={32} radius={10} />
  return (
    <span aria-hidden className="grid size-8 grid-cols-2 content-start gap-[3px] rounded-[10px] bg-fill-2 p-[4px]">
      {on.map((m) => (
        <MessengerGlyph key={m} messenger={m} size={10.5} />
      ))}
    </span>
  )
}
