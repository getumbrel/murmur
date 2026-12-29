import { describe, expect, it, vi } from 'vitest'

vi.mock('@/hermes/instance', () => ({ scoped: (key: string) => key }))

const { fileRef, parseUserMessage, picturesIn, rememberUpload, yoursIn } = await import('./parse')
const { along } = await import('@shared/routines.ts')

describe('a photo read back from history', () => {
  const read = (path: string) => parseUserMessage(`[Image attached at: ${path}]`).attachments[0].name

  it('prefers the original name, even with a different directory, without guessing between matches', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: store.get.bind(store), setItem: store.set.bind(store) })
    try {
      const file = 'upload_aast93a1.png'
      rememberUpload('/tmp/' + file, 'Murmur.png')
      expect(read('/images/' + file)).toBe('Murmur.png')
      rememberUpload('/next/' + file, 'Garden.png')
      expect(read('/images/' + file)).toBe('image.png')
      expect(read('/next/' + file)).toBe('Garden.png')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('recognises both generations of upload names and leaves ordinary filenames alone', () => {
    expect(read('/images/upload_20261201_133709_22.png')).toBe('image.png')
    expect(read('/images/upload_9am_a1c_.jpg')).toBe('image.jpg')
    expect(read('/images/Market.png')).toBe('Market.png')
    expect(parseUserMessage('@file:/notes/upload_abcd1234.txt').attachments[0].name).toBe('upload_abcd1234.txt')
  })
})

describe('fileRef', () => {
  it('leaves a plain path bare, and quotes one Hermes would misread', () => {
    expect(fileRef('attachments/notes.txt')).toBe('@file:attachments/notes.txt')
    expect(fileRef('attachments/my notes.txt')).toBe('@file:`attachments/my notes.txt`')
    expect(fileRef('attachments/it`s (1).txt')).toBe('@file:"attachments/it`s (1).txt"')
  })

  it('reads back as the same file, the way history reads a message', () => {
    for (const path of ['attachments/notes.txt', 'attachments/my notes.txt', 'attachments/it`s "best" (1).txt']) {
      expect(parseUserMessage(`${fileRef(path)}\n\nHave a look`)).toEqual({
        text: 'Have a look',
        attachments: [{ kind: 'file', name: path.split('/').pop(), path }],
      })
    }
  })
})

describe('a message Hermes saved in parts', () => {
  const DUNES = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAQDAwMDAgQDAwME'
  const LAKE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ'
  const part = (url: string) => ({ type: 'image_url', image_url: { url } })
  // A photo sent from Hermes Desktop on the turn Hermes summarized the chat (0.23.0), as history returns it.
  const row = [
    { type: 'text', text: 'Where do you think this is?\n\n[Image attached at: /opt/data/images/upload_gq2qyo8l.jpg]' },
    part(DUNES),
  ]
  const read = (content: unknown[]) =>
    parseUserMessage(content.map((p) => (p as { text?: string }).text ?? '').join(''), picturesIn(content))

  it('shows the photo from the message itself, under the name of its file', () => {
    const pictures = picturesIn(row)
    expect(pictures).toEqual([DUNES])
    // The picture itself, megabytes of it: handed on, not copied.
    expect(read(row).attachments[0]).toHaveProperty('url', pictures[0])
    expect(read(row)).toEqual({
      text: 'Where do you think this is?',
      attachments: [{ kind: 'image', name: 'image.jpg', path: '/opt/data/images/upload_gq2qyo8l.jpg', url: DUNES }],
    })
  })

  it('pairs each photo with the file it came from, in order, a repeat included', () => {
    const hints = ['/i/a.jpg', '/i/b.png', '/i/a.jpg'].map((path) => `[Image attached at: ${path}]`).join('\n')
    expect(read([{ type: 'text', text: `Which one?\n\n${hints}` }, part(DUNES), part(LAKE), part(DUNES)])).toEqual({
      text: 'Which one?',
      attachments: [
        { kind: 'image', name: 'a.jpg', path: '/i/a.jpg', url: DUNES },
        { kind: 'image', name: 'b.png', path: '/i/b.png', url: LAKE },
      ],
    })
    // The way Hermes Desktop's own messages name them.
    expect(read([{ type: 'text', text: 'Which one?\n@image:/i/a.jpg\n@image:/i/b.png' }, part(DUNES), part(LAKE)])).toEqual({
      text: 'Which one?',
      attachments: [
        { kind: 'image', name: 'a.jpg', path: '/i/a.jpg', url: DUNES },
        { kind: 'image', name: 'b.png', path: '/i/b.png', url: LAKE },
      ],
    })
  })

  it('shows photos its words don’t name, and ones on the web', () => {
    expect(read([{ type: 'text', text: 'And these?' }, part(DUNES), { type: 'input_image', image_url: LAKE }])).toEqual({
      text: 'And these?',
      attachments: [
        { kind: 'image', name: 'image.jpg', url: DUNES },
        { kind: 'image', name: 'image.png', url: LAKE },
      ],
    })
    const web = 'https://example.com/photos/the%20lake.webp?size=large'
    expect(read([{ type: 'text', text: `Look\n\n[Image attached: ${web}]` }, part(web)])).toEqual({
      text: 'Look',
      attachments: [{ kind: 'image', name: 'the lake.webp', url: web }],
    })
  })

  it('finds no pictures in words alone, or in parts that aren’t pictures', () => {
    expect(picturesIn('data:image/png;base64,AAAA')).toEqual([])
    expect(picturesIn(null)).toEqual([])
    expect(picturesIn(part(LAKE))).toEqual([LAKE])
    expect(picturesIn([null, 'words', { type: 'text', text: 'hi' }, { type: 'image_url' }, part('javascript:alert(1)'), { type: 'input_audio' }])).toEqual([])
  })

  it('still shows a photo by its file when the message was saved as words', () => {
    expect(parseUserMessage('Which one?\n@image:/i/a.jpg\n[screenshot]')).toEqual({
      text: 'Which one?',
      attachments: [{ kind: 'image', name: 'a.jpg', path: '/i/a.jpg' }],
    })
  })
})

it('leaves out the task list Hermes can put after a message, and takes no file from it', () => {
  const tasks = '[Your active task list was preserved across context compression]\n- [ ] 3. Fill in @file:/opt/data/form.pdf (pending)\n[End of preserved task list]'
  expect(parseUserMessage(`Which one?\n\n${tasks}`)).toEqual({ text: 'Which one?', attachments: [] })
  expect(parseUserMessage(`Which one?\n@image:/i/a.jpg\n\n${tasks}`)).toEqual({
    text: 'Which one?',
    attachments: [{ kind: 'image', name: 'a.jpg', path: '/i/a.jpg' }],
  })
})

const { splitQuotes, tidyQuote, withQuotes } = await import('./parse')

// (docs/hermes/chat-protocol.md, §4.1)
describe('messages Hermes answered as one', () => {
  const read = (stored: string, names: string[], more: object = {}) => yoursIn(stored, { id: 'm', at: 1, names, ...more })
  const each = (stored: string, names: string[], more: object = {}) =>
    read(stored, names, more)!.parts?.map(({ text, attachments = [], names }) => [text, ...attachments.map((a) => a.name), ...names!])
  const told = (note: object) => `\n\n${along({ found: [], ...note })}`

  it('are each on their own, without what Murmur told the agent under any of them', () => {
    const stored = `And lunch?${told({ note: true })}\n\nAnd dinner?${told({ card: true })}`
    expect(each(stored, ['theirs', 'mine'])).toEqual([['And lunch?', 'theirs'], ['And dinner?', 'mine']])
    expect(read(stored, ['theirs', 'mine'])).toMatchObject({ id: 'm', text: 'And lunch?\n\nAnd dinner?', names: ['theirs', 'mine'] })
  })

  it('have their own files, and the passage each answers', () => {
    const stored = '@file:attachments/menu.pdf\n\nIs this open?\n\n> Day one: Alfama.\n\nWhy there?'
    expect(each(stored, ['a', 'b'])).toEqual([['Is this open?', 'menu.pdf', 'a'], ['> Day one: Alfama.\n\nWhy there?', 'b']])
  })

  it('have their own pictures, which Hermes keeps under the last', () => {
    const under = '\n\n[Image attached at: /opt/data/images/menu.jpg]\n[Image attached at: /opt/data/images/tram.jpg]'
    const stored = `Is this open?\n[Attached to this message: image 1]\n\nAnd this one?\n[Attached to this message: image 2]${under}`
    expect(each(stored, ['a', 'b'])).toEqual([['Is this open?', 'menu.jpg', 'a'], ['And this one?', 'tram.jpg', 'b']])
    // Whose they are isn't said: all of it is one.
    expect(read(`Is this open?\n\nAnd this one?${under}`, ['a', 'b'])).toMatchObject({ text: 'Is this open?\n\nAnd this one?', attachments: [{ name: 'menu.jpg' }, { name: 'tram.jpg' }] })
    expect(each(`Is this open?\n\nAnd this one?${under}`, ['a', 'b'])).toBeUndefined()
  })

  it('that changed a reply’s course at once are a line each', () => {
    expect(each('No fish\nNor meat', ['a', 'b'], { steered: true })).toEqual([['No fish', 'a'], ['Nor meat', 'b']])
  })

  it('stay one where it can’t be told which words are whose', () => {
    for (const [stored, names] of [['And lunch?\n\nOutside, if it’s warm\n\nAnd dinner?', ['a', 'b']], ['And lunch?\n\nOutside', ['a']], ['And lunch?\n\nOutside', []]] as const)
      expect(read(stored, [...names])).toMatchObject({ text: stored }), expect(each(stored, [...names])).toBeUndefined()
  })
})

describe('replying to a part of a reply', () => {
  it('sends the passage as a blockquote, a blank line, then your words', () => {
    expect(withQuotes(['The 28 tram is the scenic one.'], 'Is it crowded?')).toBe('> The 28 tram is the scenic one.\n\nIs it crowded?')
  })

  it('quotes every line of a passage, blank ones too', () => {
    expect(withQuotes(['Day one\n\nDay two'], 'Swap these')).toBe('> Day one\n>\n> Day two\n\nSwap these')
  })

  it('sends a passage with nothing under it, and words with no passage as they are', () => {
    expect(withQuotes(['Just this'], '')).toBe('> Just this')
    expect(withQuotes([], 'Hello')).toBe('Hello')
    expect(withQuotes(['  \n '], 'Hello')).toBe('Hello')
  })

  it('tidies what was selected: line ends, runs of blank lines, the ends', () => {
    expect(tidyQuote('\n  One  \r\n\r\n\r\n\r\nTwo\t\n')).toBe('One\n\nTwo')
  })

  it('reads the passage back out of a message', () => {
    expect(splitQuotes('> The 28 tram is the scenic one.\n\nIs it crowded?')).toEqual({
      quotes: ['The 28 tram is the scenic one.'],
      text: 'Is it crowded?',
    })
    expect(splitQuotes('> Day one\n>\n> Day two\n\nSwap these\n\nPlease')).toEqual({
      quotes: ['Day one\n\nDay two'],
      text: 'Swap these\n\nPlease',
    })
  })

  it('reads a message that is only a passage', () => {
    expect(splitQuotes('> Just this')).toEqual({ quotes: ['Just this'], text: '' })
  })

  it('round-trips whatever was quoted', () => {
    for (const [quote, text] of [
      ['One line', 'Words'],
      ['Two\nlines', 'Words\n\nover two paragraphs'],
      ['> already quoted\nand more', 'Why?'],
      ['const a = 1\n\n  indented()', ''],
    ]) {
      expect(splitQuotes(withQuotes([quote], text))).toEqual({ quotes: [quote], text })
    }
  })

  it('leaves a message alone when it doesn’t open with a passage', () => {
    expect(splitQuotes('Hello\n\n> not at the top')).toEqual({ quotes: [], text: 'Hello\n\n> not at the top' })
    // More typed straight under it: that's the person's own ">".
    expect(splitQuotes('> 5 is what I meant\nand < 9')).toEqual({ quotes: [], text: '> 5 is what I meant\nand < 9' })
    expect(splitQuotes('>no space')).toEqual({ quotes: [], text: '>no space' })
    expect(splitQuotes('>\n\nHello')).toEqual({ quotes: [], text: '>\n\nHello' })
    expect(splitQuotes('')).toEqual({ quotes: [], text: '' })
  })

  it('reads the passage from a message as Hermes stored it, files and all', () => {
    const stored = `> The 28 tram\n\nIs it crowded?\n\n${fileRef('attachments/map.pdf')}`
    const { text, attachments } = parseUserMessage(stored)
    expect(attachments).toEqual([{ kind: 'file', name: 'map.pdf', path: 'attachments/map.pdf' }])
    expect(splitQuotes(text)).toEqual({ quotes: ['The 28 tram'], text: 'Is it crowded?' })
  })
})

describe('replying to several parts at once', () => {
  it('sends each passage as a blockquote of its own, in the order picked, then your words', () => {
    expect(withQuotes(['Chiado is the easy choice.', 'Pack a light jacket.'], 'Both sound right')).toBe(
      '> Chiado is the easy choice.\n\n> Pack a light jacket.\n\nBoth sound right',
    )
  })

  it('leaves out a passage with nothing in it', () => {
    expect(withQuotes(['One', ' \n', 'Two'], '')).toBe('> One\n\n> Two')
  })

  it('reads them back in order, with the words under them', () => {
    expect(splitQuotes('> Chiado is the easy choice.\n\n> Pack a light jacket.\n\nBoth sound right')).toEqual({
      quotes: ['Chiado is the easy choice.', 'Pack a light jacket.'],
      text: 'Both sound right',
    })
    expect(splitQuotes('> One\n\n> Two\n\n> Three')).toEqual({ quotes: ['One', 'Two', 'Three'], text: '' })
  })

  it('keeps a blank line inside a passage in that passage', () => {
    expect(splitQuotes('> Day one\n>\n> Day two\n\n> Day three\n\nSwap')).toEqual({
      quotes: ['Day one\n\nDay two', 'Day three'],
      text: 'Swap',
    })
  })

  it('round-trips any number of them', () => {
    for (const [quotes, text] of [
      [['A', 'B'], 'Words'],
      [['Two\nlines', 'One', 'Para one\n\nPara two'], 'Words\n\nover two paragraphs'],
      [['> already quoted', 'plain'], ''],
    ] as [string[], string][]) {
      expect(splitQuotes(withQuotes(quotes, text))).toEqual({ quotes, text })
    }
  })

  it('stops at a ">" with more typed straight under it: that and the rest are your words', () => {
    expect(splitQuotes('> A passage\n\n> 5 is what I meant\nand < 9')).toEqual({
      quotes: ['A passage'],
      text: '> 5 is what I meant\nand < 9',
    })
  })
})
