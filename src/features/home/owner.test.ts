import { expect, it } from 'vitest'
import { belongsTo, memberCount } from './owner'

it('only leaves a page of the exact agent that was removed', () => {
  for (const path of ['/chat/sky', '/chat/sky/new', '/agent/sky', '/chats/sky', '/made/sky']) {
    expect(belongsTo(path, 'sky')).toBe(true)
    expect(belongsTo(path.replace('sky','skylark'), 'sky')).toBe(false)
    expect(belongsTo(path.replace('sky','vps%7Esky'), 'sky')).toBe(false)
    expect(belongsTo(path.replace('sky','vps%7Esky'), 'vps~sky')).toBe(true)
  }
  expect(belongsTo('/chat/%/new','sky')).toBe(false)
})

it('counts the agents left in an empty group', () => {
  expect([0,1,2].map(memberCount)).toEqual(['0 agents','1 agent','2 agents'])
})
