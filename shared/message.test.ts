import { describe, expect, it } from 'vitest'
import { hangsUp, plainLine, proseOf, splitMessage } from './message.ts'

const kinds = (text: string) =>
  splitMessage(text).map((s) => (s.kind === 'media' ? `media:${s.path}` : s.kind))

describe('splitMessage', () => {
  it('delivers files the agent sends', () => {
    expect(kinds('Here it is:\nMEDIA:/opt/data/screenshots/umbrel.png')).toEqual(['md', 'media:/opt/data/screenshots/umbrel.png'])
    expect(kinds('Inline MEDIA:/opt/data/a b.png works too.')).toContain('media:/opt/data/a b.png')
    expect(kinds('Link MEDIA:https://example.com/x.png')).toContain('media:https://example.com/x.png')
  })

  it('leaves prose about the tag alone', () => {
    expect(kinds('I used the `MEDIA:path` tag and it worked.')).toEqual(['md'])
    expect(kinds('Then I wrote `MEDIA:` and you received it.')).toEqual(['md'])
  })
})

describe('a line that asks for something to be drawn', () => {
  const card = '::richui{id="ru-9f2c41d07ab3"}'

  it('is drawn wherever it’s written, between the words it’s among', () => {
    const page = '::preview{file="/opt/data/tides.html"}'
    for (const reply of [`Here are the tides: ${page}`, `Here are the tides:\n\n${page}\n`]) {
      expect(kinds(reply)).toEqual(['md', 'preview'])
      expect(proseOf(reply)).toBe('Here are the tides:')
    }
    expect(splitMessage(`Low at 9: ${page} and high at 3. MEDIA:/opt/data/moon.png`)).toEqual([
      { kind: 'md', text: 'Low at 9: ' },
      { kind: 'preview', file: '/opt/data/tides.html' },
      { kind: 'md', text: 'and high at 3.' },
      { kind: 'media', path: '/opt/data/moon.png' },
    ])
    expect(kinds(`- ${page}\n- ::preview{file="/opt/data/moon.png"}.`)).toEqual(['preview', 'media:/opt/data/moon.png'])
  })

  it('is never shown as code when it’s a plugin’s, for a card only Hermes’s own app can draw', () => {
    expect(kinds(card)).toEqual(['card'])
    expect(kinds(`Here’s December: ${card}\n\nGroceries are up.`)).toEqual(['md', 'card', 'md'])
    expect(proseOf(`Here’s December: ${card}\n\nGroceries are up.`)).toBe('Here’s December:\n\nGroceries are up.')
    // Nor one that’s Murmur’s to draw, but asks for nothing it can.
    expect(kinds('::preview{url="https://example.com"}')).toEqual(['card'])
    expect(kinds('::chat{title="Ovens"}')).toEqual(['card'])
  })

  it('is what a plugin’s card says, where that’s known', () => {
    const cards = new Map([[card, 'Groceries $412, dining $230']])
    const reply = `Here’s December: ${card}\nGroceries are up.\n\n::blocks{id="7f3a09bc"}`
    expect(splitMessage(reply, false, cards)).toEqual([
      { kind: 'md', text: 'Here’s December: ' },
      { kind: 'md', text: 'Groceries $412, dining $230' },
      { kind: 'md', text: 'Groceries are up.\n' },
      { kind: 'card' },
    ])
    expect(proseOf(reply, cards)).toBe('Here’s December:\n\nGroceries $412, dining $230\n\nGroceries are up.')
  })

  it('doesn’t flash while it’s being written, and the words before it don’t wait', () => {
    for (let at = 2; at < card.length; at++) {
      const [words, ...more] = splitMessage(`Here’s December: ${card.slice(0, at)}`, true)
      expect(words.kind === 'md' && words.text.trim()).toBe('Here’s December:')
      expect(more).toEqual([])
    }
    expect(kinds(`Here’s December: ${card}`)).toEqual(['md', 'card'])
    expect(splitMessage(card.slice(0, 12), true)).toEqual([{ kind: 'md', text: '' }])
  })

  it('isn’t anything that only looks like one', () => {
    for (const words of [
      'Use std::vector{a="b"} here',
      'Style it with ::before, or ::selection{color: red}',
      'Leave ::before{} empty',
      'It never closed: ::richui{id="ru-9f2c',
      `End with \`${card}\`, or \`so: ${card}\``,
      `\`\`\`\n${card}\n\`\`\``,
      `| December |\n|---|\n| ${card} |`,
    ])
      expect(splitMessage(words)).toEqual([{ kind: 'md', text: words }])
  })
})

describe('plainLine', () => {
  it('leaves out what’s drawn, and what’s left of it where it’s cut short', () => {
    expect(plainLine('Here’s December: ::richui{id="ru-9f2c"} Groceries are up.')).toBe('Here’s December: Groceries are up.')
    expect(plainLine('Here’s December: ::richui{id="ru-9f')).toBe('Here’s December:')
    expect(plainLine('Style it with ::before')).toBe('Style it with ::before')
  })

  it('leaves private-use glyphs alone', () => {
    expect(plainLine('\\* \ue021\ue02a\ue07e')).toBe('* \ue021\ue02a\ue07e')
  })

  it('keeps the marks in inline code', () => {
    expect(plainLine('Try `*foo*` and ``**a** `b` ~~c~~``, *please*')).toBe('Try *foo* and **a** `b` ~~c~~, please')
  })

  it('reads markdown as its words', () => {
    expect(plainLine('## Two new emails\n\n- **Sam**: the venue moved to [Hall B](https://x.y)')).toBe('Two new emails - Sam: the venue moved to Hall B')
    expect(plainLine('```\nraw\n```\nDone.')).toBe('Done.')
    expect(plainLine('~~~js\nraw\n```\nstill code\n~~~\nDone.', { fragment: true })).toBe('Done.')
    expect(plainLine('> quoted *softly* and _gently_, ~~not~~ `code`')).toBe('quoted softly and gently, not code')
    expect(plainLine('| Task | Status |\n|---|:---:|\n| Email | Done |')).toBe('Task · Status · Email · Done')
  })

  it('leaves the marks that belong to words', () => {
    expect(plainLine('Edited __init__.py and snake_case_name in #3')).toBe('Edited __init__.py and snake_case_name in #3')
    expect(plainLine('2 * 3 * 4 = 24, and __bold words__.')).toBe('2 * 3 * 4 = 24, and bold words.')
    // Two underscores around one word are how code names things: more often that than one bold word.
    expect(plainLine('Call __init__ first, then __main__.')).toBe('Call __init__ first, then __main__.')
    expect(plainLine('It’s in `__init__`')).toBe('It’s in __init__')
  })

  it('leaves a bar or a run of dashes that isn’t a table’s', () => {
    expect(plainLine('Use a || b here, or a | b')).toBe('Use a || b here, or a | b')
    expect(plainLine('Run `ls | grep foo` to check')).toBe('Run ls | grep foo to check')
    expect(plainLine('From 2019---2021 it grew --- slowly')).toBe('From 2019---2021 it grew --- slowly')
    expect(plainLine('Pass --verbose, or ---: either works')).toBe('Pass --verbose, or ---: either works')
    // A line with bars under one that only happens to have some is two lines of words.
    expect(plainLine('cat a | sort\ncat b | sort | uniq')).toBe('cat a | sort cat b | sort | uniq')
    // Dashes under a line of words with no bar in them, or with a different number of parts, rule off nothing.
    expect(plainLine('Totals\n--|--\nnext')).toBe('Totals --|-- next')
    expect(plainLine('a | b\n---|---|---\nnext')).toBe('a | b ---|---|--- next')
  })

  it('reads a table cell by cell, and nothing around it as one', () => {
    expect(plainLine('Here:\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\nThat’s a | b for you')).toBe('Here: · A · B · 1 · 2 · That’s a | b for you')
    // Written without the bars at its sides, with cells aligned, empty, or holding a bar of their own.
    expect(plainLine('Task | Status\n:--- | ---:\nEmail | Done\nCalls |')).toBe('Task · Status · Email · Done · Calls')
    expect(plainLine('| Command | Does |\n|---|---|\n| `a \\| b` | pipes |')).toBe('Command · Does · a | b · pipes')
    expect(plainLine('| A |\n|---|\n| 1 |\n| 2 |')).toBe('A · 1 · 2')
  })

  it('drops a rule across the page, which has no words', () => {
    expect(plainLine('One thing\n\n---\n\nAnother')).toBe('One thing Another')
    expect(plainLine('Above\n* * *\nBelow\n___\nLast')).toBe('Above Below Last')
    expect(plainLine('---')).toBe('')
  })

  it('reads a heading by the line under it as its words', () => {
    expect(plainLine('Title\n=====\nBody text.')).toBe('Title Body text.')
    expect(plainLine('Title\n-----\nBody text.')).toBe('Title Body text.')
    expect(plainLine('Short\n=\nBody\n--\nMore')).toBe('Short Body More')
    // Under nothing, or with anything else on the line, it's only what was written.
    expect(plainLine('\n===\nBody')).toBe('=== Body')
    expect(plainLine('x == y\n=> z')).toBe('x == y => z')
    expect(plainLine('Totals\n--|--\nnext')).toBe('Totals --|-- next')
  })

  it('takes a link’s address whole when it has brackets of its own', () => {
    expect(plainLine('See [docs](https://en.wikipedia.org/wiki/Python_(programming_language)) for more.')).toBe('See docs for more.')
    expect(plainLine('(see [one](http://x.y/a_(b)_c)) and [two](http://x.y/(z)), ![a chart](http://x.y/p_(1).png)')).toBe('(see one) and two, a chart')
    // Brackets that aren't an address are words.
    expect(plainLine('Call f(x) [now] (or later)')).toBe('Call f(x) [now] (or later)')
  })

  it('reads a mark written as itself as a word’s own', () => {
    expect(plainLine('5 \\* 3 = 15, so 15 it is.')).toBe('5 * 3 = 15, so 15 it is.')
    expect(plainLine('\\*literal\\* and \\_this\\_, not **\\*bold\\***')).toBe('*literal* and _this_, not *bold*')
    expect(plainLine('Rename it to file\\_name\\_v2.txt please.')).toBe('Rename it to file_name_v2.txt please.')
    expect(plainLine('Use \\`code\\` literally. Cost is \\$5 \\| \\#1.')).toBe('Use `code` literally. Cost is $5 | #1.')
    // In code a backslash is a backslash, and before a letter it's one anywhere.
    expect(plainLine('Run `grep "\\.ts$" -r .` in C:\\Users\\me')).toBe('Run grep "\\.ts$" -r . in C:\\Users\\me')
    // One that ends a line only breaks it.
    expect(plainLine('First line\\\nSecond line')).toBe('First line Second line')
  })

  it('reads every bar of a fragment as the dot between two cells, since its table’s rule may be cut off', () => {
    const fragment = { fragment: true }
    expect(plainLine('...| 9:30 | Farmers market |\n| 12:30 | Lunch at home |\n| 6:15 | Leave for dinner...', fragment)).toBe(
      '... · 9:30 · Farmers market · 12:30 · Lunch at home · 6:15 · Leave for dinner...',
    )
    // What shows of the rule goes; a dash that's a cell's own stays, as do dashes among words.
    expect(plainLine('| Time | Plan |\n|---|:---:|\n| 9:30 | - |', fragment)).toBe('Time · Plan · 9:30 · -')
    expect(plainLine('--- | ---\nEmail | Done from 2019---2021', fragment)).toBe('Email · Done from 2019---2021')
    // A bar written as itself is a word's.
    expect(plainLine('| `a \\| b` | pipes |', fragment)).toBe('a | b · pipes')
    // Asked of a whole message, it's only a real table that reads so.
    expect(plainLine('| 9:30 | Farmers market |\n| 12:30 | Lunch at home |')).toBe('| 9:30 | Farmers market | | 12:30 | Lunch at home |')
  })
})

describe('::hangup', () => {
  it('ends a call once its goodbye is said, and is never shown', () => {
    for (const reply of ['Bye, talk soon!\n::hangup', 'Au revoir ! ::hangup', 'अलविदा!\n\n::hangup{}\n']) {
      expect(hangsUp(reply)).toBe(true)
      expect(splitMessage(reply)).toEqual([{ kind: 'md', text: reply.split(/\s*::hangup/)[0] }])
    }
    expect(plainLine('Bye, talk soon!\n::hangup')).toBe('Bye, talk soon!')
  })

  it('doesn’t flash while it’s being written', () => {
    expect(splitMessage('Bye, talk soon!\n::han', true)).toEqual([{ kind: 'md', text: 'Bye, talk soon!' }])
    expect(splitMessage('Bye, talk soon! ::hang', true)).toEqual([{ kind: 'md', text: 'Bye, talk soon!' }])
  })

  it('leaves replies that don’t hang up alone', () => {
    expect(hangsUp('Use ::preview{file="a.html"} for widgets.')).toBe(false)
    expect(hangsUp('Bye for now, and call back when you’re ready.')).toBe(false)
    expect(splitMessage('a::hangup_later')).toEqual([{ kind: 'md', text: 'a::hangup_later' }])
  })
})

describe('a marker an agent says nothing with', () => {
  it('is never shown, copied or found', () => {
    for (const reply of ['[SILENT]', 'NO_REPLY\n', '[SILENT]\n::hangup']) {
      expect(splitMessage(reply)).toEqual([{ kind: 'md', text: '' }])
      expect(proseOf(reply)).toBe('')
    }
    expect(proseOf('Your flight moved to 14:10.\n\nNO_REPLY')).toBe('Your flight moved to 14:10.')
  })

  it('doesn’t flash while it’s being written', () => {
    expect(splitMessage('[SIL', true)).toEqual([{ kind: 'md', text: '' }])
    expect(splitMessage('Bye, talk soon!\n\nNO_RE', true)).toEqual([{ kind: 'md', text: 'Bye, talk soon!' }])
  })

  it('leaves the file it came after', () => {
    expect(kinds('MEDIA:/opt/data/chart.png\n\nNO_REPLY')).toEqual(['media:/opt/data/chart.png'])
  })
})
