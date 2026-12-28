import { describe, expect, it, vi } from 'vitest'

// Only the text handling and choices are under test; speaking needs a browser and a Hermes.
vi.mock('@/hermes/rest', () => ({ api: {}, HermesError: class extends Error {} }))
vi.mock('./live', () => ({ liveStatus: () => Promise.resolve('sign-in') }))

const { Sentences, clauses } = await import('./voice')
const { speakable } = await import('@shared/voice.ts')
const { agentLanguage, localPlace, pickVoice, voiceChip, voiceName, voiceRows } = await import('./voice-setup')
const { downloadLine } = await import('./local-voice')
type Voice = import('./voice-setup').Voice
type LocalVoice = import('./local-voice').LocalVoice
type LocalDownload = import('./local-voice').LocalDownload

describe('speakable', () => {
  it('drops what isn’t said: files, widgets, code, tables and markdown marks', () => {
    const reply = [
      'Here are **three** photos from [Lisbon](https://example.com):',
      'MEDIA:/opt/data/home/Pictures/a.jpg',
      '::preview{file="chart.html"}',
      '```js',
      'console.log(1)',
      '```',
      '| a | b |',
      '- Want an `album`?',
    ].join('\n')
    const said = speakable(reply).replace(/\s+/g, ' ').trim()
    expect(said).toBe('Here are three photos from Lisbon: Want an album?')
  })

  it('says the words around what’s drawn, and none of what it’s drawn from', () => {
    expect(speakable('Low at 9: ::preview{file="/tides.html"} high at 3.')).toBe('Low at 9: high at 3.')
    const text = 'I’ll look into both.\n\n::chat{title="Ovens" brief="Compare ovens. Then pick one."} ::richui{id="ru-1"}\n\nBack soon.'
    const heard = (cards?: Map<string, string>) => {
      const s = new Sentences()
      return [...text].flatMap((_, at) => s.take(text.slice(0, at + 1), at + 1 === text.length, cards))
    }
    expect(heard()).toEqual(['I’ll look into both.', 'Back soon.'])
    // A plugin's card is said, where it's known what it says.
    expect(heard(new Map([['::richui{id="ru-1"}', 'Rent is $1,450. Groceries are $412.']]))).toEqual([
      'I’ll look into both.', 'Rent is $1,450.', 'Groceries are $412.', 'Back soon.',
    ])
  })

  it('doesn’t say the hang-up', () => {
    expect(speakable('Bye, talk soon!\n::hangup').trim()).toBe('Bye, talk soon!')
    expect(new Sentences().take('Bye, talk soon! ::hangup', true)).toEqual(['Bye, talk soon!'])
  })

  it('says nothing for a marker, and only the words beside one', () => {
    expect(new Sentences().take('[SILENT]', true)).toEqual([])
    const s = new Sentences()
    expect(s.take('Friday it is, then.\n\n')).toEqual(['Friday it is, then.'])
    expect(s.take('Friday it is, then.\n\nNO_RE')).toEqual([])
    expect(s.take('Friday it is, then.\n\nNO_REPLY', true)).toEqual([])
  })

  it('says links as "the link"', () => {
    expect(speakable('See https://umbrel.com/support for more.')).toBe('See the link for more.')
  })
})

describe('Sentences', () => {
  it('hands over each sentence once it’s finished, and the tail at the end', () => {
    const s = new Sentences()
    expect(s.take('I found 38 photos')).toEqual([])
    expect(s.take('I found 38 photos from April. Want me to')).toEqual(['I found 38 photos from April.'])
    expect(s.take('I found 38 photos from April. Want me to make an album?')).toEqual([])
    expect(s.take('I found 38 photos from April. Want me to make an album?', true)).toEqual(['Want me to make an album?'])
  })

  it('doesn’t break on decimals, and keeps very short pieces with the next', () => {
    const s = new Sentences()
    expect(s.take('Sure. It’s 18.5 degrees and clear. No rain until Thursday.', true)).toEqual([
      'Sure. It’s 18.5 degrees and clear.',
      'No rain until Thursday.',
    ])
  })

  it('skips the photos and widgets between sentences', () => {
    const s = new Sentences()
    const text = 'Here are a few.\n\nMEDIA:/a.jpg\nMEDIA:/b.jpg\n\nWant an album?'
    expect(s.take(text, true)).toEqual(['Here are a few.', 'Want an album?'])
  })
})

describe('cutting a sentence where a voice can breathe', () => {
  it('goes by the commas', () => {
    expect(clauses('Tomorrow looks sunny, around twenty degrees, with a light breeze.')).toEqual(['Tomorrow looks sunny,', 'around twenty degrees,', 'with a light breeze.'])
    expect(clauses('明天天气晴朗，大约二十度。')).toEqual(['明天天气晴朗，', '大约二十度。'])
  })
  it('leaves a short sentence alone', () => {
    expect(clauses('Sounds good.')).toEqual(['Sounds good.'])
  })
})

describe('the voice Talk picks by itself', () => {
  const voice = (chatgpt: boolean, openai: boolean, more: Partial<Voice> = {}) =>
    ({ unset: true, ready: false, localWorks: true, chatgpt: chatgpt ? 'ready' : 'sign-in', keys: { openai, elevenlabs: false }, ...more }) as Voice
  it('uses what this Hermes already has, and its own machine otherwise', () => {
    expect(pickVoice(voice(false, false))).toEqual(['local'])
    expect(pickVoice(voice(true, false), 'anthropic')).toEqual(['chatgpt', 'local'])
    expect(pickVoice(voice(false, true), 'openai-codex')).toEqual(['openai', 'local'])
  })
  it('with both, follows the service the agent’s own model runs on', () => {
    expect(pickVoice(voice(true, true), 'openai-codex')).toEqual(['chatgpt', 'openai', 'local'])
    expect(pickVoice(voice(true, true), 'openai')).toEqual(['openai', 'chatgpt', 'local'])
  })
  it('leaves a voice someone set up in Hermes as it is', () => {
    expect(pickVoice(voice(true, true, { ready: true }))).toEqual(['own'])
    expect(pickVoice(voice(false, false, { ready: true, choice: 'elevenlabs' }))).toEqual(['elevenlabs'])
    // One Murmur picked itself moves on when something better turns up.
    expect(pickVoice(voice(true, false, { unset: false, auto: true, ready: true, choice: 'local' }))).toEqual(['chatgpt', 'local'])
  })
  it('never picks what can’t talk', () => {
    expect(pickVoice(voice(false, false, { localWorks: false }))).toEqual([])
    expect(pickVoice(voice(false, false, { localWorks: false, keys: { openai: false, elevenlabs: true } }))).toEqual(['elevenlabs'])
    expect(pickVoice(voice(false, true, { localWorks: false }))).toEqual(['openai'])
  })
})

describe('the voice sheet', () => {
  const stock = { localWorks: false, chatgpt: 'unsupported' } as Voice
  it('leaves out what can’t work on this Hermes', () => {
    expect(voiceRows({ localWorks: true, chatgpt: 'sign-in' } as Voice)).toEqual(['local', 'chatgpt', 'openai', 'elevenlabs'])
    expect(voiceRows(stock)).toEqual(['openai', 'elevenlabs'])
    expect(voiceRows({ ...stock, localWorks: true })).toEqual(['local', 'openai', 'elevenlabs'])
  })
  it('shows every voice until it knows', () => {
    expect(voiceRows()).toEqual(['local', 'chatgpt', 'openai', 'elevenlabs'])
  })
  it('uses the language chosen for the agent, else the device’s', () => {
    vi.stubGlobal('navigator', { language: 'zh-CN' })
    expect(agentLanguage({ language: 'es', local: false }).id).toBe('es')
    expect(agentLanguage({ language: undefined, local: false }).id).toBe('zh')
    expect(agentLanguage({ language: 'tlh', local: false }).id).toBe('zh')
    vi.stubGlobal('navigator', { language: 'tlh' })
    expect(agentLanguage({ language: undefined, local: false }).id).toBe('en')
    vi.unstubAllGlobals()
  })
  it('doesn’t take Hermes’s own English for a choice, until the agent talks locally', () => {
    vi.stubGlobal('navigator', { language: 'zh-CN' })
    expect(agentLanguage({ language: 'en', local: false }).id).toBe('zh')
    expect(agentLanguage({ language: 'en', local: true }).id).toBe('en')
    vi.unstubAllGlobals()
  })
  it('says how a download is going, in the local row’s second line', () => {
    const local = (size: number, download: Partial<LocalDownload> | null) =>
      ({ size, download: download && { received: 0, total: 0, eta: null, error: null, ...download } }) as LocalVoice
    expect(downloadLine(local(500e6, { state: 'downloading', received: 62e6, total: 100e6 }))).toBe('Downloading… 62%')
    expect(downloadLine(local(500e6, { state: 'downloading' }))).toBe('Downloading… 0%')
    // It unpacks each package as it lands: the count holds until everything's in.
    expect(downloadLine(local(500e6, { state: 'unpacking', received: 62e6, total: 100e6 }))).toBe('Downloading… 62%')
    expect(downloadLine(local(500e6, { state: 'installing', received: 100e6, total: 100e6 }))).toBe('Finishing up…')
    expect(downloadLine(local(500e6, { state: 'failed', error: { kind: 'space', detail: '' } }))).toBe('Needs 500 MB free, tap to retry')
    expect(downloadLine(local(500e6, { state: 'failed', error: { kind: 'network', detail: '' } }))).toBe('Download stopped, tap to retry')
    // Nothing left to fetch, nothing on its way, or no plugin: the row reads as usual.
    expect(downloadLine(local(0, { state: 'done' }))).toBeUndefined()
    expect(downloadLine(local(500e6, null))).toBeUndefined()
    expect(downloadLine(null)).toBeUndefined()
  })
})

describe('where a local voice lives', () => {
  const umbrelApp = 'http://hermes-agent_web_1:9119'
  it('is an Umbrel only where the agent’s Hermes is on one', () => {
    expect(localPlace({ umbrel: true, url: umbrelApp, page: 'umbrel.local' })).toBe('your Umbrel')
    expect(localPlace({ umbrel: true, builtin: true, url: 'http://hermes:9119', page: 'umbrel.local' })).toBe('your Umbrel')
    // Umbrel's own Hermes image, run off an Umbrel (the root compose): it has the voice, not the Umbrel.
    expect(localPlace({ umbrel: false, builtin: true, url: 'http://hermes:9119', page: 'localhost' })).toBe('this computer')
    // Still asking: the Hermes Agent app's address says so, so nothing flickers on an Umbrel.
    expect(localPlace({ url: umbrelApp, page: 'umbrel.local' })).toBe('your Umbrel')
    expect(localPlace({ url: 'http://umbrel.local:18789', page: 'localhost' })).toBe('your Umbrel')
  })
  it('is the computer Murmur runs on, by the name it was reached at from another device', () => {
    expect(localPlace({ umbrel: false, builtin: true, url: 'http://hermes:9119', page: '127.0.0.1' })).toBe('this computer')
    expect(localPlace({ umbrel: false, builtin: true, url: 'http://hermes:9119', page: '192.168.1.20' })).toBe('192.168.1.20')
    expect(localPlace({ umbrel: false, url: 'http://host.docker.internal:9119', page: 'localhost' })).toBe('this computer')
    expect(localPlace({ umbrel: false, url: 'http://127.0.0.1:9119', page: 'studio.local' })).toBe('studio.local')
    // Beside it in Docker, by the container's name.
    expect(localPlace({ umbrel: false, url: 'http://hermes:9119', page: 'localhost' })).toBe('this computer')
  })
  it('is another machine by its own name', () => {
    expect(localPlace({ umbrel: false, url: 'https://hermes.example.com', page: 'localhost' })).toBe('hermes.example.com')
    expect(localPlace({ umbrel: false, url: 'http://192.168.1.30:9119', page: 'localhost' })).toBe('192.168.1.30')
  })
  it('reads the same in Settings', () => {
    const plugin = {} as Voice['plugin']
    expect(voiceName({ unset: false, choice: 'openai', plugin } as Voice, 'your Umbrel')).toBe('OpenAI API')
    expect(voiceName({ unset: false, choice: 'elevenlabs', plugin } as Voice, 'your Umbrel')).toBe('ElevenLabs API')
    expect(voiceName({ unset: false, choice: 'chatgpt', plugin } as Voice, 'your Umbrel')).toBe('ChatGPT')
    expect(voiceName({ unset: false, choice: 'local', plugin } as Voice, 'your Umbrel')).toBe('On your Umbrel')
    expect(voiceName({ unset: false, choice: 'local', plugin: null } as Voice, 'this computer')).toBe('On this computer')
  })
})

describe('a call’s chip', () => {
  it('names the voice the call is on', () => {
    expect(voiceChip('chatgpt', 'chatgpt', false)).toBe('ChatGPT')
    expect(voiceChip('openai', 'openai', false)).toBe('OpenAI API')
    expect(voiceChip('chained', 'elevenlabs', false)).toBe('ElevenLabs')
    expect(voiceChip('chained', 'local', true)).toBe('Local')
  })

  it('goes by the call, not by what was chosen, when they differ', () => {
    expect(voiceChip('chatgpt', 'local', true)).toBe('ChatGPT')
    expect(voiceChip('chained', 'elevenlabs', true)).toBe('Local')
  })

  it('says Voice for one set up in Hermes itself', () => {
    expect(voiceChip('chained', undefined, false)).toBe('Voice')
  })
})
