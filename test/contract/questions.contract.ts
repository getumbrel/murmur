// A question an agent asks you (Hermes's clarify tool): how long it waits for
// your answer, which Murmur keeps at an hour (src/state/questions.ts); what
// Murmur hears when the agent stops waiting, for the card to say so; and a
// message written instead of an answer, which goes through once the reply has
// stopped rather than after the wait (src/state/chats.ts).

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startGateway, stopGateway } from '@/hermes/gateway'
import type { GatewayEvent } from '@/hermes/vendor/json-rpc-gateway'
import { QUESTION_WAIT, keepQuestionWait } from '@/state/questions'
import { resultLabel } from '@/features/chat/tool-labels'
import { GATEWAY, agentName, api, connect, fixed, newChat, q, removeAgent, sleep } from './client'

const agent = agentName('questions')
const QUESTION = 'Ask me [[tool: clarify {"questions":[{"question":"Which colour?","choices":["Oat","Slate"]}]}]]'

type Config = { agent?: { clarify_timeout?: unknown } }
const ownWait = async () =>
  (await api.get<Config>(`/api/config?${q(agent)}&include_defaults=false`)).agent?.clarify_timeout
const setWait = (seconds: number) =>
  api.put(`/api/config?${q(agent)}`, { config: { agent: { clarify_timeout: seconds } } })
/** How long Hermes waits by default: 90 seconds. */
const hermesWait = async () => Number((await api.get<Config>('/api/config/defaults')).agent?.clarify_timeout)

/** A chat asking you a question, on a socket that leaves it unanswered, as someone who hasn't looked yet does. */
async function asking() {
  const client = await connect((r) => (r.method === 'clarify' ? true : undefined))
  const { runtime: chat, stored } = await newChat(client, agent)
  await client.request('prompt.submit', { session_id: chat, text: QUESTION, profile: agent })
  const question = await client.serverRequest('clarify', 60_000).catch(() => {
    throw new Error('No question came')
  })
  const events = client.events
  /** The first `type` event for this chat, from event number `from` on. */
  const seen = <K extends GatewayEvent['type']>(type: K, from = 0) =>
    events.slice(from).find((e): e is GatewayEvent<K> => e.type === type && e.session_id === chat)
  const until = async <K extends GatewayEvent['type']>(type: K, ms = 60_000, from = 0) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) {
      const found = seen(type, from)
      if (found) return found
    }
    throw new Error(`No ${type} in ${ms / 1000}s`)
  }
  return { client, chat, stored, question, events, seen, until }
}

beforeAll(async () => {
  startGateway()
  const socket = await connect()
  await socket.request('profiles.create', { name: agent, share_auth: true }, 120_000)
  socket.close()
})

afterAll(async () => {
  await removeAgent(agent)
  stopGateway()
})

describe('a question an agent asks you', () => {
  it('waits an hour for your answer where Hermes would give up sooner, and a wait set by hand stays', async () => {
    expect(await hermesWait()).toBeLessThan(QUESTION_WAIT)
    await keepQuestionWait(agent)
    expect(Number(await ownWait())).toBe(QUESTION_WAIT)

    await setWait(45)
    await keepQuestionWait(agent)
    expect(Number(await ownWait())).toBe(45)
  })

  it('still waits past 90 seconds with Murmur’s wait, and takes the answer then', async () => {
    await setWait(await hermesWait())
    await keepQuestionWait(agent)
    const { client, stored, question, seen, until } = await asking()
    const movedAt = async () =>
      (await api.get<{ sessions: { id: string; last_active: number }[] }>(`/api/sessions?${q(agent)}&limit=20&min_messages=0`)).sessions.find((s) => s.id === stored)!.last_active
    const asked = await movedAt()
    try {
      await sleep(100_000)
      expect(seen('request.cancel')).toBeUndefined()
      expect(seen('tool.complete')).toBeUndefined()
      // Its time moved on as it waited, with nothing new in it: why Murmur places a waiting chat itself (src/state/status.ts).
      if (GATEWAY) expect((await movedAt()) - asked, fixed('A chat waiting on you')).toBeGreaterThan(30)
      question.respond({ answers: { q0: 'Slate' } })
      const done = (await until('tool.complete')).payload as { result: unknown }
      expect(JSON.stringify(done.result)).toContain('Slate')
      expect(resultLabel('clarify', done.result)).toBeUndefined()
    } finally {
      client.close()
    }
  }, 180_000)

  it('tells Murmur when the agent stops waiting, for the card and the step to say it went unanswered', async () => {
    await setWait(5)
    const { client, seen, until } = await asking()
    try {
      const done = (await until('tool.complete', 90_000)).payload as { result: unknown }
      expect(resultLabel('clarify', done.result)).toBe('Asking you, no answer')
      // The withdrawn question, and why: what turns Murmur's card into "No answer".
      expect(seen('request.cancel')?.payload).toMatchObject({ method: 'clarify', reason: 'timeout' })
    } finally {
      client.close()
    }
  })

  it('takes a message written instead of an answer as soon as the reply has stopped, not after the wait', async () => {
    await setWait(QUESTION_WAIT)
    const { client, chat, events, until } = await asking()
    try {
      // What Murmur does with it (replyInstead): the reply stops, then the message goes in.
      await client.request('session.interrupt', { session_id: chat })
      await until('message.complete', 20_000)
      const sent = Date.now()
      const from = events.length
      for (let tries = 0; ; tries++) {
        try {
          await client.request('prompt.submit', { session_id: chat, text: '[[say: Slate it is]]', profile: agent })
          break
        } catch (e) {
          if ((e as { code?: number }).code !== 4009 || tries > 10) throw e
          await sleep(500)
        }
      }
      // Answered within moments, not an hour.
      const reply = await until('message.complete', 20_000, from)
      expect(String((reply.payload as { text?: unknown }).text)).toContain('Slate it is')
      expect(Date.now() - sent).toBeLessThan(20_000)
    } finally {
      client.close()
    }
  })
})
