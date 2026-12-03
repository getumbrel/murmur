import { describe, expect, it } from 'vitest'
import { fileLabel, findMade, toThing, type Made } from './made'

const made = (over: Partial<Made>): Made => ({
  path: '/opt/data/cache/generated/images/image_20261202_200519_ac0862d1.png',
  chat: 'c1',
  at: 1,
  asked: 'Paint me a sunset over the river',
  title: 'Sunset over the river',
  ...over,
})

describe('a file’s own name', () => {
  it('reads as a person would write it', () => {
    expect(fileLabel('trip-budget.csv')).toBe('Trip budget')
    expect(fileLabel('Lisbon itinerary.md')).toBe('Lisbon itinerary')
    expect(fileLabel('Q3_Report.pdf')).toBe('Q3 Report')
  })

  it('isn’t one when a machine named it', () => {
    expect(fileLabel('image_20261202_200519_ac0862d1.png')).toBe('')
    expect(fileLabel('3f2a9c1e-7b4d-4e8f-9a21-6c0d5e7f8a90.html')).toBe('')
    expect(fileLabel('1700000000.png')).toBe('')
  })
})

describe('something an agent made, as the app shows it', () => {
  it('is called by its chat when it’s a picture, and by its own name when it’s a file', () => {
    expect(toThing(made({}), 'default')).toMatchObject({
      face: 'picture',
      label: 'Sunset over the river',
      words: 'Paint me a sunset over the river',
      quoted: true,
      agentId: 'default',
    })
    expect(toThing(made({ path: '/opt/data/trip-budget.csv', title: 'Trip costs' }), 'default')).toMatchObject({
      face: 'paper',
      label: 'Trip budget',
      from: 'Trip costs',
    })
    expect(toThing(made({ path: '/opt/data/tides.html' }), 'default').face).toBe('page')
    expect(toThing(made({ path: '/opt/data/clip.mp4' }), 'default').face).toBe('video')
  })

  it('carries the words that asked for it, without the files sent along', () => {
    const thing = toThing(made({ asked: 'Make this brighter\n\n[Image attached at: /opt/data/uploads/cat.png]' }), 'd')
    expect(thing.words).toBe('Make this brighter')
  })

  it('names the routine that made it, not quoted, as nobody said it', () => {
    const thing = toThing(
      made({ routine: true, title: 'Morning chart · Dec 2 07:00', asked: 'You are running as a scheduled cron job…' }),
      'd',
    )
    expect(thing).toMatchObject({
      words: 'Morning chart',
      quoted: false,
      from: 'Morning chart',
      label: 'Morning chart',
    })
  })

  it('falls back to its chat’s name when what asked for it is lost', () => {
    expect(toThing(made({ asked: '' }), 'd')).toMatchObject({ words: 'Sunset over the river', quoted: false })
  })
})

describe('finding what an agent made', () => {
  const things = [
    toThing(made({ path: '/opt/data/a.png', asked: 'A logo for Maré, the café by the river' }), 'd'),
    toThing(
      made({ path: '/opt/data/trip-budget.csv', asked: 'Split the costs\nWe’re four, going to Lisbon', title: 'Trip' }),
      'd',
    ),
  ]

  it('finds it by any of the words that asked for it, however they’re written', () => {
    expect(findMade(things, 'mare cafe').map((t) => t.path)).toEqual(['/opt/data/a.png'])
    expect(findMade(things, 'LISBON').map((t) => t.path)).toEqual(['/opt/data/trip-budget.csv'])
  })

  it('by what it’s called', () => {
    expect(findMade(things, 'budget').map((t) => t.path)).toEqual(['/opt/data/trip-budget.csv'])
  })

  it('only when every word is there', () => {
    expect(findMade(things, 'logo lisbon')).toEqual([])
    expect(findMade(things, '  ')).toEqual([])
  })
})
