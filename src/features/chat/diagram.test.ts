import { describe, expect, it } from 'vitest'
import { isDiagramFence, isUnnamedYet } from './diagram-fence'
import { CLEAN, draw, prepare, read, ready, runningDown } from './diagram-draw'

const fonts = { sans: 'sans-serif', mono: 'monospace', size: 14 }
const markup = (...args: Parameters<typeof draw>) => draw(...args).svg
const sizeOf = (svg: string) => {
  const [, , w, h] = (/viewBox="([^"]+)"/.exec(svg)?.[1] ?? '').split(/\s+/).map(Number)
  return { width: w, height: h }
}

describe('isDiagramFence', () => {
  it('draws mermaid, whatever its case', () => {
    expect(isDiagramFence('language-mermaid')).toBe(true)
    expect(isDiagramFence('language-Mermaid')).toBe(true)
  })
  it('leaves every other block as code', () => {
    expect(isDiagramFence('language-ts')).toBe(false)
    expect(isDiagramFence('language-meson')).toBe(false)
    expect(isDiagramFence('language-me')).toBe(false)
    expect(isDiagramFence(undefined)).toBe(false)
  })
  it('waits, while a block is written, until its first line has ended', () => {
    expect(isUnnamedYet('', true)).toBe(true)
    expect(isUnnamedYet('f', true)).toBe(false)
    // A finished block is what it is, even an empty one.
    expect(isUnnamedYet('', false)).toBe(false)
  })
})

describe('drawing', () => {
  it('knows a diagram from text that isn’t one', async () => {
    expect(await prepare('flowchart LR\n  A --> B')).toBe(true)
    expect(ready('flowchart TD\n  X --> Y')).toBe(true)
    expect(await prepare('Just some words')).toBe(false)
    expect(() => markup('flowchart LR\n  A[Start --> B{{Oops', 600, fonts)).toThrow()
  })

  it('turns a flow that’s too wide for a phone to run down the screen', async () => {
    const flow = 'flowchart LR\n  A[Ask the agent] --> B{Is it clear?} --> C[Do it] --> D[Tell you it’s done]'
    await prepare(flow)
    const wide = sizeOf(markup(flow, 900, fonts))
    const narrow = sizeOf(markup(flow, 320, fonts))
    expect(wide.width).toBeGreaterThan(wide.height)
    expect(narrow.height).toBeGreaterThan(narrow.width)
    expect(narrow.width).toBeLessThanOrEqual(320)
  })

  // A reply can carry text from any page the agent read.
  it('draws hostile text as text, with no way to run, link or load anything', async () => {
    const hostile = [
      `flowchart LR
  A["<img src=x onerror=alert(1)>"] --> B["<script>alert(2)</script>"]
  B --> C["<a href='javascript:alert(3)'>tap</a>"]
  C --> D["<iframe src=https://example.com></iframe>"]
  click A "javascript:alert(4)"
  click B "https://example.com/phish" _blank
  click C call alert(5)`,
      `sequenceDiagram
  Alice->>Bob: <svg onload=alert(6)>
  Note over Alice: <foreignObject><body onload=alert(7)></foreignObject>
  link Alice: Home @ https://example.com`,
      `flowchart LR
  A@{ img: "https://example.com/track.png", label: "x" } --> B
  B["\`**md** <img src=x onerror=alert(8)>\`"]`,
      `classDiagram
  class Danger {
    +<script>alert(9)</script> run()
  }
  link Danger "javascript:alert(10)"`,
    ]
    let drawn = 0
    for (const text of hostile) {
      await prepare(text)
      let svg: string
      try {
        svg = markup(text, 600, fonts)
      } catch {
        continue // Not drawn at all: it stays code, which is safe.
      }
      drawn++
      // What's in the text is escaped, so every real element and attribute is in a tag.
      const tags = svg.match(/<[^>]*>/g) ?? []
      for (const tag of tags) {
        expect(tag).not.toMatch(/^<\/?(script|foreignObject|image|img|iframe|a|use|animate|set|style)[\s>/]/i)
        expect(tag).not.toMatch(/\son[a-z]+\s*=/i)
        expect(tag).not.toMatch(/\s(xlink:)?(href|src)\s*=/i)
        expect(tag).not.toMatch(/javascript:|example\.com/i)
      }
    }
    expect(drawn).toBe(hostile.length)
  })

  it('draws the same from a diagram read once as from its text', async () => {
    const flow = 'flowchart LR\n  A[7:00 alarm] --> B{Weekday?}\n  B -- Yes --> C[Check your calendar]'
    await prepare(flow)
    const model = read(flow)
    for (const width of [900, 320]) expect(markup(model, width, fonts)).toBe(markup(flow, width, fonts))
  })

  it('keeps a short flow across on a phone, where it reads fine', async () => {
    const short = 'flowchart LR\n  A[Morning] --> B[Coffee] --> C[Work]'
    await prepare(short)
    const { width, height } = sizeOf(markup(short, 320, fonts))
    expect(width).toBeGreaterThan(height)
  })

  it('fits its frame, even when the diagram says not to', async () => {
    const wide = '---\nconfig:\n  flowchart:\n    useMaxWidth: false\n---\nflowchart LR\n  A --> B --> C'
    await prepare(wide)
    expect(markup(wide, 600, fonts)).toMatch(/<svg[^>]*style="[^"]*max-width:\s*100%/)
  })
})

// What the page keeps of a drawing (diagram-draw.ts, CLEAN) is only shapes and text: checked
// here against every element and attribute Pele draws, for every kind, so nothing's lost either.
describe('sanitizing', () => {
  const kinds = [
    'flowchart LR\n  subgraph S[Group]\n  A-->B\n  end\n  B-.->C((Circle))\n  C==>D[(DB)]\n  D-->E>Flag]\n  classDef x fill:#f00\n  class E x',
    'flowchart LR\n  W["H<sub>2</sub>O"] --> E["E = mc<sup>2</sup>"]',
    'sequenceDiagram\n  autonumber\n  participant A\n  actor B\n  A->>B: hi\n  loop Every day\n  B-->>A: ok\n  end\n  Note right of B: note\n  alt yes\n  A-xB: x\n  else no\n  A--)B: y\n  end',
    'classDiagram\n  class Animal{\n  +int age\n  +isMammal() bool\n  }\n  Animal <|-- Duck\n  Animal *-- Leg',
    'stateDiagram-v2\n  [*] --> A\n  state A {\n  [*] --> B\n  B --> [*]\n  }\n  A --> C: go\n  note right of C: hi',
    'gantt\n  dateFormat YYYY-MM-DD\n  section S\n  A :a1, 2026-01-01, 3d\n  B :crit, after a1, 2d\n  milestone M :milestone, 2026-01-06, 0d',
    'pie showData title Space\n  "a": 1\n  "b": 2',
    'gitGraph\n  commit\n  branch dev\n  checkout dev\n  commit\n  checkout main\n  merge dev',
    'mindmap\n  root((r))\n    a\n      b\n    c',
    'erDiagram\n  A ||--o{ B : has\n  A { string name PK }',
    'journey\n  title J\n  section S\n  a: 5: Me',
    'quadrantChart\n  x-axis a --> b\n  y-axis c --> d\n  P: [0.3, 0.6]',
    'xychart-beta\n  x-axis [a, b]\n  bar [1, 2]\n  line [2, 1]',
    'timeline\n  title T\n  2020 : a : b\n  2021 : c',
    'sankey-beta\n  A,B,10\n  B,C,5',
    'block-beta\n  columns 3\n  a b c',
    'architecture-beta\n  group api(cloud)[API]\n  service db(database)[Database] in api',
    'requirementDiagram\n  requirement r {\n  id: 1\n  text: t\n  risk: high\n  verifymethod: test\n  }',
    'packet-beta\n  0-15: "Source"\n  16-31: "Dest"',
    'kanban\n  Todo\n    [Write it]\n  Done\n    [Ship it]',
    'radar-beta\n  axis a, b, c\n  curve x{1,2,3}',
    'treemap-beta\n  "A"\n    "B": 10\n    "C": 20',
    'C4Context\n  Person(a, "A")\n  System(b, "B")\n  Rel(a, b, "uses")',
  ]

  it('keeps nothing that links, loads, styles the page, runs or moves', () => {
    const risky = ['a', 'image', 'img', 'use', 'style', 'script', 'foreignobject', 'iframe', 'animate', 'set', 'animatemotion', 'animatetransform', 'animatecolor', 'feimage', 'filter', 'mpath']
    for (const tag of risky) expect(CLEAN.ALLOWED_TAGS).not.toContain(tag)
    for (const attr of CLEAN.ALLOWED_ATTR) expect(attr).not.toMatch(/^(on|href$|xlink:href$|src$)/)
  })

  it('keeps everything Pele draws, for every kind', async () => {
    let drawn = 0
    for (const text of kinds) {
      expect(await prepare(text)).toBe(true)
      const svg = markup(text, 600, fonts, 'd1')
      drawn++
      for (const tag of svg.match(/<[a-zA-Z][^>]*>/g) ?? []) {
        const name = /^<([\w:-]+)/.exec(tag)![1].toLowerCase()
        expect(CLEAN.ALLOWED_TAGS, `${name} in ${text.split('\n')[0]}`).toContain(name)
        for (const [, attr] of tag.matchAll(/\s([\w:-]+)=/g)) {
          // (Its roles go: it's drawn inside a button that names it.)
          if (['xmlns', 'role', 'aria-roledescription'].includes(attr)) continue
          expect(CLEAN.ALLOWED_ATTR, `${attr} on ${name} in ${text.split('\n')[0]}`).toContain(attr.toLowerCase())
        }
      }
    }
    expect(drawn).toBe(kinds.length)
  })
})

describe('runningDown', () => {
  it('turns a flow that runs across to run down, and leaves the rest as written', () => {
    expect(runningDown('flowchart LR\n  A --> B')).toBe('flowchart TD\n  A --> B')
    expect(runningDown('graph RL\n  A --> B')).toBe('graph TD\n  A --> B')
    expect(runningDown('flowchart TB\n  A --> B')).toBe('flowchart TB\n  A --> B')
    expect(runningDown('sequenceDiagram\n  A->>B: LR')).toBe('sequenceDiagram\n  A->>B: LR')
  })
})
