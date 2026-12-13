import { useSheetState } from '@/lib/restore'
import { useCallback, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useLocation } from 'wouter'
import { MotionConfig } from 'motion/react'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { Thread } from '@/features/chat/thread'
import { groupDraft } from '@/features/chat/use-draft'
import { GroupHeader } from '@/features/group/group-header'
import { HeaderFade } from '@/features/chat-screen/header-parts'
import { BackBadge, backHint, useElsewhere } from '@/features/chat-screen/elsewhere'
import { GroupComposer, type GroupComposerHandle } from '@/features/group/group-composer'
import { GroupEmpty } from '@/features/group/group-empty'
import { GroupSheet } from '@/features/group/group-sheet'
import { DropZone } from '@/features/chat-screen/drop-zone'
import { Button } from '@/ui/button'
import { BuddyStack } from '@/ui/buddy'
import { Skeleton } from '@/ui/skeleton'
import { useFinePointer, useIsWide } from '@/lib/use-media'
import { cn } from '@/lib/cn'
import {
  approveInGroup,
  deleteGroup,
  newGroupChat,
  NewChatProblem,
  renameGroup,
  retryGroup,
  sendToGroup,
  stopGroup,
  useGroup,
  useGroupChats,
} from '@/state/groups'
import { passGroupPlace } from '@/state/sections'
import { GROUP_LIMITS, useGroupTakesFiles } from '@/state/group-files'
import { useGroupArrivals } from '@/features/chat/arrivals'

// A group chat: like talking to one agent, except several take turns.

const HUE = 278

export function GroupScreen({ groupId }: { groupId: string }) {
  const view = useGroup(groupId)
  const { group, items, loaded, missing, working, stopping, active } = view
  // The round ending, or an agent asking, is felt while you're here.
  useGroupArrivals(groupId, view)
  const wide = useIsWide()
  const fine = useFinePointer()
  const [, navigate] = useLocation()
  const [sheet, setSheet] = useSheetState<boolean>('sheet', false)
  const chats = useGroupChats(groupId)
  const qc = useQueryClient()
  const [draft, setDraft] = useState<{ mentioned: string[]; typing: boolean }>({ mentioned: [], typing: false })
  // A Hermes from before 0.23 takes words alone: then photos and files aren't offered at all.
  const files = useGroupTakesFiles(groupId)
  // What's going on in the rest of Murmur while you're in here, on the way back, as in a one-to-one chat.
  const elsewhere = useElsewhere(groupId)

  const onDraftChange = useCallback((d: { mentioned: string[]; typing: boolean }) => setDraft(d), [])
  // Reply to a part of what someone said: the passage waits above the box for your words.
  const composer = useRef<GroupComposerHandle>(null)
  const onQuote = useCallback((passage: string) => {
    composer.current?.addQuote(passage)
    composer.current?.focus()
  }, [])
  // Opened before the conversation arrived: it fades in over the placeholder.
  const [coldStart] = useState(!loaded)
  // Where its agents' browsers leave their pictures: under the room, as a chat's are under the chat.
  const media = useMemo(() => ({ frames: groupId }), [groupId])

  if (missing) return <Gone />

  const members = group?.members ?? []
  // Its @names are its members, a guest from another server as much as one of yours.
  const mentions = [...members, ...(group?.former ?? [])].map((m) => ({
    id: m.guest ? m.key : m.profile,
    handle: m.handle,
    name: m.name,
    hue: m.hue,
    still: m.guest || group?.former?.includes(m),
  }))
  // While you type, whoever you're addressing looks down to listen.
  const listening =
    draft.typing && !working ? (draft.mentioned.length ? draft.mentioned : members.map((m) => m.id)) : []
  const send = (text: string, files?: File[]) => void sendToGroup(groupId, text, files)
  const newChat = async () => {
    try {
      const next = await newGroupChat(groupId)
      if (next !== groupId) navigate(`/group/${next}`)
    } catch (error) {
      if (error instanceof NewChatProblem) toast(error.message)
      else toast.error('Couldn’t start a new chat. Try again.')
    }
  }

  return (
    <MotionConfig reducedMotion="user">
      <div
        // The keyboard takes its share of the screen, as in a one-to-one chat.
        className="hue-scope relative h-dvh overflow-hidden bg-bg safe-x keyboard:h-[calc(100dvh-var(--keyboard))]"
        style={{ '--hue': HUE } as CSSProperties}
      >
        <Wash hues={members.map((m) => m.hue)} />
        {/* The thread dissolves into the top of the page before it reaches the bar, as a one-to-one chat's does. */}
        <HeaderFade>
          <Wash hues={members.map((m) => m.hue)} />
        </HeaderFade>
        {/* The screen's heading, for finding your way by headings; the header shows the name. */}
        <h1 className="sr-only">{group?.name ?? 'Group chat'}</h1>

        <GroupHeader
          group={group}
          active={active}
          working={working}
          stopping={stopping}
          listening={listening}
          mentioned={draft.mentioned}
          showBack={!wide}
          onOpen={() => setSheet(true)}
          onNewChat={newChat}
          backBadge={<BackBadge unread={elsewhere.unread} waiting={elsewhere.waiting} />}
          backHint={backHint(elsewhere.unread, elsewhere.waiting)}
        />

        <Thread
          key={groupId}
          remember={location.pathname}
          // Messages start below the header, and dissolve as they scroll up toward it.
          className={cn(
            '[&>[role=log]>div]:pt-[calc(4.5rem+env(safe-area-inset-top))]',
            coldStart && loaded && '[&>[role=log]>div>div:first-child]:animate-fade',
          )}
          items={loaded ? items : []}
          busy={working && Boolean(active)}
          agent={active?.member}
          media={media}
          mentions={mentions}
          emptyState={
            loaded && group ? (
              <GroupEmpty group={group} listening={listening} mentioned={draft.mentioned} onStart={send} />
            ) : !loaded ? (
              <GroupSkeleton hues={group?.members.map((m) => m.hue) ?? []} />
            ) : undefined
          }
          onApprove={(requestId, choice) => void approveInGroup(groupId, requestId, choice)}
          onAnswer={() => {}}
          onRetry={() => void retryGroup(groupId)}
          onQuote={group ? onQuote : undefined}
          footer={
            <GroupComposer
              handle={composer}
              members={members}
              onSend={send}
              onStop={() => void stopGroup(groupId)}
              busy={working}
              disabled={!members.length}
              hue={active?.member.hue}
              draftKey={groupDraft(groupId)}
              onDraftChange={onDraftChange}
              autoFocus={fine}
              files={files}
            />
          }
        />

        {files && (
          <DropZone
            disabled={!members.length}
            label={group ? `Send to ${group.name}` : 'Drop to attach'}
            hint={`Photos and files up to ${GROUP_LIMITS.eachLabel}`}
            onFiles={(dropped) => composer.current?.addFiles(dropped)}
          />
        )}

        {group && (
          <GroupSheet
            open={sheet}
            onOpenChange={setSheet}
            group={group}
            onRename={(name) => renameGroup(groupId, name)}
            chats={chats}
            onOpenChat={(id) => {
              setSheet(false)
              navigate(`/group/${id}`)
            }}
            onDelete={async () => {
              const rest = chats.filter((c) => c.id !== groupId)
              await deleteGroup(groupId)
              // The group lives on in its other chats: keep its place in the list, and go to the latest.
              const first = rest.reduce<(typeof rest)[number] | undefined>(
                (a, b) => (a && a.createdAt < b.createdAt ? a : b),
                undefined,
              )
              if (first) void passGroupPlace(qc, groupId, first.id).catch(() => {})
              setSheet(false)
              navigate(rest[0] ? `/group/${rest[0].id}` : '/', { replace: true })
            }}
            onOpenMember={(id) => {
              setSheet(false)
              navigate(`/chat/${encodeURIComponent(id)}`)
            }}
          />
        )}
      </div>
    </MotionConfig>
  )
}

/**
 * Everyone's colour, barely there, behind the header: a one-to-one chat's
 * light (screens/chat.tsx), one soft pool per member, side by side. (Drawn
 * twice, as that is: behind everything, and in what the thread dissolves into.)
 */
function Wash({ hues }: { hues: number[] }) {
  const shown = hues.slice(0, 4)
  const n = shown.length
  if (!n) return null
  // Narrower pools as the room fills, so together they cover what one does.
  const width = n === 1 ? 60 : 36 + 24 / n
  return (
    <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-80 opacity-80">
      {shown.map((hue, i) => (
        <div
          key={i}
          className="hue-scope absolute inset-0"
          style={
            {
              '--hue': hue,
              backgroundImage: `radial-gradient(${width}% 100% at ${n === 1 ? 50 : 18 + (64 * i) / (n - 1)}% 0%, var(--accent-soft), transparent)`,
            } as CSSProperties
          }
        />
      ))}
    </div>
  )
}

/** The shape of a conversation while it loads; quick loads never see it. */
function GroupSkeleton({ hues }: { hues: number[] }) {
  const a = hues[0] ?? HUE
  const b = hues[1] ?? hues[0] ?? HUE
  // A speaker's line, as the thread draws it: a small face, a name, then text.
  const speaker = (hue: number, widths: number[]) => (
    <div className="flex flex-col items-start gap-2.5">
      <div className="flex h-6 items-center gap-2">
        <span className="size-5 rounded-full" style={{ background: `oklch(0.7 0.13 ${hue} / 0.28)` }} />
        <Skeleton className="h-2.5 w-16 rounded-full" />
      </div>
      {widths.map((w, i) => (
        <Skeleton key={i} className="h-3 rounded-full" style={{ width: `${w}%` }} />
      ))}
    </div>
  )
  return (
    <div
      aria-busy="true"
      aria-label="Loading the conversation"
      className="mb-auto flex w-full animate-fade flex-col gap-8 self-stretch [animation-delay:180ms]"
    >
      <div className="flex justify-end">
        <Skeleton className="h-11 w-[46%] rounded-[22px]" />
      </div>
      {speaker(a, [88, 72, 40])}
      {speaker(b, [64, 30])}
    </div>
  )
}

/** A link to a group that's been deleted: two sleepy buddies and a way home. */
function Gone() {
  const [, navigate] = useLocation()
  return (
    <div className="grid h-dvh place-items-center bg-bg safe-x">
      <div role="alert" className="flex animate-rise flex-col items-center px-8 text-center">
        <BuddyStack hues={[HUE, 28]} seeds={['gone-a', 'gone-b']} states={['offline', 'offline']} size={72} />
        <h1 className="mt-5 text-title font-semibold tracking-[-0.02em] text-balance">This group isn’t here anymore</h1>
        <p className="mt-1 max-w-80 text-subhead text-balance text-ink-2">
          It may have been deleted on another device.
        </p>
        <Button className="mt-7" variant="secondary" onClick={() => navigate('/', { replace: true })}>
          Back to chats
        </Button>
      </div>
    </div>
  )
}
