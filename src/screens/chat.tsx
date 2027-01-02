import { deletedChats, onForgetKeptFor, serverGeneration, stillOn } from '@/state/kept'
import { useSheetState } from '@/lib/restore'
import { agentIdOn, cardOwner, hermesOf } from '@/hermes/instance'
import { chooseSettingsHermes } from '@/features/connection/scope'
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { useLocation } from 'wouter'
import { MotionConfig } from 'motion/react'
import { Info } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { changeChatName } from '@/state/search'
import { toast } from 'sonner'
import { AskAgainContext, Thread, type AskAgain, type WordStream } from '@/features/chat/thread'
import { RunHeader, useRunItems } from '@/features/routines/run-view'
import { useChatName } from '@/features/chat-screen/chat-name'
import { Composer, type ComposerHandle } from '@/features/chat/composer'
import { carryDraft, newChatDraft, newInProjectDraft } from '@/features/chat/use-draft'
import { DropZone } from '@/features/chat-screen/drop-zone'
import type { MediaContext } from '@/features/media/context'
import type { ChatItem } from '@/features/chat/types'
import { ChatHeader } from '@/features/chat-screen/chat-header'
import { HeaderFade, useHangs } from '@/features/chat-screen/header-parts'
import { EmptyState } from '@/features/chat-screen/empty-state'
import { ContinuedFrom } from '@/features/chat-screen/continued'
import { splitQuotes } from '@/features/media/parse'
import { useDrawable } from '@/features/chat/drawable'
import { CANT_START, makeChat, onScreen, starting as comingUp } from '@/features/chat-screen/starts'
import { takeOpeningLine } from '@/features/chat-screen/opening-line'
import { AgentGone, CantOpen, LastSeen, NotFound } from '@/features/chat-screen/not-found'
import { ThreadSkeleton } from '@/features/chat-screen/thread-skeleton'
import { useBuddyState } from '@/features/chat-screen/use-buddy-state'
import { GoalChip } from '@/features/chat-screen/goal-chip'
import { ASK_AGAIN, AskAgainIcon, AskingChip, StopAskingIcon, StopAskingSheet } from '@/features/chat-screen/asking'
import { StillRunning } from '@/features/chat-screen/still-running'
import { useLoved } from '@/features/chat-screen/hearts'
import { BackBadge, backHint, useElsewhere, WhatElse } from '@/features/chat-screen/elsewhere'
import { ChatMenu, ChatMenuButton, useChatMenu } from '@/features/chat-screen/chat-menu'
import { ChatInfoSheet } from '@/features/chat-screen/chat-info'
import { FindBar, useFind, type Spot } from '@/features/chat-screen/find-bar'
import { useAgentChatList, useArchivedChats, useChatActions, type AgentChat } from '@/features/agent-page/chats'
import { chatOptions } from '@/features/agent-page/chat-list'
import { RenameChatSheet } from '@/features/agent-page/rename-chat'
import { NewHere, Started } from '@/features/projects/chat'
import { useWithProject } from '@/features/projects/menu'
import { newChatIn } from '@/features/projects/new-chat'
import { Together } from '@/features/projects/rooms'
import { ProjectTile } from '@/features/projects/tile'
import { useDesk, useProject, useProjectOf } from '@/state/projects'
import { transcript } from '@/features/chat-screen/transcript'
import { ModelChip } from '@/features/model/model-chip'
import { EFFORT, thinkingOf, type Thinking } from '@/features/model/names'
import { useThinkingDefault, type ModelPick } from '@/features/model/use-models'
import { commandList, isCurated, type CommandName } from '@/features/commands/commands'
import { isMac } from '@/features/commands/shortcuts'
import { useCatalog } from '@/features/commands/use-catalog'
import { useUmbrelKey } from '@/features/chat/umbrel-key'
import { ChatConnectCard } from '@/features/chat/connect-card'
import { AppsSheet } from '@/features/apps'
import { McpSheet } from '@/features/mcp'
import { useAppsPlusItem } from '@/features/apps/plus-item'
import { VaultSheet } from '@/features/vault'
import { useVaultPlusItems } from '@/features/vault/plus-items'
import { stopSpeaking, useSpeech } from '@/features/voice/speech'
import { TalkCall } from '@/features/talk/call'
import { useChatArrivals } from '@/features/chat/arrivals'
import { endCall, setMinimized, startCall, switchVoice, useTalk, type CallPlan } from '@/features/talk/talk'
import { micSupported } from '@/features/talk/mic'
import { SecureSheet } from '@/features/talk/secure-sheet'
import { CallOffer } from '@/features/talk/call-offer'
import { CallButton, useCallAction } from '@/features/talk/call-button'
import { VoiceSheet } from '@/features/talk/voice-sheet'
import {
  VOICE_NAMES,
  agentLanguage,
  chooseVoice,
  engineOf,
  pickVoice,
  useVoice,
  useVoiceRefresh,
  type AutoVoice,
  type Voice,
} from '@/features/talk/voice-setup'
import { chatModel, useConnection } from '@/hermes/gateway'
import { useRestarting } from '@/hermes/restarts'
import { askAgainAt, dontAskAgain, isKept, pendingPress, refreshAskAgain, tryKept, useAskAgain, waitKey } from '@/state/ask-again'
import { useAwayOn } from '@/state/reach'
import { useChatUsage } from '@/state/insights'
import { useRunOf } from '@/state/routines'
import { placeFindings, useChatFindings } from '@/state/findings'
import type { VaultKind } from '@/state/vault'
import { isBack } from '@/lib/use-escape'
import { useFinePointer, useIsWide } from '@/lib/use-media'
import { leaving, takeCallShortcut, useArrival, useUpFrom } from '@/lib/transitions'
import {
  answerApproval,
  setChatUnasked,
  canStopAsking,
  answerQuestion,
  answerSecret,
  askAside,
  attachmentsOf,
  ContinueError,
  continueFrom,
  continueHere,
  replyInRun,
  chatLayout,
  liveWords,
  dismissItem,
  getChat,
  editableMessage,
  heldBack,
  isSummarized,
  leaveChat,
  loadOlder,
  loadWhole,
  openChat,
  readUnread,
  changeCourse,
  changeNext,
  recoverQuestion,
  react,
  regenerate,
  retryItems,
  retryOnServer,
  renameChat,
  resend,
  resetChatReasoning,
  runSlash,
  send,
  sendHidden,
  sendNext,
  setChatModel,
  setChatReasoning,
  stop,
  stopHelper,
  stopRunning,
  takeBack,
  titleTaken,
  undo,
  useChats,
  watchRunning,
} from '@/state/chats'
import {
  BOT_CHAT,
  MAIN_CHAT,
  readable,
  sourceLabel,
  speakerOf,
  useAgentChats,
  useAgentGone,
  useAgents,
  type Agent,
} from '@/state/agents'
import { doneSeeking, findOlder, findRead, handedOf, matchOf, seekSaid, useSeek } from '@/state/seek'
import { thinkingQuery, useShowsThinking } from '@/state/thinking'
import { inWords } from '@shared/words.ts'

const NONE: ChatItem[] = []
/** Hermes's commands that are messages here: by any of their names. */
const SAID = new Map<string, 'steer' | 'queue'>([
  ['steer', 'steer'],
  ['queue', 'queue'],
  ['q', 'queue'],
])
/** How long the thread takes to settle on the reply a chat is carried on from (CUT_MS in thread.tsx), and a breath. */
const SETTLE_MS = 360

/** Why a chat couldn't be carried on in a new one, said plainly. */
function cantContinue(e: unknown) {
  const why = e instanceof ContinueError ? e.why : 'failed'
  if (why === 'summarized') return 'That part of the chat has been summarized, so a new chat can’t pick up from it. Try a later reply.'
  if (why === 'large') return 'This chat is too long to carry into a new one.'
  return 'Couldn’t continue in a new chat. Check that Hermes is running, then try again.'
}

/** Why your last message couldn't be taken back, said plainly. */
const cantUndo = (e: unknown) =>
  isSummarized(e) ? 'That part of the chat has been summarized, so it can’t be undone.' : 'Couldn’t undo that. Try again.'

/** Tells apart messages sent in the same moment, before their chat exists. */
let startCount = 0

// One agent, one conversation. /chat/:agent opens the latest chat (or a new
// one), /chat/:agent/new is a blank chat that Hermes only creates on the first
// message, and /chat/:agent/:id is a stored chat. /chat/:agent/new/:project is
// a blank chat in a project.


type Making = { made: Promise<string>; more: Set<string>; going: ReturnType<typeof comingUp>; stop?: boolean }

const callOn = () => useTalk.getState().open

type ChatProps = { agentId: string; chatId?: string; projectId?: string }

export function ChatScreen(props: ChatProps) {
  // Retire the box too, even on a blank chat with no conversation to forget.
  const generation = useSyncExternalStore(onForgetKeptFor, () => serverGeneration(hermesOf(props.agentId)))
  return <ChatView key={props.agentId + ':' + generation} {...props} />
}

function ChatView({ agentId, chatId, projectId }: ChatProps) {
  const agents = useAgents()
  const agent = agents.data?.find((a) => a.id === agentId)
  const gone = useAgentGone(agentId)
  const [, navigate] = useLocation()
  const wide = useIsWide()
  const fine = useFinePointer()

  // No chat in the URL: pick up where you left off, or start fresh.
  const recent = useAgentChats(chatId ? undefined : agentId)
  useEffect(() => {
    if (chatId || !recent.isFetched) return
    const latest = recent.data?.[0]
    navigate(`/chat/${agentId}/${latest ? latest.id : 'new'}`, { replace: true })
  }, [chatId, recent.isFetched, recent.data, agentId, navigate])

  const isDraft = chatId === 'new'
  const id = chatId && !isDraft ? chatId : undefined
  const chat = useChats((s) => (id && s.chats[id]?.profile === agentId ? chatLayout(s.chats[id]) : undefined))
  const stream = useMemo<WordStream | undefined>(
    () => chat && !chat.preview ? { subscribe: useChats.subscribe, read: () => liveWords(chat) } : undefined,
    [chat],
  )
  const [failed, setOpenError] = useState(false)
  const openError = failed || !!(id && deletedChats(agentId)?.has(id))

  useEffect(() => {
    setOpenError(false)
    if (!id || !agent) return
    openChat(id, agentId, speakerOf(agent)).catch(() => setOpenError(true))
  }, [id, agentId, agent])
  useEffect(() => (id ? () => leaveChat(id) : undefined), [id])
  // What the agent started and left going is kept current while its chat is on screen.
  useEffect(() => (id ? watchRunning(id) : undefined), [id])
  // What comes to you here (the reply finishing, the agent asking) is felt; not while a call speaks for it.
  useChatArrivals(id, callOn)

  // A blank chat keeps its model choice locally until Hermes creates it.
  const [draftPick, setDraftPick] = useState<ModelPick>()
  const [draftEffort, setDraftEffort] = useState<string>()
  const [starting, setStarting] = useState<ChatItem | null>(null)
  // More sent while the chat is still being made: shown at once, and sent the moment it exists.
  const [startingMore, setStartingMore] = useState<ChatItem[]>([])
  // The chat being made for this blank chat, the messages sent meanwhile that follow its first, and
  // whether Stop was pressed meanwhile (it's stopped as soon as it exists).
  const making = useRef<Making>(undefined)
  const born = useRef<string>(undefined)
  // Each place the screen is taken to. Left before it's made, a blank chat's first message carries on
  // into a chat of its own, in the list, without pulling you back to it, and a blank chat opened then
  // is a new one.
  const visit = useRef(0)
  useEffect(() => {
    visit.current++
    if (id && id === born.current) return
    born.current = undefined
    making.current = undefined
    setStarting(null)
    setStartingMore([])
  }, [agentId, id, projectId])
  useEffect(() => () => void visit.current++, [])
  useEffect(() => {
    if (!isDraft) return
    setDraftPick(undefined)
    setDraftEffort(undefined)
  }, [isDraft, agentId, projectId])

  const status = chat?.status ?? (starting ? 'thinking' : 'idle')
  // A routine's run reads as a report, under what the routine is.
  const runOfChat = useRunOf(agentId, id)
  const shown = useMemo(() => chat && retryItems(chat), [chat])
  // Thinking the agent doesn't show is saved with its chats all the same.
  const withThinking = useShowsThinking(agentId, id)
  const solo = useSolo(chat?.preview ?? shown ?? (starting ? [starting, ...startingMore] : []), withThinking)
  // What the agent asked of itself, starting this chat from another, stands at its head instead (features/projects/chat.tsx).
  const brief = solo[0]?.kind === 'user' && solo[0].started && !chat?.older ? solo[0] : undefined
  const starter = brief && agents.data?.find((a) => a.id === agentIdOn(hermesOf(agentId), brief.started!.agent))
  const run = useRunItems(runOfChat, useMemo(() => (brief ? solo.slice(1) : solo), [brief, solo]))
  // Asleep while nothing of the agent can be reached (state/reach.ts).
  const hermes = hermesOf(agentId)
  const valid = useMemo(() => stillOn(hermes), [hermes])
  const away = useAwayOn(hermes)
  // Your message is waiting for the connection (or for Hermes to be back from a restart under way):
  // Hermes hasn't got it, so nothing's thinking about it yet.
  const restarting = useRestarting(hermes)
  const connected = useConnection((s) => s.state === 'open', hermes) && !restarting
  const held = !connected && !!run.items.findLast((i) => i.kind === 'user' && i.pending)
  const busy = (status === 'thinking' || status === 'working' || status === 'waiting') && !held
  // What the routines set up here have found since, each where it came in.
  const findings = useChatFindings(
    agentId,
    runOfChat === null ? id : undefined,
    useMade(chat?.items),
    chat?.older ? (chat.items.find((i) => i.kind === 'user')?.at ?? 0) : 0,
  )
  const items = useMemo(() => placeFindings(run.items, findings, busy), [run.items, findings, busy])
  const [typing, setTyping] = useState(false)
  const speaking = useSpeech((s) => s.profile === agentId && s.phase === 'playing')
  const mood = useBuddyState(away ? 'offline' : status, { typing, speaking, held })
  // You said something sweet: a happy hop under the hearts.
  const loved = useLoved(chat?.vibes)
  const buddy = loved && !away ? 'done' : mood
  const pick =
    chat?.model && chat.provider ? { model: chat.model, provider: chat.provider } : (draftPick ?? agentPick(agent))
  const effort = chat ? chat.reasoning : draftEffort

  // What this chat's about rests under the name, busy or not: the reply's own line says what
  // the agent's doing, and its face here shows it. The model has a chip of its own by the composer.
  const name = useChatName(agentId, id, chat, { fresh: !!id && id === born.current })

  // The blank chat is a stored one now. Same component, new URL: the thread carries on
  // without a flash, and what's been typed meanwhile stays in the box.
  const bornAs = (newId: string, from: string, at: number, draft = blankDraft) => {
    if (!valid()) return
    carryDraft(draft, { id: newId, profile: from })
    if (visit.current !== at || leaving()) return
    born.current = newId
    navigate(`/chat/${from}/${newId}`, { replace: true })
  }
  /** The chat to make of this blank one. */
  const plan = () => ({
    agent: agentId,
    project,
    opts: { speaker: agent && speakerOf(agent), ...draftPick, reasoning: draftEffort },
  })
  const create = async (as: Parameters<typeof makeChat>[0] = plan()) => {
    if (isDraft && projectId && !project) throw new Error('Its project isn’t known yet.')
    return makeChat(as)
  }
  const start = async (text: string, files: File[], as: Parameters<typeof makeChat>[0] = plan()) => {
    if (!agent) return
    const attachments = attachmentsOf(files)
    const local: ChatItem = {
      kind: 'user',
      id: `start-${Date.now()}-${startCount++}`,
      text,
      at: Date.now(),
      attachments: attachments.length ? attachments : undefined,
      // Hermes hasn't got it: with Hermes away or restarting, it shows it's waiting, as any message does.
      pending: true,
    }
    // Another message before the chat exists: it follows the first, as it would a moment later.
    if (making.current) {
      making.current.more.add(local.id)
      making.current.going.add({ text, files })
      setStartingMore((more) => [...more, local])
      return making.current.made.then((newId) => send(newId, text, files, { itemId: local.id, attachments }), () => {})
    }
    setStarting(local)
    const from = agentId
    const at = visit.current
    const draft = blankDraft
    const made = create(as)
    const more = new Set<string>()
    const going = comingUp({ ...as, at: window.location.pathname, draft, messages: [{ text, files }] })
    const entry: Making = { made, more, going }
    making.current = entry
    // Made (or not): the chat holds what was sent, and from here a message goes by the chat's own
    // id. A blank chat opened meanwhile, while a file is still on its way, is a new one.
    const settle = () => {
      going.over()
      if (making.current?.made === made) making.current = undefined
      setStarting((s) => (s === local ? null : s))
      setStartingMore((shown) => shown.filter((m) => !more.has(m.id)))
    }
    let newId: string | undefined
    try {
      newId = await made
      bornAs(newId, from, at, draft)
      const sent = send(newId, text, files, { itemId: local.id, attachments })
      settle()
      await sent
      if (entry.stop) void stop(newId)
    } catch {
      settle()
      attachments.forEach((a) => a.kind === 'image' && a.url && URL.revokeObjectURL(a.url))
      // No chat to hold it: what was written stays to send again, unless something new is in the box.
      if (!valid()) return
      if (newId === undefined && !composer.current?.text().trim()) {
        composer.current?.setText(text)
        if (files.length) composer.current?.addFiles(files)
      }
      toast.error(CANT_START)
    }
  }

  const stopMaking = () => void (making.current && (making.current.stop = true))

  const composer = useRef<ComposerHandle>(null)
  const takeText = () => {
    const text = composer.current?.text() ?? ''
    composer.current?.setText('')
    return text
  }

  // Ready to type whenever you arrive, at any window size; on a phone, the keyboard waits
  // for a tap. Arriving is the cue, not a fresh composer: New chat from a blank chat, or
  // from one just started (which carries on in place), keeps the composer it has.
  const arrival = useArrival()
  // Hermes has the chat but won't open it yet: it's being tried again, and says so meanwhile.
  const shut = !!chat?.ready && !!chat.stalled
  const typable = !!agent && !openError && !shut
  useEffect(() => {
    if (fine && typable) composer.current?.focus()
  }, [arrival, fine, typable])

  // Messages still waiting on Hermes when this page last closed never got
  // there: their words come back in the box, ahead of anything typed since.
  const ready = !!chat?.ready
  useEffect(() => {
    if (!id || !ready || getChat(id)?.profile !== agentId) return
    const back = heldBack(id)
    if (!back.length) return
    const box = composer.current
    box?.setText([...back.map((m) => m.text), box.text()].filter((t) => t.trim()).join('\n\n'))
    const files = back.flatMap((m) => m.files ?? [])
    const said = back.length > 1 ? 'Your messages didn’t reach Hermes. They’re' : 'Your message didn’t reach Hermes. It’s'
    toast(`${said} ready to send again.`, {
      description: files.length ? `Attach ${inWords(files)} again to send ${files.length > 1 ? 'them' : 'it'} too.` : undefined,
    })
  }, [id, ready, agentId])

  // A reply stopped (or failed) takes the messages for after it with it: their words come back in the box.
  const returned = chat?.returned
  useEffect(() => {
    if (!id || !returned?.length || getChat(id)?.profile !== agentId) return
    const box = composer.current
    box?.setText([...takeBack(id), box.text()].filter((t) => t.trim()).join('\n\n'))
    if (fine) box?.focus()
  }, [id, returned, fine, agentId])

  // A search result opens at the message it was found in, once the chat is
  // read, with the words it was found by marked; something an agent made, at
  // the reply it came in, with the thing itself lit. One further back waits
  // behind the skeleton while it's read to.
  const wanted = useSeek(id)
  const [focus, setFocus] = useState<{
    chat?: string
    id: string
    at: number
    words?: string[]
    spot?: Spot
    handed?: string
  }>()
  if (focus && focus.chat !== id) setFocus(undefined)
  const [seeking, setSeeking] = useState<string>()
  useLayoutEffect(() => {
    if (!id || !ready || !wanted) return
    doneSeeking(id)
    const words = matchOf(wanted)
    const handed = handedOf(wanted)
    const read = findRead(id, wanted)
    if (read.id) setFocus({ chat: id, id: read.id, at: Date.now(), words, handed })
    if (!read.more) return
    setSeeking(id)
    void findOlder(id, wanted).then((found) => {
      if (found) setFocus({ chat: id, id: found, at: Date.now(), words, handed })
      setSeeking((s) => (s === id ? undefined : s))
    })
  }, [id, ready, wanted])
  const reading = !!id && seeking === id
  const drawable = useDrawable(id, items, agentId)
  // (One just started here is on screen already.)
  const unshown = reading || (!drawable && id !== born.current)

  const fill = (text: string) => {
    composer.current?.setText(text)
    composer.current?.focus()
  }
  // A pasted umbrelOS key: connect every agent here instead of sending it (umbrel-key.tsx).
  const umbrelKey = useUmbrelKey({ agent, agents: agents.data ?? [], onConnected: fill })

  // Edit and resend: your last message goes back in the composer.
  const editable = useChats((s) => (id ? editableMessage(s.chats[id]) : undefined))

  // A reply that stopped at a limit: Murmur's server can keep the question and
  // ask it again when the model is back. (Words only: that's what it can send.)
  const restingUntil = useChats((s) => {
    const last = id ? s.chats[id]?.items.findLast((i) => i.kind !== 'next') : undefined
    return last?.kind === 'error' ? last.restingUntil : undefined
  })
  const checking = !!chat?.claim?.resting && shown !== chat.items
  const askRow = editable?.rowId ?? (checking ? chat?.items.findLast((i) => i.kind === 'user')?.rowId : undefined)
  const kept = useAskAgain((s) => id && agentId ? s.held[waitKey(agentId, id)] : undefined)
  const isHeld = isKept(kept, askRow)
  useEffect(() => {
    if (!id || !agentId || (!restingUntil && !isHeld)) return
    const look = () => document.visibilityState === 'visible' && void refreshAskAgain(agentId, [id])
    look()
    document.addEventListener('visibilitychange', look)
    // While one's kept, the server may ask it or let it go at any time: the note shouldn't say otherwise for long.
    const again = isHeld ? setInterval(look, 60_000) : undefined
    return () => {
      document.removeEventListener('visibilitychange', look)
      clearInterval(again)
    }
    // (Busy: the question being asked, by Murmur or by you, is when it stops being kept.)
  }, [id, agentId, restingUntil, isHeld, busy])
  // A failed retry may have left no resting note at all. Look when
  // opening or returning, and when the server lets go of the question.
  useEffect(() => {
    if (!id || !agentId || !ready || busy) return
    const look = () => void recoverQuestion(id, agentId)
    look()
    document.addEventListener('visibilitychange', look)
    const again = setInterval(look, 60_000)
    return () => {
      document.removeEventListener('visibilitychange', look)
      clearInterval(again)
    }
  }, [id, agentId, ready, chat?.runtimeId, busy, isHeld])
  const canAskAgain = !!editable || checking
  const whenBack = useMemo<AskAgain | undefined>(
    () =>
      id && agentId && canAskAgain
        ? {
            held: isHeld,
            onHold: (at) =>
              void askAgainAt(agentId, id, at, askRow).catch(() => toast.error('Couldn’t set that up. Try once more in a moment.')),
            onLetGo: () =>
              void dontAskAgain(agentId, id, kept || undefined).catch(() => toast.error('Couldn’t cancel that. Try once more in a moment.')),
          }
        : undefined,
    [id, agentId, canAskAgain, isHeld, askRow, kept],
  )
  const [rewrite, setRewrite] = useState<string | null>(null)
  if (rewrite && editable?.id !== rewrite) setRewrite(null)
  /** A message back in the box: the passages it answers above, its words under them. */
  const refill = (message: string) => {
    const { quotes, text } = splitQuotes(message)
    composer.current?.setQuotes(quotes)
    composer.current?.setText(text)
    composer.current?.focus()
  }
  const onEditMessage = useCallback((item: { id: string; text: string }) => {
    setRewrite(item.id)
    const { quotes, text } = splitQuotes(item.text)
    composer.current?.setQuotes(quotes)
    composer.current?.setText(text)
    composer.current?.focus()
  }, [])
  const cancelRewrite = () => {
    setRewrite(null)
    composer.current?.setQuotes([])
    composer.current?.setText('')
  }
  // Reply to a part of what the agent said: the passage waits above the box for your words, under any picked before it.
  const onQuote = useCallback((passage: string) => {
    composer.current?.addQuote(passage)
    composer.current?.focus()
  }, [])

  // This chat as one of the agent's: pinned, archived, or the main one.
  const listed = useAgentChatList(id ? agentId : undefined, { browsing: false })
  const shelved = useArchivedChats(id ? agentId : undefined).data
  const stored = id ? (listed.data?.find((c) => c.id === id) ?? shelved?.find((c) => c.id === id)) : undefined
  const act = useChatActions(agentId)
  const [renaming, setRenaming] = useState<AgentChat | null>(null)
  // A routine the agent suggested, whose card ran out, can still be set up here, once Hermes has said which cards are
  // still open. (Not in a chat from another app, Telegram say: it asks there.)
  const reached = useRef<string>(undefined)
  if (chat?.runtimeId) reached.current = id
  const offers = !!id && reached.current === id && runOfChat === null && !!listed.data && !sourceLabel(stored?.source ?? '')

  // The project it's in, if any: the chat wears its name and colour, and leads to its page.
  const { project: entering, gone: noProject } = useProject(isDraft ? projectId : undefined)
  const holding = useProjectOf(agentId, id ? (chat?.place ?? stored) : undefined)
  const project = entering ?? holding
  // Signed in again: what was written here before that begins it, as it was about to.
  const begin = useRef(start)
  begin.current = start
  const blank = isDraft && !!agent && (!projectId || !!project)
  useEffect(() => {
    if (!blank) return
    return onScreen(window.location.pathname, ({ messages, project, opts }) => {
      for (const { text, files } of messages) void begin.current(text, files, { agent: agentId, project, opts })
    })
  }, [blank, agentId, projectId])
  const { data: desk, isLoading: unread } = useDesk(project)
  const main = desk?.main?.chat === id
  const face = agent ? [{ id: agent.id, hue: agent.hue, state: buddy }] : []
  const subtitle = isDraft ? 'New chat' : project && main && agent ? `with ${agent.name}` : project && unread ? '' : name
  const blankDraft = isDraft && projectId ? newInProjectDraft(agentId, projectId) : newChatDraft(agentId)
  // Deleted meanwhile: it's a chat like any other, with what was typed.
  useEffect(() => {
    if (!noProject || !projectId) return
    carryDraft(newInProjectDraft(agentId, projectId), newChatDraft(agentId))
    navigate(`/chat/${agentId}/new`, { replace: true })
  }, [noProject, projectId, agentId, navigate])

  const post = (text: string, files: File[] = []) => {
    // Talking in an archived chat again brings it back among the rest.
    if (stored?.archived) void act.unarchive(stored)
    // A routine's run that Hermes keeps as it ran goes on in a chat of its own, and you with it.
    if (id && runOfChat)
      return replyInRun(id, text, files)
        .then((copy) => {
          if (!copy) return
          void qc.invalidateQueries({ queryKey: ['chats', agentId] })
          navigate(`/chat/${agentId}/${copy}`, { replace: true })
        })
        .catch(() => {
          toast.error('Couldn’t send that. Try again.')
          refill(text)
        })
    return id ? send(id, text, files) : start(text, files)
  }
  // A question asked from elsewhere (the Apps sheet) opens this blank chat as if typed.
  const opening = isDraft && agent && !starting
  useEffect(() => {
    if (!opening) return
    const text = takeOpeningLine(agentId)
    if (text) void post(text)
    // Only when the blank chat first shows for this agent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opening, agentId])

  // The agent's apps, passwords and cards, from the composer's +: each opens over the chat, and an app's
  // question to try is asked here. Apps' "Add a login" opens Passwords over the chat too.
  const [appsSheet, setAppsSheet] = useSheetState<boolean>('appsSheet', false)
  const [mcpSheet, setMcpSheet] = useSheetState<boolean>('mcpSheet', false)
  const appsItem = useAppsPlusItem(agent, () => setAppsSheet(true))
  const [vaultSheet, setVaultSheet] = useSheetState<boolean>('vaultSheet', false)
  const [adding, setAdding] = useState<{ kind: VaultKind; site?: string }>()
  const vaultItems = useVaultPlusItems(agent, (start) => {
    if (start) setAdding({ kind: start })
    setVaultSheet(true)
  })
  const ask = (question: string) => (busy ? fill(question) : void post(question))

  const onSend = (text: string, files: File[]) => {
    if (rewrite && id && !files.length) {
      setRewrite(null)
      resend(id, rewrite, text).catch(() => {
        setRewrite(rewrite)
        toast.error('Couldn’t send your edit. Try again.')
        refill(text)
      })
      return
    }
    setRewrite(null)
    return post(text, files)
  }

  // Slash commands.
  const catalog = useCatalog(agent ? agentId : undefined)
  const commands = useMemo(
    () =>
      commandList(
        id
          ? ([
              'new',
              'btw',
              // (Only while there's a reply to ask after.)
              ...(busy ? (['queue'] as const) : []),
              'model',
              'think',
              'retry',
              'undo',
              'rename',
              'goal',
              'stop',
            ] satisfies CommandName[])
          : (['new', 'model', 'think'] satisfies CommandName[]),
      ),
    [id, busy],
  )
  const [modelSheet, setModelSheet] = useSheetState<boolean>('modelSheet', false)
  // What the agent remembers of this chat and what it's cost, in a sheet from the menu.
  const usage = useChatUsage(chat).data
  const [info, setInfo] = useSheetState<boolean>('info', false)
  // Agreeing to stop asking in this chat; from a request's own "…", that request is allowed with it.
  const [stopAsking, setStopAsking] = useState<{ requestId?: string; key?: string } | null>(null)
  useEffect(() => {
    if (stopAsking?.requestId && (!id || !canStopAsking(id, stopAsking.requestId, stopAsking.key))) setStopAsking(null)
  }, [id, items, stopAsking])
  // From the chat itself: Hermes's own count (`compressions`) goes up for a summary it then refuses.
  const summarized = useMemo(
    () => !!chat?.summarized || items.some((i) => i.kind === 'compaction' && i.status === 'done'),
    [chat?.summarized, items],
  )
  const thinkingDefault = useThinkingDefault(agentId).data
  const thinking = thinkingOf(effort, thinkingDefault)
  const qc = useQueryClient()

  const onCommand = (raw: string, arg: string): boolean | void => {
    const name = raw.toLowerCase()
    const later = () => {
      toast(`Send a message first, then try /${name}.`)
      return false
    }
    const oops = (fallback: string) => (e: unknown) =>
      toast.error(e instanceof Error && /wait for/i.test(e.message) ? e.message : fallback)
    // Hermes's names for what messages already do here: one sent while the agent works steers it
    // (/steer), and Ask next (/queue, /q) waits for the reply instead.
    const said = SAID.get(catalog.data?.canon.get(name) ?? name) ?? SAID.get(name)
    if (said) {
      if (!arg) {
        toast(said === 'queue' ? 'Add what to ask next.' : 'Add what to say.')
        return false
      }
      if (said === 'steer' || !id || !busy) return void post(arg)
      return void sendNext(id, arg)
    }
    if (isCurated(name)) {
      switch (name) {
        case 'new':
          return newChat()
        case 'model':
          return setModelSheet(true)
        case 'think': {
          const level = (['auto', 'quick', 'deep', 'max'] as const).find((t) => t === arg.toLowerCase())
          if (level) return onThinking(level)
          if (arg) toast('Try /think quick, deep, max or auto.')
          fill('/think ')
          return false
        }
        case 'stop':
          if (!id) return later()
          return void stop(id)
        case 'retry':
          if (!id) return later()
          if (busy) return void toast('Wait for the reply to finish, then try again.')
          return void regenerate(id).catch(oops('Couldn’t try again. Try once more in a moment.'))
        case 'undo':
          if (!id) return later()
          setRewrite(null)
          return void undo(id).then((text) => {
            if (text === undefined) return void toast('Nothing to undo yet.')
            if (text) refill(text)
            toast('Took back your last message.')
          }, (e) => oops(cantUndo(e))(e))
        case 'rename':
          if (!id) return later()
          if (!arg) {
            toast('Add a title after /rename.')
            return false
          }
          return void renameChat(id, arg).then(
            () => {
              changeChatName(qc, agentId, id, arg)
              void qc.invalidateQueries({ queryKey: ['chats', agentId] })
              toast.success(`Renamed to “${arg}”`)
            },
            (e) =>
              titleTaken(e)
                ? toast.error(`Another chat is already called “${arg}”.`)
                : oops('Couldn’t rename this chat. Try again.')(e),
          )
        case 'btw':
          if (!id) return later()
          if (!arg) {
            toast('Add your question after /btw.')
            return false
          }
          return void askAside(id, arg)
        case 'goal':
          if (!id) return later()
          return void runSlash(id, `/goal ${arg}`.trim())
      }
    }
    // Anything else goes to Hermes as typed, if it knows the command.
    const known = catalog.data?.canon.get(name)
    if (catalog.data && !known) {
      toast.error(`There’s no /${name} command. Type / to see what you can do.`)
      return false
    }
    if (known && catalog.data?.elsewhere.has(known)) {
      toast(`/${name} isn’t available in Murmur.`)
      return false
    }
    if (!id) return later()
    void runSlash(id, `/${name}${arg ? ` ${arg}` : ''}`).then((r) => {
      if (r.prefill) fill(r.prefill)
      // It may have changed how the agent thinks, or whether it shows it (/reasoning).
      void qc.invalidateQueries({ queryKey: thinkingQuery(agentId).queryKey })
    })
  }

  const onGoal = (action: 'pause' | 'resume' | 'clear') => {
    if (!id) return
    runSlash(id, `/goal ${action}`, { quiet: true }).then(
      () =>
        toast(action === 'clear' ? 'Goal cleared.' : action === 'pause' ? 'Goal paused.' : 'Back to work on the goal.'),
      () => toast.error('Couldn’t change the goal. Try again.'),
    )
  }

  // Reading a reply aloud stops when you leave its chat.
  useEffect(
    () => () => {
      if (useSpeech.getState().key?.startsWith(`${id ?? ''}:`)) stopSpeaking()
    },
    [id],
  )

  // Files and widgets in the thread load from this chat's agent; widgets
  // talk back through hidden turns.
  const turns = chat?.turns
  const media = useMemo<MediaContext>(
    () => ({
      sessionId: id,
      profile: agentId,
      revision: turns ?? 0,
      onWidgetSend: id ? (prompt) => sendHidden(id, prompt) : undefined,
    }),
    [id, agentId, turns],
  )

  const onPick = (next: ModelPick) => {
    if (!id) return setDraftPick(next)
    setChatModel(id, next.model, next.provider).catch(() => toast.error('Couldn’t switch models. Try again.'))
  }
  const onThinking = (t: Thinking) => {
    if (!id) return setDraftEffort(t === 'auto' ? undefined : EFFORT[t])
    const task = t === 'auto' ? resetChatReasoning(id) : setChatReasoning(id, EFFORT[t])
    task.catch(() => toast.error('Couldn’t change thinking. Try again.'))
  }

  const speaker = useMemo(() => agent && speakerOf(agent), [agent])
  const root = useRef<HTMLDivElement>(null)

  // Esc stops the reply (listed as "Stop reply" in src/features/commands/shortcuts.tsx),
  // unless it's closing something first: a sheet, a menu, the palette, an edit, dictation. (Android's Back never stops one.)
  const stopNow = useRef<() => void>(undefined)
  stopNow.current = busy ? (id ? () => void stop(id) : starting ? stopMaking : undefined) : undefined
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || isBack(e) || e.defaultPrevented || e.isComposing || !stopNow.current) return
      // (Where the key was pressed: something elsewhere may have just let go of focus.)
      const at = e.target instanceof Node ? e.target : null
      if (at && at !== document.body && at !== document.documentElement && !root.current?.contains(at)) return
      if (document.querySelector('[data-sheet][data-state="open"], [role="menu"], [role="dialog"], [role="listbox"]')) return
      e.preventDefault()
      stopNow.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const newChat = () => navigate(project ? newChatIn(project, agentId) : `/chat/${agentId}/new`)

  // Continue in a new chat, under a reply: the chat up to there becomes one of its own, and
  // you're in it. While it's made, what came after the reply falls away; if it can't be, it
  // all comes back and you're where you were. Not offered in a routine's run, which is a report.
  const [cut, setCut] = useState<{ chat: string; item: string }>()
  /** The chat made that way just now: its "Continued from" line opens into place. */
  const [continued, setContinued] = useState<string>()
  const carryOn = (itemId: string) => {
    if (!id || cut) return
    setCut({ chat: id, item: itemId })
    const settled = new Promise((resolve) => setTimeout(resolve, SETTLE_MS))
    continueFrom(id, itemId)
      .then(async (copy) => {
        await settled
        setContinued(copy)
        void qc.invalidateQueries({ queryKey: ['chats', agentId] })
        navigate(`/chat/${agentId}/${copy}`)
      })
      .catch((e) => toast.error(cantContinue(e)))
      .finally(() => setCut(undefined))
  }
  // Where this chat was carried on from, and the way back: to that chat, at the reply it left from.
  const from = chat?.from
  const backToOrigin = () => {
    if (!from) return
    const left = chat.items.findLast((i) => i.kind === 'assistant' && i.at < from.at)
    if (left?.kind === 'assistant') seekSaid(from.id, { at: left.at, text: left.text })
    navigate(`/chat/${agentId}/${from.id}`)
  }

  // A call with the agent, over this chat. Every turn lands in the thread.
  // (A call started in a blank chat carries on into the chat its first turn makes.)
  const ours = (s: { chatId?: string; profile?: string }) =>
    s.profile === agentId &&
    (s.chatId ? s.chatId === id || s.chatId === born.current : isDraft || (!!id && id === born.current))
  const talkOpen = useTalk((s) => s.open && !s.minimized && ours(s))
  const inCall = useTalk((s) => s.open && ours(s))
  const callAction = useCallAction(agentId, inCall)
  const working = !!id && busy && !inCall && !runOfChat
  const onWaiting = useCallback(async (itemId: string, action: 'now' | 'edit' | 'back') => {
    if (!id || getChat(id)?.profile !== agentId) return
    const at = visit.current
    const message = await changeNext(id, itemId, action)
    if (visit.current !== at || !valid() || getChat(id)?.profile !== agentId) return
    if (message) composer.current?.editWaiting(message)
    else if (fine) composer.current?.focus()
  }, [id, fine, agentId, valid])
  // Give focus back as soon as the chat can take it, even while the call folds away.
  const returnTo = useRef<'call' | 'composer'>(undefined)
  useLayoutEffect(() => {
    if (talkOpen) returnTo.current = 'call'
    else if (returnTo.current) {
      if (returnTo.current === 'composer') composer.current?.focus()
      else root.current?.querySelector<HTMLButtonElement>('[data-call]')?.focus({ preventScroll: true })
      returnTo.current = undefined
    }
  }, [talkOpen])
  const [secure, setSecure] = useState(false)
  const talkVoice = useVoice(agent ? agentId : undefined)
  const [voiceSheet, setVoiceSheet] = useState<'start' | 'change' | null>(null)
  const refreshVoice = useVoiceRefresh()
  /** How a call with this voice listens and speaks; null when a voice someone chose can't speak. */
  const planFor = (v: Voice): CallPlan | null => {
    // Nobody has picked a voice (or Murmur did): the best this Hermes already has, saved as it connects.
    if (v.unset || v.auto) {
      const [choice, ...rest] = pickVoice(v, agent?.provider)
      // Nothing here can talk yet: the sheet says what's missing.
      if (!choice) return null
      const save = async (c: AutoVoice) => {
        if (c === 'own') return
        await chooseVoice(agentId, c, { auto: true, language: agentLanguage(v) }).catch(() => {})
        void refreshVoice(agentId)
      }
      // (Already this voice: nothing to save.)
      const setup = choice === v.choice && v.ready ? Promise.resolve() : save(choice)
      return {
        engine: engineOf(choice),
        stream: choice === 'local' && !!v.plugin,
        fallbackStream: !!v.plugin,
        keeps: !!v.plugin,
        fallbacks: rest.map(engineOf),
        // After the first choice's own save, so the fallback is the one Hermes keeps.
        onFallback: (engine) => setup.then(() => save(rest.find((c) => engineOf(c) === engine)!)),
        setup,
      }
    }
    return v.ready ? { engine: engineOf(v.choice), stream: v.choice === 'local' && !!v.plugin, keeps: !!v.plugin } : null
  }
  const onCall = (from: { x: number; y: number }) => {
    if (!agent) return
    // Browsers only lend the microphone to secure pages.
    if (!micSupported()) return setSecure(true)
    const v = talkVoice.data
    // Hermes hasn't said yet how this agent talks (it's slow just after it starts): the call opens
    // now, since the tap is what lets it make sound, and finds its voice when the answer's in.
    if (!v)
      return call(
        from,
        talkVoice.refetch().then(({ data }) => {
          const plan = data ? planFor(data) : null
          if (!plan) setVoiceSheet('start')
          return plan
        }),
      )
    const plan = planFor(v)
    // A voice someone chose that can't speak asks for another.
    if (!plan) return setVoiceSheet('start')
    call(from, plan)
  }
  const call = (from: { x: number; y: number }, plan: CallPlan | Promise<CallPlan | null>) => {
    if (!agent) return
    startCall({
      ...(plan instanceof Promise ? { plan } : plan),
      chatId: id,
      profile: agentId,
      origin: from,
      name: agent.name,
      newChat: id
        ? undefined
        : async () => {
            const at = visit.current
            const newId = await create()
            bornAs(newId, agentId, at)
            return newId
          },
    })
  }
  // Leaving the chat hangs up (and lets go of the microphone).
  const mine = useRef(ours)
  useEffect(() => {
    mine.current = ours
  })
  useEffect(
    () => () => {
      const s = useTalk.getState()
      if (s.open && mine.current(s)) endCall()
    },
    [agentId],
  )
  useEffect(() => {
    const s = useTalk.getState()
    if (s.open && !ours(s)) endCall()
  }, [id])
  // Reopened over HTTPS from the sheet: one tap from the call.
  const [resumed, setResumed] = useState(false)
  useEffect(() => {
    if (window.location.hash !== '#talk' || !agent) return
    history.replaceState(null, '', window.location.pathname + window.location.search)
    if (micSupported()) setResumed(true)
  }, [agent])
  // Opened to call (…/new?call=1, as Home's Call does): the call starts as if Call had been pressed
  // here, growing from where that button sits, once the screen has landed. The address loses the mark
  // first, so coming back to it or reloading never calls again. An agent that can't be called (it's
  // gone, or the chat couldn't be opened: the button is missing or off) just gets its chat.
  const toCall = useRef<{ arrival: number; shortcut: boolean } | undefined>(undefined)
  const [offered, setOffered] = useState(false)
  // (The offer was this chat's: going somewhere else puts it away.)
  useEffect(() => setOffered(false), [agentId, chatId])
  useEffect(() => {
    if (takeCallShortcut(arrival)) {
      toCall.current = { arrival, shortcut: true }
      return
    }
    const params = new URLSearchParams(window.location.search)
    if (params.get('call') !== '1') return
    params.delete('call')
    const rest = params.toString()
    history.replaceState(history.state, '', window.location.pathname + (rest ? `?${rest}` : '') + window.location.hash)
    toCall.current = { arrival, shortcut: false }
  }, [arrival])
  useEffect(() => {
    if (toCall.current?.arrival !== arrival) return
    const { shortcut } = toCall.current
    // (Who the agents are may still be on its way.)
    if (!agent && !agents.isFetched) return
    if (!agent || openError) {
      toCall.current = undefined
      return
    }
    return landed(() => {
      toCall.current = undefined
      const button = root.current?.querySelector<HTMLButtonElement>('[data-call]')
      if (!button || button.disabled || (shortcut && document.hidden)) return
      // The phone's shortcut already asked for this call and both apps allow playback.
      // A link opened without a tap still offers the call first.
      if (!shortcut && navigator.userActivation && !navigator.userActivation.isActive && micSupported()) return setOffered(true)
      setOffered(false)
      button.click()
    })
  }, [arrival, agent, agents.isFetched, openError])
  // The agent's own page holds its other chats, routines, memory and settings.
  const openAgent = () => navigate(project ? `/project/${encodeURIComponent(project.id)}` : `/agent/${agentId}`)
  const goal = chat?.goal
  // What's going on in the rest of Murmur while you're in here, as far as
  // Back leads: Home, or this agent's page when the chat was opened from it.
  const [location] = useLocation()
  const up = useUpFrom(location)
  const backToAgent = up !== '/'
  const elsewhere = useElsewhere(id, backToAgent ? agentId : undefined, agentId)

  // Copy or share the whole chat.
  const hasMessages = items.some((i) => i.kind === 'user' || i.kind === 'assistant')
  // Then pin, rename, archive or delete it, as from its line in the lists. Archived or
  // deleted, it's left for the list it was in (on a wide screen, the agent's main chat).
  const options = useWithProject(agentId, stored, stored
    ? chatOptions(stored, act, {
        rename: setRenaming,
        leave: () => wide ? navigate(act.away(stored)) : navigate(up, { state: 'back' }),
      }).menu
    : [])
  // A long chat is read a page at a time: finding in it, or taking it with you, reads the rest.
  const whole = useMemo(() => (id && chat?.older ? () => loadWhole(id) : undefined), [id, chat?.older])
  // Find in chat: each place comes into sight in the thread, which marks nothing itself.
  const asked = useRef(0)
  const startFind = useRef<() => void>(null)
  // Going ahead without asking, for this chat: offered once Hermes has said where it stands
  // (one that doesn't say can't do it), and not where asking is off for all of Hermes.
  const unasked = chat?.unasked
  const askAgain = () => {
    if (!id) return
    setChatUnasked(id, false).then(
      () => toast.success(`${agent ? clip(agent.name) : 'Your agent'} will ask first again`),
      () => toast.error('Couldn’t turn asking back on. Check that Hermes is running, then try again.'),
    )
  }
  const asking =
    unasked === false
      ? [{ label: 'Stop asking…', icon: StopAskingIcon, onSelect: () => setStopAsking({}) }]
      : unasked === 'chat'
        ? [{ label: ASK_AGAIN, icon: AskAgainIcon, onSelect: askAgain }]
        : []
  const menu = useChatMenu({
    text: () => {
      if (!agent || !hasMessages) return
      const all = id ? (getChat(id)?.items ?? items) : items
      const title = name || `Chat with ${agent.name}`
      return { title, text: transcript(all, { title, agent: agent.name }) }
    },
    whole,
    find: () => startFind.current?.(),
    more: id
      ? [
          { label: 'Chat info', icon: Info, onSelect: () => setInfo(true) },
          ...asking,
          ...options.map((o, i) => ({ ...o, divider: i === 0 })),
        ]
      : [],
  })

  // What hangs under the header: a goal, "Not asking first", or both.
  const hangs = goal && unasked ? 2 : goal || unasked ? 1 : 0
  useHangs(hangs, root)

  if (gone) return <AgentGone />

  return (
    // Under reduced motion, everything in the chat crossfades instead of moving.
    <MotionConfig reducedMotion="user">
      <div
        ref={root}
        // With the keyboard up, the chat is what's left above it.
        className="hue-scope relative flex h-dvh flex-col overflow-hidden bg-bg safe-x talk-under keyboard:h-[calc(100dvh-var(--keyboard))]"
        data-talk={talkOpen || undefined}
        inert={!!agent && talkOpen}
        style={{ '--hue': project?.hue ?? agent?.hue ?? 278 } as CSSProperties}
      >
        {/* The agent's colour, barely there, behind the header. */}
        <Light />
        <ChatFind
          start={startFind}
          chat={`${agentId}/${id && id !== born.current ? id : 'new'}`}
          items={items}
          stream={stream}
          root={root}
          whole={whole}
          hasMessages={hasMessages}
          onDone={() => { if (fine) composer.current?.focus() }}
          show={(itemId, spot) => {
            asked.current = Math.max(Date.now(), asked.current + 1)
            setFocus({ chat: id, id: itemId, at: asked.current, spot })
          }}
        >
          {(bar) => <>
            {/* The thread dissolves into the top of the page before it reaches the bar. (Find's bar is frost, as it was.) */}
            <HeaderFade hidden={!!bar} hangs={hangs}>
              <Light />
            </HeaderFade>

            {/* The screen's heading, for finding your way by headings; the header shows the name.
                (A chat that's gone has its own.) */}
            {!openError && <h1 className="sr-only">{agent ? `Chat with ${agent.name}` : 'Chat'}</h1>}

            {!wide && <WhatElse here={id && agentId} />}
            <ChatHeader
              agent={agent}
              buddy={buddy}
              project={project && { name: project.name, face: <ProjectTile look={project} size={38} peeks={face} /> }}
              subtitle={subtitle}
              showBack={!wide}
              onNewChat={newChat}
              onOpenAgent={openAgent}
              vibes={chat?.vibes}
              below={
                <div className="flex flex-col gap-1.5">
                  <GoalChip goal={goal} onAction={onGoal} />
                  <AskingChip unasked={unasked} agent={agent} onAskAgain={askAgain} />
                </div>
              }
              backBadge={<BackBadge unread={elsewhere.unread} waiting={elsewhere.waiting} />}
              backHint={backHint(elsewhere.unread, elsewhere.waiting)}
              menu={wide && hasMessages && <ChatMenuButton menu={menu} />}
              call={agent && callAction && <CallButton name={agent.name} live={inCall} disabled={openError} plain={!wide} onCall={onCall} />}
              titleProps={hasMessages ? menu.hold : undefined}
              find={bar}
            />
          </>}
        </ChatFind>

        <AskAgainContext.Provider value={whenBack}>
          <Thread
            remember={id ? location : undefined}
            preview={!!chat?.asOf || !!chat?.preview}
            // A fresh thread per chat, except the one just started here: it carries on in place.
            key={id && id !== born.current ? id : 'new'}
            items={unshown ? NONE : items}
            stream={stream}
            busy={busy && !unshown}
            focus={focus?.chat === id ? focus : undefined}
            agent={speaker}
            onOlder={id && chat?.older ? () => loadOlder(id) : undefined}
            waiting={!connected}
            offers={offers}
            onWaiting={id && !inCall ? onWaiting : undefined}
            sendNow={connected}
            lead={
              id && agent && runOfChat ? (
                <RunHeader
                  agent={agent}
                  chatId={id}
                  routineId={runOfChat.routineId}
                  title={chat?.title}
                  ranAt={run.ranAt}
                />
              ) : agent && brief ? (
                <Started
                  project={project}
                  by={starter ?? agent}
                  from={brief.started!.chat}
                  brief={brief.text}
                  onOpen={() => navigate(`/chat/${(starter ?? agent).id}/${brief.started!.chat}`)}
                />
              ) : id && from && runOfChat === null ? (
                <ContinuedFrom
                  name={from.title === BOT_CHAT ? MAIN_CHAT : readable(from.title, { files: false })}
                  fresh={id === continued}
                  onOpen={backToOrigin}
                />
              ) : undefined
            }
            media={media}
            // The header floats over the messages; they scroll up toward it and dissolve.
            // Room under the header for what hangs there: a goal, "Not asking first", or both.
            className={
              hangs === 2
                ? 'flex-1 [&_[role=log]]:pt-[calc(9.375rem+env(safe-area-inset-top))]'
                : hangs === 1
                  ? 'flex-1 [&_[role=log]]:pt-[calc(7rem+env(safe-area-inset-top))]'
                  : 'flex-1 [&_[role=log]]:pt-[calc(4.5rem+env(safe-area-inset-top))]'
            }
            emptyState={
              unshown ? (
                <ThreadSkeleton />
              ) : openError ? (
                <NotFound
                  hue={agent?.hue}
                  title="This chat isn’t here anymore"
                  body="It may have been deleted. You can start a new one."
                  action="New chat"
                  onAction={newChat}
                />
              ) : shut ? (
                <NotFound
                  hue={agent?.hue}
                  title="Can’t open this chat right now"
                  body="Something got in the way. Try again in a moment."
                  action="Try again"
                  onAction={readUnread}
                />
              ) : agent && (isDraft || (chat?.ready && !busy)) ? (
                project ? <NewHere project={project} agent={agent} face={[{ ...face[0], state: typing ? 'listening' : 'idle' }]} /> :
                <EmptyState agent={agent} buddy={away ? 'offline' : typing ? 'listening' : 'idle'} onStart={(prompt) => post(prompt)} />
              ) : id && away && chat?.unkept && !chat.ready ? (
                // Out of reach, and not one this device kept: nothing to try, it comes by itself.
                <NotFound
                  hue={agent?.hue}
                  title="This chat isn’t on this device"
                  body={`It’ll be here as soon as ${agent ? clip(agent.name) : 'your agent'} is back in reach.`}
                />
              ) : id && !chat?.ready ? (
                <ThreadSkeleton stalled={chat?.stalled} onRetry={readUnread} />
              ) : null
            }
            onApprove={(requestId, choice, key, kept) => id && answerApproval(id, requestId, choice, key, undefined, kept)}
            onStopAsking={unasked === false ? (requestId, key) => setStopAsking({ requestId, key }) : undefined}
            onAnswer={(requestId, answers) => id && answerQuestion(id, requestId, answers)}
            onSecret={(requestId, value) => id && answerSecret(id, requestId, value)}
            // A fresh reply to the message Hermes already saved, rather than a second copy of it.
            onRetry={
              id
                ? () => {
                    if (agentId && !cardOwner(agentId)) return
                    const dashboard = chatModel(hermes) === 'legacy' || kept?.wait?.now === false
                    if (agentId && pendingPress(agentId, id)) return
                    const retry = isHeld && agentId && kept
                      ? retryOnServer(id, (checked) => dashboard
                        ? dontAskAgain(agentId, id, kept, checked)
                        : tryKept(agentId, id, true, kept, checked), dashboard)
                      : regenerate(id)
                    void retry.catch(() => {
                      if (isHeld && agentId) void recoverQuestion(id, agentId)
                      toast.error('Couldn’t try again. Try once more in a moment.')
                    })
                  }
                : undefined
            }
            onErrorAction={(action) => {
              if (action === 'models') {
                // The models of the server this agent lives on.
                chooseSettingsHermes(hermesOf(agentId))
                return navigate('/settings/models')
              }
              if (action === 'continue-here' && id) {
                return void continueHere(id)
                  .then((copy) => copy && navigate(`/chat/${agentId}/${copy}`, { replace: true }))
                  .catch(() => toast.error('Couldn’t copy this chat. Try again.'))
              }
              newChat()
            }}
            editableId={editable?.id}
            editingId={rewrite ?? undefined}
            onEdit={onEditMessage}
            onDismiss={id ? (itemId) => dismissItem(id, itemId) : undefined}
            onReact={id ? (itemId, emoji) => void react(id, itemId, emoji).catch(() => toast.error('Couldn’t react to that. Try again.')) : undefined}
            onStopHelper={id ? (helper) => void stopHelper(id, helper).catch(() => toast.error('Couldn’t stop that helper. Try again.')) : undefined}
            onContinue={id && runOfChat === null ? carryOn : undefined}
            cut={cut && cut.chat === id ? cut.item : undefined}
            onQuote={typable ? onQuote : undefined}
            footer={
              <Composer
                handle={composer}
                onSend={onSend}
                reply={working && id && agent ? {
                  name: agent.name,
                  ask: (text) => void sendNext(id, text),
                  change: connected && status !== 'waiting' ? (text) => changeCourse(id, text) : undefined,
                } : undefined}
                onStop={id ? () => void stop(id) : starting ? stopMaking : undefined}
                busy={busy}
                disabled={!typable}
                placeholder={agent ? `Message ${clip(agent.name)}` : 'Message'}
                draftKey={openError ? undefined : id ? { id, profile: agentId } : blankDraft}
                commands={commands}
                extraCommands={id ? catalog.data?.commands : undefined}
                onCommand={onCommand}
                commandCurrent={{ think: thinking }}
                editing={!!rewrite}
                onCancelEdit={cancelRewrite}
                onTypingChange={setTyping}
                voice={agentId}
                above={(text) => (
                  <>
                    {shut && !!chat?.items.length && <CantOpen onRetry={readUnread} />}
                    <StillRunning
                      // While it's replying the agent is plainly at work; this is for after. Out of reach, it can't be told or stopped.
                      running={busy || away ? undefined : chat?.running}
                      stopping={chat?.stopping}
                      onStop={() => id && void stopRunning(id).catch(() => toast.error('Couldn’t stop that. Try again.'))}
                    />
                    {!!chat?.asOf && (away || chat.stalled) && <LastSeen at={chat.asOf} />}
                    {agent && <ChatConnectCard chatId={id} runtimeId={chat?.runtimeId} agent={agent} />}
                    {umbrelKey.above(text)}
                    {project && agent && <Together key={id} project={project} agent={agent} text={text} take={takeText} />}
                  </>
                )}
                onBeforeSend={(text) => !valid() || (!!id && getChat(id)?.profile !== agentId) || umbrelKey.beforeSend(text)}
                more={appsItem && [appsItem, ...vaultItems]}
                // What the chat thinks with, in sight by the mic at every width: a tap away from changing it.
                accessory={
                  agent && (
                    <ModelChip
                      agent={agent}
                      pick={pick}
                      effort={effort}
                      onPick={onPick}
                      onThinking={onThinking}
                      open={modelSheet}
                      onOpenChange={setModelSheet}
                    />
                  )
                }
              />
            }
          />
        </AskAgainContext.Provider>

        <ChatMenu menu={menu} />
        <StopAskingSheet
          open={!!stopAsking}
          agent={agent}
          onClose={() => setStopAsking(null)}
          onConfirm={async () => {
            if (!id) return
            if (stopAsking?.requestId && !canStopAsking(id, stopAsking.requestId, stopAsking.key)) return
            await setChatUnasked(id, true)
            // Asked from a request: that's the first thing it goes ahead with.
            if (stopAsking?.requestId) answerApproval(id, stopAsking.requestId, 'once', stopAsking.key)
          }}
        />
        {agent && (
          <RenameChatSheet
            agent={agent}
            chat={renaming}
            onClose={() => setRenaming(null)}
            onRename={(title) => act.rename(renaming!, title)}
          />
        )}
        {agent && (
          <ChatInfoSheet
            open={info}
            onOpenChange={setInfo}
            agent={agent}
            usage={usage}
            summarized={summarized}
            runtimeId={chat?.runtimeId}
          />
        )}
        {agent && (
          <AppsSheet
            agent={agent}
            open={appsSheet}
            onOpenChange={setAppsSheet}
            onAddLogin={(site) => {
              setAppsSheet(false)
              setAdding({ kind: 'login', site })
              setVaultSheet(true)
            }}
            onMcp={() => {
              setAppsSheet(false)
              setMcpSheet(true)
            }}
            onAsk={ask}
          />
        )}
        {agent && (
          <McpSheet
            agent={agent}
            open={mcpSheet}
            onOpenChange={setMcpSheet}
            onAddLogin={(site) => {
              setAdding({ kind: 'login', site })
              setVaultSheet(true)
            }}
            onAsk={ask}
          />
        )}
        {agent && <VaultSheet agent={agent} open={vaultSheet} onOpenChange={setVaultSheet} adding={adding} />}

        {agent && inCall && (
          <TalkCall
            name={agent.name}
            hue={agent.hue}
            seed={agent.id}
            media={media}
            onType={() => {
              returnTo.current = 'composer'
              setMinimized(true)
            }}
            local={talkVoice.data?.local}
            voice={talkVoice.data?.choice}
            onSetup={() => {
              setMinimized(true)
              setVoiceSheet('change')
            }}
          />
        )}
        {agent && (
          <VoiceSheet
            open={!!voiceSheet}
            onOpenChange={(open) => !open && setVoiceSheet(null)}
            profile={agentId}
            name={agent.name}
            hue={agent.hue}
            provider={agent.provider}
            onChosen={
              inCall
                ? (choice) => {
                    const plugin = !!talkVoice.data?.plugin
                    switchVoice({ engine: engineOf(choice), stream: choice === 'local' && plugin, fallbackStream: plugin, keeps: plugin }, choice === 'local' ? 'Local' : VOICE_NAMES[choice])
                  }
                : undefined
            }
            onStart={voiceSheet === 'start' ? (from, choice) => call(from, { engine: engineOf(choice), stream: choice === 'local' && !!talkVoice.data?.plugin, keeps: !!talkVoice.data?.plugin }) : undefined}
          />
        )}
        <SecureSheet
          open={secure || resumed}
          ready={resumed}
          onOpenChange={(open) => (setSecure(open), !open && setResumed(false))}
          name={agent?.name ?? 'your agent'}
          onStart={(from) => {
            setResumed(false)
            onCall(from)
          }}
        />

        <CallOffer
          open={offered}
          onOpenChange={setOffered}
          agent={agent}
          onStart={(from) => {
            setOffered(false)
            onCall(from)
          }}
        />

        <DropZone
          disabled={!agent || !!starting}
          label={agent ? `Send to ${agent.name}` : 'Drop to attach'}
          onFiles={(files) => composer.current?.addFiles(files)}
        />

      </div>
    </MotionConfig>
  )
}

/** Runs `then` once the screen has finished arriving: a page sliding in has landed (or isn't going to). */
function landed(then: () => void) {
  const page = document.documentElement
  const began = performance.now()
  const look = () => {
    if (page.dataset.nav && performance.now() - began < 700) frame = requestAnimationFrame(look)
    else then()
  }
  let frame = requestAnimationFrame(look)
  return () => cancelAnimationFrame(frame)
}

/** The agent's colour as a soft light from the top of the screen. (Drawn twice: behind everything, and in what the thread dissolves into.) */
function Light() {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-x-0 top-0 h-80 bg-[radial-gradient(60%_100%_at_50%_0%,var(--accent-soft),transparent)] opacity-80"
    />
  )
}

// Find reads the reply as it grows, even if it's outside the rows on screen.
// Only the bar needs to follow those changes, and only while it's open.
function ChatFind({ start, items, stream, hasMessages, onDone, children, ...options }: Parameters<typeof useFind>[0] & {
  start: RefObject<(() => void) | null>
  stream?: WordStream
  hasMessages: boolean
  onDone: () => void
  children: (bar: ReactNode) => ReactNode
}) {
  const [reading, setReading] = useState(false)
  const active = reading ? stream : undefined
  const words = useSyncExternalStore(active?.subscribe ?? idle, active?.read ?? noWords, noWords)
  const current = useMemo(() => {
    if (words?.kind !== 'assistant') return items
    const at = items.findLastIndex((i) => i.id === words.id)
    if (at < 0) return items
    const copy = items.slice()
    copy[at] = words
    return copy
  }, [items, words])
  const find = useFind({ ...options, items: current })
  if (reading !== find.open) setReading(find.open)
  useImperativeHandle(start, () => find.start, [find.start])
  const doneFinding = () => {
    find.done()
    onDone()
  }

  // ⌘F finds in the chat, since the browser's own Find only reads the messages drawn near where
  // you are. Pressed again from the field it's the browser's after all. ⌘G and ⇧⌘G step, as Enter
  // does, and Esc puts it away (before it would stop a reply).
  const finding = useRef({ find, hasMessages, doneFinding })
  finding.current = { find, hasMessages, doneFinding }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return
      const { find, hasMessages, doneFinding } = finding.current
      // (A sheet or a menu that's up has the keys.)
      const over = () =>
        !!document.querySelector(
          '[data-sheet][data-state="open"], [role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"]',
        )
      const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
      const key = e.key.toLowerCase()
      if (key === 'escape' && find.open && !mod && !over()) {
        e.preventDefault()
        doneFinding()
      } else if (mod && !e.altKey && !e.shiftKey && key === 'f') {
        if (!hasMessages || (find.open && document.activeElement === find.input.current) || over()) return
        e.preventDefault()
        find.start()
      } else if (mod && !e.altKey && key === 'g' && find.open && !over()) {
        e.preventDefault()
        if (e.shiftKey) find.newer()
        else find.older()
      }
    }
    // (Ahead of the page's own keys: Esc here isn't Stop.)
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  return children(find.open && <FindBar find={find} onDone={doneFinding} />)
}
const idle = () => () => {}
const noWords = () => undefined

/**
 * The store tags items with who said them (for groups); one-to-one, the name
 * would just repeat. Each item keeps its untagged copy, so while a reply
 * streams only the item that changed is new and the rest of the thread stays put.
 */
const untagged = new WeakMap<ChatItem, ChatItem>()
function solo(i: ChatItem) {
  if (!('speaker' in i) || !i.speaker) return i
  let out = untagged.get(i)
  if (!out) untagged.set(i, (out = { ...i, speaker: undefined }))
  return out
}
function useSolo(items: ChatItem[], withThinking: boolean) {
  return useMemo(
    () => (withThinking ? items : items.filter((i) => i.kind !== 'thinking')).map(solo),
    [items, withThinking],
  )
}

/** The routines the agent set up in this chat. */
function useMade(items: ChatItem[] | undefined) {
  const made = (items ?? []).flatMap((i) => (i.kind === 'tool' && i.routineId ? [i.routineId] : []))
  const key = made.join(',')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => made, [key])
}

/** Short enough for one line of the composer's placeholder (textareas can't ellipsize it). */
const clip = (name: string) => (name.length > 22 ? `${name.slice(0, 21).trimEnd()}…` : name)

const agentPick = (agent?: Agent): ModelPick | undefined =>
  agent?.model && agent.provider ? { model: agent.model, provider: agent.provider } : undefined
