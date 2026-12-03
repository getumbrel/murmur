import { describe, expect, it, vi } from 'vitest'
import type { Skill } from './skills'

vi.mock('@/hermes/rest', () => ({ api: {}, HermesError: Error }))

const { byCategory, coverLine, descriptionOf, readSkill, skillTitle, splitSkill, teachMessage, usageLine, withDescription, writeSkill } =
  await import('./skills')

// As the agent writes one (skill_manage), and as Hermes ships them.
const LEARNED = `---
name: weekly-groceries
description: Build the weekly grocery list from our usual staples.
---

# Weekly groceries

1. Check what we ran out of.
2. Add the usual staples.
`
const BUNDLED = `---
name: maps
description: "Geocode, POIs, routes, timezones via OpenStreetMap/OSRM."
version: 1.2.0
metadata:
  hermes:
    tags: [maps, routing]
---

# Maps
`

describe('a SKILL.md', () => {
  it('splits into its frontmatter and its steps', () => {
    expect(splitSkill(LEARNED)).toEqual({
      front: 'name: weekly-groceries\ndescription: Build the weekly grocery list from our usual staples.',
      body: '\n# Weekly groceries\n\n1. Check what we ran out of.\n2. Add the usual staples.\n',
    })
    expect(splitSkill('# No frontmatter')).toBeNull()
    expect(splitSkill('﻿---\r\nname: x\r\ndescription: y\r\n---\r\nBody')?.body).toBe('Body')
  })

  it('reads a description however YAML writes it', () => {
    expect(descriptionOf('name: a\ndescription: Plain words: with a colon')).toBe('Plain words: with a colon')
    expect(descriptionOf('description: "Quoted \\"words\\""')).toBe('Quoted "words"')
    expect(descriptionOf("description: 'It''s single'")).toBe("It's single")
    expect(descriptionOf('description: >\n  Folded over\n  two lines\nversion: 1')).toBe('Folded over two lines')
    expect(descriptionOf('description: Carried\n  on\nversion: 1')).toBe('Carried on')
    expect(descriptionOf('name: a')).toBe('')
  })

  it('swaps the description and keeps everything else as it was', () => {
    const front = splitSkill(BUNDLED)!.front
    const next = withDescription(front, 'Directions: "fast" ones #1')
    expect(next).toBe(front.replace(/^description: .*$/m, 'description: "Directions: \\"fast\\" ones #1"'))
    expect(descriptionOf(next)).toBe('Directions: "fast" ones #1')
    // A folded description goes whole, not just its first line.
    expect(withDescription('name: a\ndescription: >\n  Old\n  words\nversion: 1', 'New')).toBe('name: a\ndescription: "New"\nversion: 1')
    // One without a description gets one, after its name.
    expect(withDescription('name: a\nversion: 1', 'New')).toBe('name: a\ndescription: "New"\nversion: 1')
  })

  it('writes a new description and steps, leaving what didn’t change byte for byte', () => {
    const now = readSkill(LEARNED)
    expect(writeSkill(LEARNED, { description: now.description, body: now.body })).toBe(LEARNED)
    const steps = writeSkill(LEARNED, { description: now.description, body: '1. Start from last week’s order.' })
    expect(steps).toBe(
      '---\nname: weekly-groceries\ndescription: Build the weekly grocery list from our usual staples.\n---\n\n1. Start from last week’s order.\n',
    )
    const said = writeSkill(BUNDLED, { description: 'Directions and places', body: readSkill(BUNDLED).body })
    expect(said).toBe(BUNDLED.replace('"Geocode, POIs, routes, timezones via OpenStreetMap/OSRM."', '"Directions and places"'))
    expect(() => writeSkill('no frontmatter', { description: 'a', body: 'b' })).toThrow()
  })
})

describe('names', () => {
  it('reads a skill’s name the way its maker writes it', () => {
    expect(skillTitle('weekly-groceries')).toBe('Weekly groceries')
    expect(skillTitle('pdf')).toBe('PDF')
    expect(skillTitle('arxiv')).toBe('arXiv')
    expect(skillTitle('claude-code')).toBe('Claude Code')
    expect(skillTitle('youtube-content')).toBe('YouTube content')
    expect(skillTitle('booking_a_table')).toBe('Booking a table')
  })

  const skill = (name: string, category: string | null): Skill => ({
    name,
    category,
    description: '',
    enabled: true,
    usage: 0,
    provenance: 'bundled',
  })

  it('groups skills by what they’re for, everyday ones first', () => {
    const groups = byCategory([
      skill('github', 'software-development'),
      skill('maps', 'productivity'),
      skill('pdf', 'productivity'),
      skill('odd', 'something-new'),
      skill('loose', null),
      skill('arxiv', 'research'),
    ])
    expect(groups.map((g) => [g.title, g.skills.map((s) => s.name)])).toEqual([
      ['Productivity', ['maps', 'pdf']],
      ['Research', ['arxiv']],
      ['Coding', ['github']],
      ['Something new', ['odd']],
      ['Other', ['loose']],
    ])
  })

  it('says what a set of skills covers', () => {
    expect(coverLine([skill('maps', 'productivity'), skill('himalaya', 'email'), skill('arxiv', 'research'), skill('github', 'software-development')])).toBe(
      'Productivity, email, research and more',
    )
    expect(coverLine([skill('maps', 'productivity'), skill('arxiv', 'research')])).toBe('Productivity and research')
    expect(coverLine([skill('loose', null)])).toBe('')
  })

  it('counts how often one was used', () => {
    expect([0, 1, 2, 9].map(usageLine)).toEqual(['Not used yet', 'Used once', 'Used twice', 'Used 9 times'])
  })
})

it('asks the agent to write down what it was taught', () => {
  expect(teachMessage('  book tables for 7:30, outside ')).toBe('Please save this as a new skill: book tables for 7:30, outside.')
  expect(teachMessage('Never on Mondays!')).toBe('Please save this as a new skill: Never on Mondays!')
})
