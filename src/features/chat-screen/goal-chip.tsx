import { Pause, Play, Target, X } from 'lucide-react'
import { cn } from '@/lib/cn'
import type { Goal } from '@/state/chats'
import { HeaderChip } from './header-chip'

type Props = {
  goal?: Goal
  onAction: (action: 'pause' | 'resume' | 'clear') => void
}

/** What the agent is working toward (/goal), pinned under the header. Tap for pause / clear. */
export function GoalChip({ goal, onAction }: Props) {
  const paused = goal?.status === 'paused'
  return (
    <HeaderChip
      show={!!goal}
      label={`Goal: ${goal?.title}${paused ? ' (paused)' : ''}`}
      chip={
        <>
          <Target size={14} strokeWidth={2.25} className={cn('flex-none', paused ? 'text-ink-3' : 'text-accent')} aria-hidden />
          <span className="flex-none font-medium text-ink">{paused ? 'Paused' : 'Goal'}</span>
          <span className="min-w-0 truncate text-ink-2">{goal?.title}</span>
        </>
      }
      heading={paused ? 'Goal, paused' : 'Working toward'}
      text={goal?.title}
      actions={[
        paused
          ? { label: 'Keep going', icon: Play, run: () => onAction('resume') }
          : { label: 'Pause', icon: Pause, run: () => onAction('pause') },
        { label: 'Clear goal', icon: X, run: () => onAction('clear'), danger: true },
      ]}
    />
  )
}
