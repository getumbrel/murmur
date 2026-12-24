// Hermes's own notices (a provider running low on credit, an agent slow to
// wake up) become a quiet toast. Every chat this tab holds hears the same
// notice, so each one shows once, and a newer one with the same key replaces
// it in place. One that stays has a button to put it away.

import { toast } from 'sonner'
import { gateway } from '@/hermes/gateway'
import { LOW_SPACE, showLowSpace } from './low-space'
import { showStartupNotice, STARTUP } from './startup-notices'

type Notice = { text?: unknown; detail?: unknown; level?: unknown; kind?: unknown; ttl_ms?: unknown; key?: unknown; id?: unknown }
/** The live chat that heard it. */
type From = { session?: string; hermes?: string | null }

const AGAIN_MS = 60_000
const shown = new Map<string, { text: string; at: number }>()

const idOf = (key: string) => `hermes-notice:${key}`

export function showNotice(n: Notice, now = Date.now(), from: From = {}) {
  const text = typeof n.text === 'string' ? n.text.trim() : ''
  if (!text) return false
  const key = (typeof n.key === 'string' && n.key) || (typeof n.id === 'string' && n.id) || text
  const last = shown.get(key)
  if (last?.text === text && now - last.at < AGAIN_MS) return false
  shown.set(key, { text, at: now })
  // One of Hermes's notices is a question, asked with a command to type. Murmur asks it its own way.
  if (key === LOW_SPACE) {
    showLowSpace(n, idOf(key), from.session, from.hermes)
    return true
  }
  // What it did or found as an agent started is written for a terminal too.
  if (key.startsWith(STARTUP)) return showStartupNotice(text, idOf(key))
  // Sticky ones stay until Hermes clears them or they're put away.
  const stays = n.kind === 'sticky'
  const duration = stays ? Infinity : typeof n.ttl_ms === 'number' && n.ttl_ms > 0 ? n.ttl_ms : undefined
  const show =
    n.level === 'error'
      ? toast.error
      : n.level === 'warn'
        ? toast.warning
        : n.level === 'success'
          ? toast.success
          : toast
  // The toast has a mark of its own.
  show(text.replace(/^[⚠•✕✓]\s*/, ''), { id: idOf(key), duration, closeButton: stays })
  return true
}

let wired = false

export function wireNotices() {
  if (wired) return
  wired = true
  gateway.onEvent((ev) => {
    const payload = ((ev as { payload?: Notice & { key?: unknown } }).payload ?? {}) as Notice
    if (ev.type === 'notification.show') showNotice(payload, Date.now(), { session: (ev as { session_id?: string }).session_id, hermes: ev.hermes })
    if (ev.type === 'notification.clear' && typeof payload.key === 'string') {
      shown.delete(payload.key)
      toast.dismiss(idOf(payload.key))
    }
  })
}
