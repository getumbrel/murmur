import { TelegramGlyph } from '@/features/telegram/telegram-glyph'
import { WhatsAppGlyph } from '@/features/whatsapp/whatsapp-glyph'
import { MatrixGlyph } from '@/features/matrix/matrix-glyph'
import type { AccessPlatform } from '@/state/access'

/** The platform someone wrote from, as its own little badge (nothing for one Murmur has no mark for). */
export function PlatformGlyph({ platform, size }: { platform: AccessPlatform; size: number }) {
  if (platform === 'telegram') return <TelegramGlyph size={size} ring />
  if (platform === 'whatsapp') return <WhatsAppGlyph size={size} ring />
  if (platform === 'matrix') return <MatrixGlyph size={size} ring />
  return null
}
