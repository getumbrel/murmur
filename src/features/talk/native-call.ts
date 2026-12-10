// The call in Murmur's iPhone app's Dynamic Island and on its Lock Screen (ios/MurmurLive). The app is told what the call
// is doing whenever that changes (not with every sound the microphone hears), and null once it's over; what the person
// presses there comes back as `murmur:call` and goes through the call's own buttons' functions. Everything is read from
// the call itself (talk.ts), so there's nothing here to keep in step. In a browser, and in an app without `call`, none
// of this runs.

import { useEffect } from 'react'
import { native, type MurmurNative, type NativeCall } from '@/lib/native'
import { endCall, setMuted, useTalk, type Phase } from './talk'

export type CallAgent = NativeCall['agent']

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

type Call = { open: boolean; profile?: string; phase: Phase; startedAt: number; muted: boolean }

/** What the app should show for the call as it stands, with the agent it's with. */
export function nowFor(call: Call, agent: CallAgent | undefined): NativeCall | null {
  if (!call.open || !agent || agent.id !== call.profile) return null
  return { agent, state: callState(call.phase), since: call.startedAt, muted: call.muted }
}

/**
 * Watches the call and tells `app` each change; does what the person presses in the island. Returns how to stop, and a
 * way to say which agent the call is with (the call itself knows only its id).
 */
export function watchCall(app: Pick<MurmurNative, 'call'>, events: EventTarget) {
  let agent: CallAgent | undefined
  let said = 'null'
  const speak = () => {
    const now = nowFor(useTalk.getState(), agent)
    const words = JSON.stringify(now)
    if (words === said) return
    said = words
    app.call?.(now)
  }
  const pressed = (e: Event) => {
    const action = (e as CustomEvent<{ action?: string }>).detail?.action
    if (!useTalk.getState().open) return
    if (action === 'end') endCall()
    else if (action === 'mute') setMuted(true)
    else if (action === 'unmute') setMuted(false)
  }
  const gone = () => {
    if (said === 'null') return
    said = 'null'
    app.call?.(null)
  }
  const stop = useTalk.subscribe(speak)
  events.addEventListener('murmur:call', pressed)
  events.addEventListener('pagehide', gone)
  return {
    with(next: CallAgent) {
      agent = next
      speak()
    },
    stop() {
      stop()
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
