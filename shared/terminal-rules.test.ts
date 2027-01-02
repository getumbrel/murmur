// The list is Hermes's own words, copied from its source release by release,
// and decides what a phone can say yes to from its lock screen. So a change to
// it is always on purpose: after a fresh look at that source, its new sum goes here.
import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { terminalRules } from './terminal-rules.ts'

const sum = (version: string) => createHash('sha256').update([...terminalRules(version)!].join('\n')).digest('hex')

it('is what each Hermes asks about, word for word', () => {
  for (const version of ['1.0.0', '1.0.1', '1.0.2', '1.0.3', '1.0.4']) {
    expect(terminalRules(version)!.size).toBe(144)
    expect(sum(version)).toBe('a745ff0878cdfcf65d3efac7ad1fb27acabfeaa9a6b9a6726ad3606e29f94f62')
  }
  for (const version of ['1.0.5', '1.0.6', '1.0.7', '1.0.8', '1.1.0', '1.1.1', '1.1.2']) {
    expect(terminalRules(version)!.size).toBe(145)
    expect(sum(version)).toBe('a383f867662df4119ddf45fd156e53aab251140baf477adcd5808a95997bc7df')
  }
  expect(terminalRules('1.1.3')!.size).toBe(149)
  expect(sum('1.1.3')).toBe('26abd3706b3f813ba3cb95053fc53099561e87c5db01582499ab88f6ad940a46')
})

it('has erasing a disk opened in Murmur first', () => {
  for (const rule of ['wipe raw block device', 'format raw block device']) expect(terminalRules('1.1.3')!.has(rule)).toBe(false)
})

it('says nothing of a Hermes it wasn’t read for', () => {
  for (const version of [undefined, '', '0.23.6', '1.1.4', '1.1.3+canary']) expect(terminalRules(version)).toBeUndefined()
})
