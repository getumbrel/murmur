import { describe, expect, it } from 'vitest'
import { keepsake, madeIn, type MadeRow } from './made.ts'

const chat = { id: 'c1', title: 'Sunset painting' }
const you = (content: unknown, timestamp = 1): MadeRow => ({ role: 'user', content, timestamp })
const agent = (content: unknown, timestamp = 2): MadeRow => ({ role: 'assistant', content, timestamp })

describe('what a chat’s agent made', () => {
  it('is what its replies handed over, with the words that asked for it', () => {
    const made = madeIn(
      [
        you('Paint me a sunset over the river'),
        agent('Here it is.\nMEDIA:/opt/data/cache/generated/images/sunset.png', 1796240000.123456),
      ],
      chat,
    )
    expect(made).toEqual([
      {
        path: '/opt/data/cache/generated/images/sunset.png',
        chat: 'c1',
        at: 1796240000123,
        asked: 'Paint me a sunset over the river',
        title: 'Sunset painting',
      },
    ])
  })

  it('counts a page it made, and a file it wrote, wherever on the host it keeps them', () => {
    const made = madeIn(
      [
        you('Make a page with the tides'),
        agent('::preview{file="/opt/data/workspace/tides.html"}'),
        you('And the budget as a spreadsheet'),
        agent('Done: MEDIA:~/budget.csv and MEDIA:C:\\Users\\me\\plan.md'),
      ],
      chat,
    )
    expect(made.map((m) => [m.path, m.asked])).toEqual([
      ['/opt/data/workspace/tides.html', 'Make a page with the tides'],
      ['~/budget.csv', 'And the budget as a spreadsheet'],
      ['C:\\Users\\me\\plan.md', 'And the budget as a spreadsheet'],
    ])
  })

  it('goes with what you asked, not what Hermes told the model since', () => {
    const tasks = '[Your active task list was preserved across context compression]\n- [ ] 3. Book the train (pending)\n[End of preserved task list]'
    const [made] = madeIn([you('Plan our weekend'), agent('On it.'), you(tasks), agent('MEDIA:/opt/data/weekend.pdf')], chat)
    expect(made.asked).toBe('Plan our weekend')
  })

  it('counts a reply Hermes put its summary in and saved as yours', () => {
    const made = madeIn([you('Plan our weekend'), { ...you('MEDIA:/opt/data/weekend.pdf'), finish_reason: 'stop' }], chat)
    expect(made).toMatchObject([{ path: '/opt/data/weekend.pdf', asked: 'Plan our weekend' }])
  })

  it('is one thing for a file handed over again, where it was last handed over', () => {
    const made = madeIn(
      [
        you('A page with the tides'),
        agent('MEDIA:/opt/data/tides.html', 10),
        you('Make it blue'),
        agent('MEDIA:/opt/data/tides.html', 20),
        you('And a logo'),
        agent('MEDIA:/opt/data/logo.png', 30),
      ],
      chat,
    )
    expect(made.map((m) => [m.path, m.asked, m.at])).toEqual([
      ['/opt/data/tides.html', 'Make it blue', 20_000],
      ['/opt/data/logo.png', 'And a logo', 30_000],
    ])
  })

  it('leaves out what you sent it, what was only passing through, and what’s elsewhere', () => {
    const made = madeIn(
      [
        you('What is this? [Image attached at: /opt/data/uploads/cat.png] and @file:`/opt/data/notes.md`'),
        agent(
          [
            'MEDIA:/opt/data/uploads/cat.png',
            'MEDIA:/opt/data/notes.md',
            'MEDIA:/opt/data/cache/screenshots/page.png',
            'MEDIA:/opt/data/cache/audio/reply.ogg',
            'MEDIA:/tmp/image_cache/x.png',
            'MEDIA:https://example.com/cat.png',
            'MEDIA:/opt/data/cache/generated/images/kept.png',
          ].join('\n'),
        ),
      ],
      chat,
    )
    expect(made.map((m) => m.path)).toEqual(['/opt/data/cache/generated/images/kept.png'])
  })

  it('reads messages in parts, and says when a routine made it', () => {
    const made = madeIn(
      [
        you([{ type: 'text', text: 'Morning briefing' }]),
        agent([{ type: 'text', text: 'Today’s chart: MEDIA:/opt/data/chart.png' }]),
        { role: 'tool', content: 'MEDIA:/opt/data/tool-output.png' },
      ],
      { id: 'run', title: 'Morning briefing · Dec 2 07:00', routine: true },
    )
    expect(made).toEqual([expect.objectContaining({ path: '/opt/data/chart.png', routine: true })])
  })

  it('keeps no more of a long message than it needs to read its words', () => {
    const [made] = madeIn([you('x'.repeat(5000)), agent('MEDIA:/opt/data/a.png')], chat)
    expect(made.asked).toHaveLength(600)
  })
})

describe('what’s worth keeping', () => {
  it('is a file on the host, somewhere that lasts', () => {
    expect(keepsake('/opt/data/cache/generated/images/a.png')).toBe(true)
    expect(keepsake('/home/me/Documents/plan.pdf')).toBe(true)
    expect(keepsake('/opt/data/cache/images/a.png')).toBe(false)
    expect(keepsake('C:\\Users\\me\\AppData\\cache\\documents\\a.pdf')).toBe(false)
    expect(keepsake('relative/a.png')).toBe(false)
    expect(keepsake('https://example.com/a.png')).toBe(false)
  })
})
