import { expect, it } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import { asked, rpc } from './fake-hermes'

const { forgetAgent } = await import('./agents')
const { showsThinking, thinkingQuery } = await import('./thinking')

it('goes by each agent’s own settings, as last said, until the agent is gone', async () => {
  const answers: Record<string, object> = { ada: { value: 'high', display: 'hide' }, default: { value: 'low', display: 'show' } }
  rpc.mockImplementation(async (_, params) => answers[String(params?.profile)])
  const read = (agent: string) => new QueryClient().fetchQuery(thinkingQuery(agent))
  // Nothing's said yet, so nothing's shown.
  expect(showsThinking('default')).toBe(false)

  expect(await read('ada')).toEqual({ level: 'high', shown: false })
  expect(await read('default')).toEqual({ level: 'low', shown: true })
  expect(asked('config.get')).toEqual(['ada', 'default'].map((profile) => ({ profile, key: 'reasoning' })))
  expect(['ada', 'default', undefined].map(showsThinking)).toEqual([false, true, false])

  answers.ada = { value: 'high', display: 'show' }
  await read('ada')
  expect(showsThinking('ada')).toBe(true)
  await forgetAgent('ada', undefined)
  expect(['ada', 'default'].map(showsThinking)).toEqual([false, true])
})
