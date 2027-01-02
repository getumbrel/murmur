// A call belongs to one sign-in and the main agent the watch saw. Only a
// start can mint an id. A lost reply, even after End, can't submit a turn.
import { randomUUID } from 'node:crypto'
import type http from 'node:http'
import { stepRule } from '../shared/steps.ts'
import { hangsUp } from '../shared/message.ts'
import { chatHref, chatTag, type Note } from '../shared/notes.ts'
import { finalWords, NOTHING_TO_ADD, saysNothing, withoutSilence } from '../shared/silence.ts'
import { activeVoice, chainedVoice, HANGUP_NOTE, speakable, type ToolsetConfig } from '../shared/voice.ts'
import { cookieValue, onSignOut } from './access.ts'
import { onDrop } from './connection.ts'
import type { Hermes } from './hermes.ts'
import { readJson, sendJson } from './http.ts'
import { openSocket, type HermesEvent, type HermesSocket } from './socket.ts'
import { compact, recording } from './wrist-audio.ts'

export async function canCall(hermes: Hermes, profile: string) {
  const query = '?profile=' + encodeURIComponent(profile)
  const [ear, mouth, local] = await Promise.all([
    hermes.read<ToolsetConfig>('/api/tools/toolsets/stt/config' + query),
    hermes.read<ToolsetConfig>('/api/tools/toolsets/tts/config' + query),
    hermes.read<{ on?: { listen?: boolean; speak?: boolean } }>('/api/plugins/murmur-voice/local' + query),
  ])
  if (local?.on?.listen === true && local.on.speak === true) return true
  if (!Array.isArray(ear?.providers) || !Array.isArray(mouth?.providers)) return false
  const stt = activeVoice(ear)
  const tts = activeVoice(mouth)
  if (chainedVoice(stt, tts, false)) return true
  if (!chainedVoice(stt, tts, true)) return false
  const keys = await hermes.read<Record<string, { is_set?: boolean }>>('/api/env' + query)
  return !!(keys?.OPENAI_API_KEY?.is_set || keys?.VOICE_TOOLS_OPENAI_KEY?.is_set)
}

const calls = new Map<string, Call>()
export function onCall(hermes: Hermes, note: Note) {
  for (const { target, chat } of calls.values()) {
    if (target.hermes === hermes && target.current() && chat && chatTag(chat) === note.tag
      && chatHref({ id: chat, profile: target.profile }) === note.href) return true
  }
  return false
}

export function stopCalls() {
  for (const call of calls.values()) call.end()
}

const partSize = 60_000
const limit = 60 * 16_000
type Request = { action: string; destination: string; start?: string; id?: string; turn?: number; part?: number; audio?: string; last?: boolean }
type Target = { hermes: Hermes; profile: string; destination: string; current: () => boolean; sameAgent: () => Promise<boolean> }
type State = 'listening' | 'thinking' | 'speaking' | 'phone' | 'failed' | 'ended'

class Call {
  id = randomUUID()
  target: Target
  owner: string | null
  start?: string
  chat?: string
  turn = 0
  state: State = 'listening'
  private idle = setTimeout(() => this.end(), 55_000).unref()
  private lifetime = setTimeout(() => this.end(), 45 * 60_000).unref()
  private wake?: () => void
  private deadline?: NodeJS.Timeout
  private off: () => void
  private signedOut: () => void
  private socket?: HermesSocket
  private audio = new AbortController()
  private runtime?: string
  private parts: Buffer[] = []
  private reply?: Buffer
  private answering = false
  private words = ''
  // What it told you beside a step, which is the answer if nothing comes after.
  private aside = ''
  private doing?: string
  private bye = false
  private more = false
  private question = false

  constructor(target: Target, owner: string | null, start?: string) {
    this.start = start
    this.target = target
    this.owner = owner
    this.off = onDrop(old => { if (old === target.hermes) this.end() })
    this.signedOut = onSignOut(cookie => { if (cookie === owner) this.end() })
    calls.set(this.id, this)
  }

  end() {
    if (!calls.has(this.id)) return
    this.audio.abort()
    this.wake?.()
    calls.delete(this.id)
    clearTimeout(this.idle)
    clearTimeout(this.lifetime)
    clearTimeout(this.deadline)
    this.off()
    this.signedOut()
    this.socket?.close()
    this.parts = []
    this.reply = undefined
    this.words = this.aside = ''
    this.state = 'ended'
  }

  private get current() {
    return calls.has(this.id) && this.target.current()
  }

  // Accept contiguous parts only. The final part advances the turn before
  // any await. Repeating any acknowledged part is harmless.
  upload({ turn, part, audio, last }: Request) {
    if (typeof part !== 'number' || !Number.isInteger(part) || part < 0 || part >= limit / partSize ||
        typeof last !== 'boolean' || typeof audio !== 'string' || !audio || audio.length > 80_000) return false
    const bytes = Buffer.from(audio, 'base64')
    if (bytes.toString('base64') !== audio || (!last && bytes.length !== partSize)) return false
    if (turn === this.turn && this.turn > 0) return true
    if (turn !== this.turn + 1 || part > this.parts.length || this.bye || this.question ||
        (this.state !== 'listening' && this.state !== 'speaking')) return false
    if (part < this.parts.length) return !last && this.parts[part].equals(bytes)
    if (!last && part === limit / partSize - 1) return false
    this.reply = undefined
    this.parts.push(bytes)
    if (last) {
      this.turn++
      this.state = 'thinking'
      this.more = false
      const samples = Buffer.concat(this.parts)
      this.parts = []
      this.deadline = setTimeout(() => this.fail(), 180_000).unref()
      void this.hear(samples).catch(() => this.fail())
    }
    return true
  }

  // A quick answer can come straight back on the last upload. Never hold a
  // phone wake for a whole agent turn. A slower one is read in short looks.
  async first() {
    if (this.state === 'thinking' && !this.wake) {
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => this.wake?.(), 1200)
        this.wake = () => {
          clearTimeout(timer)
          this.wake = undefined
          resolve()
        }
      })
    }
    return this.read(0)
  }

  read(part?: number) {
    if (this.state !== 'ended') this.idle.refresh()
    if (part === undefined) return { state: this.state, id: this.id, chat: this.chat }
    if (!Number.isInteger(part) || part < 0 || part >= 32) return
    const offset = part * partSize
    const audio = this.reply?.subarray(offset, offset + partSize)
    if (audio && !audio.length) return
    return { state: this.state, chat: this.chat, step: this.doing, bye: this.bye, more: this.more, question: this.question,
      audio: audio?.toString('base64'), last: !this.reply || offset + partSize >= this.reply.length }
  }

  private fail() {
    if (!this.current || this.state !== 'thinking') return
    clearTimeout(this.deadline)
    this.audio.abort()
    this.answering = false
    this.state = this.question ? 'phone' : 'failed'
    this.wake?.()
    this.socket?.close()
  }

  private async hear(samples: Buffer) {
    const { hermes, profile, sameAgent } = this.target
    if (!await sameAgent() || !this.current) return this.end()
    const heard = await hermes.send<{ transcript?: string }>('POST', '/api/audio/transcribe?profile=' + encodeURIComponent(profile) + '&purpose=conversation',
      { data_url: recording(samples), mime_type: 'audio/wav' }, 45_000, { signal: this.audio.signal, limit: 64 * 1024 })
    if (!this.current || this.state !== 'thinking') return
    if (heard.status !== 200 || typeof heard.body?.transcript !== 'string') return this.fail()
    const text = heard.body.transcript.trim()
    if (!text) {
      clearTimeout(this.deadline)
      this.state = 'listening'
      this.wake?.()
      return
    }
    if (Buffer.byteLength(text) > 4096) return this.fail()
    if (this.socket) return this.ask(text)
    let opened = false
    this.socket = openSocket(hermes, {
      onOpen: () => {
        // A reconnect is never permission to create or submit again.
        if (opened || !this.current) return this.end()
        opened = true
        void this.ask(text).catch(() => this.fail())
      },
      onQuestion: id => { if (id === this.runtime && this.answering && this.current) this.finish('', true) },
      onEvent: event => this.event(event),
    })
  }

  private async ask(text: string) {
    const { profile, sameAgent } = this.target
    const socket = this.socket!
    if (!this.runtime) {
      // A dashboard withdraws questions immediately unless the caller can
      // receive them. The phone can then resume this chat and answer there.
      if (socket.model === 'legacy') await socket.call('client.capabilities', { server_requests: true })
      if (!this.current || this.state !== 'thinking') return
      const chat = await socket.call<{ session_id: string; stored_session_id: string }>('session.create', { profile, source: 'desktop' })
      if (!chat.session_id || !chat.stored_session_id) return this.fail()
      this.runtime = chat.session_id
      this.chat = chat.stored_session_id
    }
    if (!await sameAgent()) return this.end()
    if (!this.current || this.state !== 'thinking') return
    this.answering = true
    const receipt = await socket.call<{ status: string }>('prompt.submit', {
      profile, session_id: this.runtime, text, title_preview: text, surface: 'voice-live', voice_turn: true,
      voice_context: 'The person is on their watch. Keep the answer brief. ' + HANGUP_NOTE,
    })
    if (!['streaming', 'queued', 'started', 'terminal'].includes(receipt?.status)) this.fail()
  }

  private event(event: HermesEvent) {
    if (!this.answering || event.session_id !== this.runtime || !this.current) return
    const p = event.payload as Record<string, unknown> | undefined
    const text = typeof p?.text === 'string' ? p.text : ''
    switch (event.type) {
      case 'tool.start':
        this.doing = typeof p?.name === 'string' ? stepRule(p.name)?.label ?? 'Working' : 'Working'
        this.setAside(this.words)
        this.wake?.()
        break
      case 'tool.complete': this.doing = undefined; break
      case 'message.delta': this.words = (this.words + text).slice(0, 64_000); break
      case 'message.interim': this.setAside(this.words || text); break
      case 'message.complete': {
        if (p?.continuing) return
        if (p?.status && p.status !== 'complete') return this.fail()
        const reply = finalWords(this.words, text)
        this.finish(withoutSilence(reply).trim() ? reply : this.aside || reply)
        break
      }
      case 'error': this.fail()
    }
  }

  private setAside(words: string) {
    this.aside = words.trim() || this.aside
    this.words = ''
  }

  private finish(text: string, question = false) {
    this.answering = false
    this.question = question
    this.doing = undefined
    this.words = this.aside = ''
    this.bye = hangsUp(text)
    let say = speakable(text).trim()
    if (question) say = 'Open Murmur on your iPhone to answer.'
    else if (saysNothing(text)) say = NOTHING_TO_ADD
    if (!say && this.bye) {
      // Keep the receipt until the watch asks again, even for a silent
      // goodbye that arrived after the first read.
      clearTimeout(this.deadline)
      this.state = 'ended'
      this.wake?.()
      return
    }
    this.more = say.length > 320 || !say
    if (this.more) {
      const first = say.slice(0, 300).match(/^.*[.!?。！？](?=\s|$)/s)?.[0]
      say = (first ? first + ' ' : '') + 'You can read the full reply on your iPhone.'
    }
    void this.speak(say).catch(() => this.fail())
  }

  private async speak(text: string) {
    const { hermes, profile } = this.target
    const { status, body } = await hermes.send<{ data_url?: string }>('POST', '/api/audio/speak?profile=' + encodeURIComponent(profile),
      { text }, 60_000, { signal: this.audio.signal, limit: 5_000_000 })
    if (!this.current || this.state !== 'thinking') return
    const url = body?.data_url
    if (status !== 200 || typeof url !== 'string' || !/^data:audio\/[\w.+-]+;base64,/.test(url)) return this.fail()
    const bytes = compact(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'))
    if (!bytes.length || bytes.length > 32 * partSize) return this.fail()
    clearTimeout(this.deadline)
    this.reply = bytes
    this.state = 'speaking'
    this.wake?.()
  }
}

export async function handleCall(req: http.IncomingMessage, res: http.ServerResponse, hermes: Hermes, resolve: () => Promise<Target | undefined>) {
  const body = await readJson(req, 84 * 1024).catch(() => null) as Request | null
  const owner = cookieValue(req)
  const changed = () => sendJson(res, 409, { problem: 'changed' })
  if (!body) return sendJson(res, 400, {})
  if (typeof body.destination !== 'string') return changed()
  if (body.action === 'start') {
    const target = await resolve()
    if (!target || body.destination !== target.destination || !target.current()) return changed()
    if (!await canCall(target.hermes, target.profile)) return sendJson(res, 409, { problem: 'noVoice' })
    if (res.destroyed || !target.current()) return changed()
    // The first receipt can get lost too. Only the server chooses the call id.
    const start = typeof body.start === 'string' && body.start.length <= 64 ? body.start : undefined
    if (start) for (const call of calls.values()) {
      if (call.start === start && call.owner === owner && call.target.destination === target.destination)
        return sendJson(res, 200, call.read())
    }
    if (calls.size >= 8) return sendJson(res, 429, {})
    return sendJson(res, 200, new Call(target, owner, start).read())
  }
  const call = body.id && calls.get(body.id)
  if (!call || call.owner !== owner || call.target.destination !== body.destination || call.target.hermes !== hermes || !call.target.current()) return changed()
  switch (body.action) {
    case 'end':
      call.end()
      return sendJson(res, 200, { state: 'ended' })
    case 'audio':
      if (!call.upload(body)) return sendJson(res, 400, {})
      return sendJson(res, 200, body.last ? await call.first() : call.read())
    case 'read': {
      if (body.turn !== undefined && body.turn !== call.turn) return changed()
      const reply = call.read(body.part)
      return reply ? sendJson(res, 200, reply) : sendJson(res, 400, {})
    }
    default: return sendJson(res, 400, {})
  }
}
