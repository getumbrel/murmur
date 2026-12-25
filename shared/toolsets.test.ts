import { expect, it } from 'vitest'
import { withHiddenToolsets } from './toolsets.ts'

it('switches off what only Hermes Desktop can show, on top of what’s already off', () => {
  expect(withHiddenToolsets(undefined, null)).toEqual(['catalog', 'project'])
  expect(withHiddenToolsets('browser', null)).toEqual(['browser', 'catalog', 'project'])
  expect(withHiddenToolsets(['project', 'browser'], null)).toEqual(['project', 'browser', 'catalog'])
  expect(withHiddenToolsets(['project', 'catalog', 'browser'], null)).toBeNull()
})

it('keeps apps through Nous out of reach until the person agrees, since an agent could make a Nous account otherwise', () => {
  expect(withHiddenToolsets(['catalog', 'project'], false)).toEqual(['catalog', 'project', 'connections'])
  expect(withHiddenToolsets(['catalog', 'project', 'connections'], false)).toBeNull()
  expect(withHiddenToolsets(['browser', 'connections', 'catalog', 'project'], true)).toEqual(['browser', 'catalog', 'project'])
  expect(withHiddenToolsets(['catalog', 'project'], true)).toBeNull()
})

it('leaves them be when Hermes can’t say', () => {
  expect(withHiddenToolsets(['catalog', 'project', 'connections'], null)).toBeNull()
  expect(withHiddenToolsets(['catalog', 'project'], null)).toBeNull()
})
