import { withoutCues, withoutDirectives, type CardWords } from './message.ts'

type Provider = {
  name: string
  status?: 'ready' | 'needs_keys' | 'needs_auth' | 'needs_setup' | string
  is_active?: boolean
  stt_provider?: string
  tts_provider?: string
  env_vars?: { key: string; is_set?: boolean }[]
}
export type ToolsetConfig = { active_provider?: string; providers: Provider[] }

export const activeVoice = (config: ToolsetConfig) =>
  config.providers.find(p => p.is_active) ?? config.providers.find(p => p.name === config.active_provider)

/** What Hermes calls its own hearing to 1.1.2, where that's Whisper, which someone installs. */
export const WHISPER = 'Local Whisper'

/**
 * Hermes's own hearing, on the machine it runs on. Since 1.1.3 that's "Local transcription": a small engine it fetches
 * by itself the first time it listens, or Whisper where someone chose it.
 */
export const ownHearing = (config: ToolsetConfig) =>
  config.providers.find(p => p.stt_provider === 'local') ?? config.providers.find(p => p.name === WHISPER)

export function chainedVoice(stt: Provider | undefined, tts: Provider | undefined, hasKey: boolean) {
  const fetched = (p?: Provider) => p?.status === 'needs_setup' && p.stt_provider === 'local' && p.name !== WHISPER
  const ready = (p?: Provider) => p?.status === 'ready' || fetched(p) || (p?.status === 'needs_keys' && /OpenAI/.test(p.name) && hasKey)
  return ready(stt) && ready(tts) && tts?.tts_provider !== 'edge'
}

/**
 * OpenAI's model for a finished recording (July 2026); `gpt-live-transcribe` is its streaming twin. An agent on an
 * OpenAI key hears dictation with it, and a new key is tried on it.
 */
export const OPENAI_HEARING = 'gpt-transcribe'

/** The agent decides when the call is over, in whatever language it's in: no phrases to match. */
export const HANGUP_NOTE =
  '(When the person is ending the call (saying goodbye, or that is all for now), answer with a short goodbye in their language and ' +
  'put ::hangup alone on the last line: the call ends once your goodbye is said. Use it only then, never to end a call they want to go on with.)'

/** What a reply sounds like: no files, widgets, code, tables, links or markdown marks. (`cards`: what the plugins' cards in it say.) */
export function speakable(text: string, cards?: CardWords) {
  return (
    withoutDirectives(withoutCues(text), cards)
      // Fenced code: said as nothing (it's on screen).
      .replace(/```[\s\S]*?(```|$)/g, ' ')
      .replace(/^\s*MEDIA:\S+.*$/gm, ' ')
      .replace(/^\s*\|.*\|\s*$/gm, ' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, 'the link')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+[.)]|>)\s+/gm, '')
      .replace(/(\*\*|__|~~|\*|_)(?=\S)([^*_~]+?)\1/g, '$2')
      .replace(/[ \t]+/g, ' ')
  )
}
