// The call as the phone shows it. Tell the app when something changes, even
// with the page out of sight. A press comes back to the call's own buttons.
// In a browser, and in an app without `call`, none of this runs.

import { useEffect, useLayoutEffect } from 'react'
import { toast } from 'sonner'
import type { navigate } from '@/lib/transitions'
import { pendingQuestion } from '@/features/chat/types'
import { cardOwner, onHermesIds } from '@/hermes/instance'
import { readSelection, type Selection } from '@/state/native-selection'
import { chatTag } from '@shared/notes.ts'
import { native, type MurmurNative, type NativeCall } from '@/lib/native'
import { answerApproval, useChats } from '@/state/chats'
import { endCall, setMinimized, setMuted, useTalk, voicePosition, type Phase, type StageItem } from './talk'
import { heardCaption, spokenCaption } from './call-caption'

export type CallAgent = NativeCall['agent']

/** Reopening the call, even one with another agent, must leave the chat and microphone alone. */
export function callMyAgent(main: string | undefined, go: typeof navigate) {
  if (useTalk.getState().open) return setMinimized(false)
  if (!main) return toast.error('Can’t reach your agent. Try again in a moment.')
  go(`/chat/${main}/new`, { replace: true, call: true })
}

/** Listen before telling the phone the page has settled. Older apps never send this event. */
export function useCallShortcut(main: string | undefined, go: typeof navigate) {
  useLayoutEffect(() => {
    if (!native) return
    const call = (event: Event) => {
      event.preventDefault()
      if (!document.hidden) callMyAgent(main, go)
    }
    window.addEventListener('murmur:call-agent', call)
    return () => window.removeEventListener('murmur:call-agent', call)
  }, [main, go])
}

/** The five words the island has for the call's phases. */
export function callState(phase: Phase): NativeCall['state'] {
  switch (phase) {
    case 'connecting':
      return 'connecting'
    case 'listening':
    case 'hearing':
      return 'listening'
    case 'speaking':
      return 'speaking'
    case 'ended':
      return 'ended'
    // Writing down what you said, working it out, or asking you something on screen: it's thinking.
    default:
      return 'thinking'
  }
}

// Leave the microphone level out. It changes many times a second.
const fields = ['open', 'profile', 'chatId', 'phase', 'startedAt', 'muted', 'activity', 'spoken', 'hearing', 'you'] as const
type Call = Pick<ReturnType<typeof useTalk.getState>, (typeof fields)[number]> & { stage?: StageItem[] }

/** Only a card still waiting on this call can be answered from the phone. */
function pending(call: Call) {
  if (call.phase !== 'waiting') return []
  return (call.stage ?? []).flatMap((s) => s.kind === 'approval' && s.item.status === 'pending' ? [s.item] : [])
}

const HEARING_MS = 300

/** A question has the line even while the voice is saying it. */
function caption(call: Call, follow?: (seconds: number) => void): NativeCall['saying'] {
  if (call.phase === 'waiting' || call.phase === 'ended' || !Intl.Segmenter) return
  if (call.stage?.some((s) => (s.kind === 'approval' && s.item.status === 'pending') || (s.kind === 'browser' && s.ask))) return
  if (call.spoken) {
    const phrase = spokenCaption(call.spoken)
    const { text, next } = phrase(voicePosition())
    if (next !== undefined) follow?.(next)
    if (text) return { by: 'agent', text }
    return
  }
  const words = call.phase === 'hearing' ? call.hearing
    : call.phase === 'thinking' && !call.activity ? call.you : undefined
  const text = words && heardCaption(words)
  if (text) return { by: 'you', text }
}

/** What the app should show for the call as it stands, with the agent it's with. */
export function nowFor(call: Call, agent: CallAgent | undefined, follow?: (seconds: number) => void): NativeCall | null {
  if (!call.open || !agent || agent.id !== call.profile) return null
  const place = cardOwner(agent.id)
  if (!place) return null
  const { hermes } = place
  const saying = caption(call, follow)
  return {
    ...(call.chatId && { tag: chatTag(call.chatId) }),
    ...(hermes && { hermes }),
    agent, state: callState(call.phase), since: call.startedAt, muted: call.muted,
    ...(call.phase === 'thinking' && call.activity && { doing: call.activity }),
    ...(saying && { saying }),
  }
}

/**
 * Watches the call and tells `app` each change; does what the person presses in the island. Returns how to stop, and a
 * way to say which agent the call is with (the call itself knows only its id).
 */
export function watchCall(app: Pick<MurmurNative, 'call' | 'callResult'>, events: EventTarget) {
  let agent: CallAgent | undefined
  let said = 'null'
  let selected: Selection | undefined
  let generation = 0
  let line: NativeCall['saying']
  let trailing: ReturnType<typeof setTimeout> | undefined
  let phrase: ReturnType<typeof setTimeout> | undefined
  const cancel = () => {
    clearTimeout(trailing)
    trailing = undefined
    clearTimeout(phrase)
  }
  const speak = (flush = false) => {
    if (!app.call) return
    const call = useTalk.getState()
    // Frames stop off screen. Wake at the next phrase and check the audio
    // clock again, in case it paused or the clip's duration changed.
    clearTimeout(phrase)
    const now = nowFor(call, agent, (seconds) => {
      phrase = setTimeout(speak, Math.ceil(seconds * 1000))
    })
    const cards = pending(call)
    const thread = call.chatId && call.phase === 'waiting' ? useChats.getState().chats[call.chatId] : undefined
    const keys = (thread && thread.profile !== call.profile ? [] : thread?.items ?? cards).map(pendingQuestion).map((ask) => ask?.key).filter(Boolean)
    const { saying, ...rest } = now ?? {}
    const words = now ? JSON.stringify([rest, keys, cards.map((i) => i.ask?.key)]) : 'null'
    // Only your growing words wait. Read them fresh at the end of the beat.
    if (words === said && call.phase === 'hearing' && saying?.by === 'you' && line?.by !== 'agent' && !flush) {
      if (line?.text !== saying.text) trailing ??= setTimeout(() => speak(true), HEARING_MS)
      return
    }
    clearTimeout(trailing)
    trailing = undefined
    if (words === said && line?.by === saying?.by && line?.text === saying?.text) return
    line = saying
    said = words
    const turn = ++generation
    selected = undefined
    app.call(now)
    if (!now || !keys.length) return
    void readSelection({ tag: now.tag, hermes: now.hermes }).then((selection) => {
      if (!selection || turn !== generation) return
      const { tag, hermes, live } = selection
      const ask = live.detail?.ask
      if (live.state !== 'asking' || !ask || !keys.includes(selection.card ?? ask.key) || !cards.some((i) => i.ask?.key === (selection.card ?? ask.key))) return
      selected = selection
      app.call?.({ ...now, tag, hermes, rev: live.rev, q: live.q, ask })
    })
  }
  const pressed = async (e: Event) => {
    const call = useTalk.getState()
    const { action, key, attempt, since = call.startedAt } =
      (e as CustomEvent<{ action?: string; key?: string; since?: number; attempt?: string }>).detail ?? {}
    const receipt = typeof attempt === 'string' ? { attempt } : {}
    const same = call.open && since === call.startedAt
    if ((action === 'allow' || action === 'deny') && typeof key === 'string' && key) {
      const local = selected?.card ?? key
      const card = pending(call).find((item) => item.ask?.key === local)
      const choice = action === 'allow' ? 'once' : 'deny'
      const chat = call.chatId ? useChats.getState().chats[call.chatId] : undefined
      const ask = selected?.live.detail?.ask
      if (!same || !call.chatId || !agent || agent.id !== call.profile || !card || !selected ||
        selected.hermes !== cardOwner(agent.id)?.hermes || selected.tag !== chatTag(call.chatId) ||
        ask?.key !== key || !ask.answers?.includes(choice) || !chat || chat.profile !== call.profile || chat.status !== 'waiting' ||
        !chat.items.some((i) => i.kind === 'approval' && i.status === 'pending' && i.requestId === card.requestId && i.ask?.key === local)) {
        return app.callResult?.({ action, since, key, ...receipt, result: 'stale' })
      }
      const answer = answerApproval(call.chatId, card.requestId, choice, key, selected)
      const reply = answer ? await answer.catch(() => ({ result: 'unreachable' } as const)) : { result: 'stale' } as const
      app.callResult?.({ action, since, key, ...receipt, ...reply })
    } else if (action === 'end') {
      if (!same) {
        if (receipt.attempt) app.callResult?.({ action, since, ...receipt, result: 'stale' })
        return
      }
      const released = await Promise.resolve(endCall()).catch(() => false)
      if (released) app.callResult?.({ action, since, ...receipt, result: 'released' })
      else if (receipt.attempt) app.callResult?.({ action, since, ...receipt, result: 'unreachable' })
    } else if (action === 'mute' || action === 'unmute') {
      if (same) setMuted(action === 'mute')
      if (receipt.attempt) app.callResult?.({ action, since, ...receipt, result: same ? 'accepted' : 'stale' })
    }
  }
  const gone = () => {
    cancel()
    line = undefined
    if (said === 'null') return
    generation++
    selected = undefined
    said = 'null'
    app.call?.(null)
  }
  const stop = useTalk.subscribe((call, before) => {
    if (call.stage !== before.stage || fields.some((key) => call[key] !== before[key])) speak()
  })
  const stopServers = onHermesIds(speak)
  events.addEventListener('murmur:call', pressed)
  events.addEventListener('pagehide', gone)
  return {
    with(next: CallAgent) {
      agent = next
      speak()
    },
    stop() {
      cancel()
      generation++
      stop()
      stopServers()
      events.removeEventListener('murmur:call', pressed)
      events.removeEventListener('pagehide', gone)
    },
  }
}

// One watcher for the page's lifetime: a call goes on when the chat it was started from closes.
let watcher: ReturnType<typeof watchCall> | undefined

/** Says who the call is with, so the app can show it. Used by the call itself (call.tsx). */
export function useNativeCall({ id, name, hue, seed }: CallAgent) {
  useEffect(() => {
    if (!native?.call || typeof window === 'undefined') return
    watcher ??= watchCall(native, window)
    watcher.with({ id, name, hue, seed })
  }, [id, name, hue, seed])
}
