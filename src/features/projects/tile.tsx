import type { ComponentType, CSSProperties } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Buddy, type BuddyState } from '@/ui/buddy'
import {
  BookIcon, BriefcaseIcon, CardIcon, ComputerIcon, HeartIcon, HomeIcon, IconChip, PersonIcon, PicturesIcon, PotIcon, SparkIcon, SproutIcon,
  SunriseIcon, TagIcon, WebsiteIcon, WriteIcon, type IconProps,
} from '@/ui/icons'
import { cn } from '@/lib/cn'
import type { Look } from '@/state/projects'
import type { ProjectIcon } from '@shared/projects.ts'

export const ICONS: Record<ProjectIcon, ComponentType<IconProps>> = {
  home: HomeIcon, food: PotIcon, garden: SproutIcon, travel: SunriseIcon, work: BriefcaseIcon, money: CardIcon, study: BookIcon,
  health: HeartIcon, family: PersonIcon, shop: TagIcon, write: WriteIcon, photos: PicturesIcon, computer: ComputerIcon,
  website: WebsiteIcon, idea: SparkIcon,
}

export type Peek = { id: string; hue: number; state?: BuddyState }

const settle = { type: 'spring', duration: 0.5, bounce: 0.3 } as const
/** Each face's share of the height, by how many there are. */
const FACES = [0.62, 0.52, 0.42]
/** Any smaller, and it no longer reads as a face. */
const SMALLEST = 17

/**
 * A project's face: a lit tile in its own colour, the one kind of thing in Murmur that isn't a Buddy.
 * Whoever's `peeks` looks out over the top (working, say, or glowing because it needs you) and ducks
 * back down when it's done. `size` is the whole thing's height with someone looking out.
 */
export function ProjectTile({ look, size = 44, peeks = [], className }: { look: Look; size?: number; peeks?: Peek[]; className?: string }) {
  const tile = Math.round(size * 0.72)
  const shown = peeks.slice(0, FACES.filter((share) => size * share > SMALLEST).length)
  const face = Math.round(size * FACES[Math.max(0, shown.length - 1)])
  const step = Math.round(face * 0.72)
  const width = Math.round(tile * 1.14)
  // Alone, the tile stands in the middle and a little larger; with company it makes room above.
  const rest = { y: -(size - tile) / 2, scale: 1.14 }
  return (
    <span aria-hidden className={cn('hue-scope relative block flex-none', className)} style={{ width, height: size, '--hue': look.hue } as CSSProperties}>
      <AnimatePresence initial={false}>
        {shown.map((peek, i) => (
          <motion.span
            key={peek.id}
            className="absolute"
            // Half of each face is above the tile's top edge, however many there are.
            style={{ top: Math.round(size - tile - face * 0.52) }}
            initial={{ y: face * 0.62, left: width / 2 - face / 2 + (i - (shown.length - 1) / 2) * step }}
            animate={{ y: 0, left: width / 2 - face / 2 + (i - (shown.length - 1) / 2) * step }}
            exit={{ y: face * 0.62, transition: { duration: 0.22 } }}
            transition={settle}
          >
            <Buddy hue={peek.hue} seed={peek.id} size={face} state={peek.state ?? 'idle'} />
          </motion.span>
        ))}
      </AnimatePresence>
      <motion.span
        className="absolute bottom-0 block"
        style={{ left: (width - tile) / 2 }}
        initial={false}
        animate={shown.length ? { y: 0, scale: 1 } : rest}
        transition={settle}
      >
        <IconChip icon={ICONS[look.icon]} size={tile} radius={Math.round(tile * 0.29)} />
      </motion.span>
    </span>
  )
}
