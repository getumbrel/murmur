import { useSheetState } from '@/lib/restore'
import { useLocation } from 'wouter'
import { SquarePen } from 'lucide-react'
import { IconButton } from '@/ui/button'
import { GlassButton } from '@/ui/glass'
import { Sheet } from '@/ui/sheet'
import { mainAgentId } from '@/lib/transitions'
import { useAgents, type Agent } from '@/state/agents'
import { useGroupSummaries } from '@/state/groups'
import { Everyone, type To } from '@/features/share/share-sheet'

// New chat, under the thumb at the foot of Home: the one thing the screen is
// for, so it's the one button in the accent. With one agent there's nobody to
// pick and it opens a new chat with them. With more it asks who, in a sheet
// that lists everyone as Share with does: an agent opens a new chat with them,
// a group opens the group.

export function NewChatButton({ solo, className, compact }: { compact?: boolean; solo: Agent | undefined; className?: string }) {
  const [, navigate] = useLocation()
  const [picking, setPicking] = useSheetState<boolean>('newChat', false)
  const agents = useAgents().data
  const groups = useGroupSummaries().data
  const several = (agents?.length ?? 0) > 1 || !!groups?.length

  const open = (to: To) => {
    setPicking(false)
    // (A group's newest chat: a blank one, if one's waiting to be started.)
    navigate(to.kind === 'agent' ? `/chat/${to.agent.id}/new` : `/group/${to.group.chats[0]?.id ?? to.group.lead}`)
  }
  const onClick = () => {
    if (solo) navigate(`/chat/${solo.id}/new`)
    else if (several) setPicking(true)
    // Before anyone's known (the first moments, or out of reach): the main agent, as ⌘⇧O has it.
    else navigate(`/chat/${agents?.[0]?.id ?? encodeURIComponent(mainAgentId())}/new`)
  }

  return (
    <>
      {compact ? (
        <IconButton size="sm" label="New chat" onClick={onClick} aria-haspopup={several && !solo ? 'dialog' : undefined}>
          <SquarePen size={18} strokeWidth={1.9} aria-hidden />
        </IconButton>
      ) : <GlassButton
        tone="accent"
        size="lg"
        label="New chat"
        aria-haspopup={several && !solo ? 'dialog' : undefined}
        className={className}
        onClick={onClick}
      >
        <SquarePen size={21} strokeWidth={1.9} aria-hidden />
      </GlassButton>}
      <Sheet open={picking} onOpenChange={setPicking} title="New chat" width={400}>
        <Everyone onPick={open} />
      </Sheet>
    </>
  )
}
