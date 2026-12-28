import { describe, expect, it } from 'vitest'
import { heardOf } from './heard'

const agents = ['default', 'juno', 'marlow'].map((id) => ({ id }))

describe('whom this device hears from', () => {
  it('is everyone until somebody’s left out, with nothing to choose between one', () => {
    expect(heardOf(agents, {})).toMatchObject({ heard: agents, everyone: true, choice: true })
    expect(heardOf(agents, { juno: true })).toMatchObject({ heard: [{ id: 'default' }, { id: 'marlow' }], everyone: false, choice: true })
    expect(heardOf([{ id: 'default' }], {})).toMatchObject({ everyone: true, choice: false })
    // The only one left was switched off while there were more: there's a way to have it back.
    expect(heardOf([{ id: 'default' }], { default: true })).toMatchObject({ heard: [], choice: true })
    // One that's gone isn't missed.
    expect(heardOf(agents, { wren: true })).toMatchObject({ everyone: true })
  })

  it('takes in a group while any agent of yours in it is', () => {
    const { hears } = heardOf(agents, { juno: true, marlow: true })
    expect(hears(['juno'])).toBe(false)
    expect(hears(['juno', 'marlow'])).toBe(false)
    expect(hears(['juno', 'default'])).toBe(true)
    // Another server's in it doesn't make it yours to hear, unless there's none of yours that could be left out.
    expect(hears(['juno', 'b7/default'])).toBe(false)
    expect(hears(['b7/default'])).toBe(true)
  })
})
