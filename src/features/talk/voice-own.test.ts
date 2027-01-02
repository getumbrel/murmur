import { beforeEach, describe, expect, it, vi } from 'vitest'

// A Hermes without the image's plugin, as someone installs it: what it has to hear with, and what Murmur has it keep.
type Row = { name: string; status: string; is_active?: boolean; stt_provider?: string; tts_provider?: string }
let hears: Row[]
let speaks: Row[]
let config: { stt?: { local?: { model?: string } } }
let put: [path: string, body: unknown][]

vi.stubGlobal('document', { cookie: '' })
vi.mock('./live', () => ({ liveStatus: () => Promise.resolve('unsupported') }))
vi.mock('@/hermes/rest', () => ({
  HermesError: class extends Error {},
  api: {
    get: async (url: string) => {
      const path = url.split('?')[0]
      if (path === '/api/tools/toolsets/stt/config') return { providers: hears }
      if (path === '/api/tools/toolsets/tts/config') return { providers: speaks }
      if (path === '/api/config') return config
      if (path === '/api/env') return {}
      throw new Error('404')
    },
    put: async (url: string, body: unknown) => void put.push([url.split('?')[0], body]),
  },
}))
const { LANGUAGES, chooseVoice, readVoice } = await import('./voice-setup')

const english = LANGUAGES.find((l) => l.id === 'en')!
const spanish = LANGUAGES.find((l) => l.id === 'es')!
const edge = { name: 'Microsoft Edge TTS', status: 'ready', tts_provider: 'edge' }
const piper = { name: 'Piper', status: 'ready', tts_provider: 'piper' }
/** Hermes's own hearing, as each version lists it. */
const OWN: [version: string, row: Row][] = [
  ['1.0.0', { name: 'Local Whisper', status: 'ready' }],
  ['1.1.2', { name: 'Local Whisper', status: 'ready', stt_provider: 'local' }],
  ['1.1.3', { name: 'Local transcription', status: 'ready', stt_provider: 'local' }],
]
const row = (version: string) => OWN.find(([v]) => v === version)![1]

beforeEach(() => {
  hears = []
  speaks = [edge, piper]
  config = {}
  put = []
})

describe('Hermes’s own hearing', () => {
  it.each(OWN)('is a voice on its own machine, by the name %s has for it', async (_, own) => {
    hears = [{ ...own, is_active: true }, { name: 'OpenAI', status: 'needs_keys' }]
    speaks = [edge, { ...piper, is_active: true }]
    expect(await readVoice('default')).toMatchObject({ choice: 'local', local: true, ready: true, localWorks: true, stt: own.name })

    await chooseVoice('default', 'local', { language: english })
    expect(put).toContainEqual(['/api/tools/toolsets/stt/provider', { provider: own.name }])
    expect(put).toContainEqual(['/api/tools/toolsets/tts/provider', { provider: 'Piper' }])
  })

  it.each(OWN)('is offered where it can talk too, and not where it can’t (%s)', async (_, own) => {
    hears = [{ ...own, is_active: true }]
    speaks = [{ ...edge, is_active: true }, piper]
    expect(await readVoice('default')).toMatchObject({ ready: false, local: false, localWorks: true })
    speaks = [{ ...edge, is_active: true }, { ...piper, status: 'needs_setup' }]
    expect(await readVoice('default')).toMatchObject({ ready: false, localWorks: false })
  })

  it('still works once an update has it fetch its engine the next time it listens', async () => {
    speaks = [edge, { ...piper, is_active: true }]
    hears = [{ ...row('1.1.3'), status: 'needs_setup', is_active: true }]
    expect(await readVoice('default')).toMatchObject({ choice: 'local', ready: true, localWorks: true })
    // Before, it was for someone to install.
    hears = [{ ...row('1.1.2'), status: 'needs_setup', is_active: true }]
    expect(await readVoice('default')).toMatchObject({ choice: 'local', ready: false, localWorks: false })
  })
})

describe('the language it hears', () => {
  /** What Hermes was given to hear this language with. */
  const choose = async (version: string, language: typeof english, had?: string) => {
    hears = [{ ...row(version), is_active: true }]
    config = had ? { stt: { local: { model: had } } } : {}
    put = []
    await chooseVoice('default', 'local', { language })
    const said = put.filter(([path]) => path === '/api/config').map(([, body]) => (body as { config: { stt?: object; tts?: object } }).config)
    return said.find((c) => c.stt)
  }

  it('goes with the Whisper that hears it best, where that’s what Hermes hears with', async () => {
    expect(await choose('1.1.2', english)).toEqual({ stt: { language: 'en', local: { model: 'base.en' } }, tts: { piper: { voice: english.piper } } })
    expect(await choose('1.1.2', spanish)).toEqual({ stt: { language: 'es', local: { model: 'base' } }, tts: { piper: { voice: spanish.piper } } })
  })

  it('is all it’s told since 1.1.3, which picks what hears it', async () => {
    for (const had of [undefined, 'tinyasr', 'large-v3']) {
      expect(await choose('1.1.3', english, had)).toEqual({ stt: { language: 'en' }, tts: { piper: { voice: english.piper } } })
      expect(await choose('1.1.3', spanish, had)).toEqual({ stt: { language: 'es' }, tts: { piper: { voice: spanish.piper } } })
    }
  })

  it('takes the place of a Whisper that only hears English', async () => {
    expect(await choose('1.1.3', english, 'base.en')).toEqual({ stt: { language: 'en' }, tts: { piper: { voice: english.piper } } })
    expect(await choose('1.1.3', spanish, 'base.en')).toMatchObject({ stt: { language: 'es', local: { model: 'base' } } })
    expect(await choose('1.1.3', spanish, 'small.en')).toMatchObject({ stt: { language: 'es', local: { model: 'small' } } })
  })
})
