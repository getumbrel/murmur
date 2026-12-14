// The phone makes both examples locally. A change to work still goes through the same decoder as a push.
import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { liveAsk } from '../../../shared/live.ts'
import { sim } from './phone.mjs'

export const app = 'com.umbrel.murmur'
export const states = {
  call: [
    'question', 'hearing', 'heard', 'phrase', 'next', 'private-phrase',
    'connecting',
    'listening',
    'thinking',
    'speaking',
    'muted',
    'muted-connecting',
    'muted-thinking',
    'muted-speaking',
    'ended',
    'muted-ended',
    'step',
    'open-call',
    'answering',
    'failed-call',
    'muted-question', 'long-call', 'private-call', 'legacy-call',
  ],
  work: ['answer', 'working', 'asking', 'done', 'lost', 'doing', 'open', 'long', 'telling', 'unreachable', 'waiting', 'cancel', 'legacy', 'legacy-wait', 'due', 'private'],
}

function selection(command, recognized = true) {
  const rule = 'recursive delete'
  return liveAsk('sample', 'approval', {
    request_id: 'test', command, choices: ['once', 'deny'],
    ...(recognized && { pattern_key: rule, pattern_keys: [rule] }),
  }, { hermes: 'h', chat: 'sample', version: '1.0.3' })
}

const ask = selection('rm -r ./sample-drafts')
const long = selection('rm -r ./sample-drafts/january ./sample-drafts/february ./sample-drafts/march ./drafts/june')
const open = selection('Delete 214 old photos from Downloads after checking them for duplicates', false)
const doing = 'Searching the web'
const choice = (request) => ({
  rev: request === ask ? 7 : request === long ? 8 : 9,
  q: createHash('sha256').update('murmur-live-q-1 ' + request.key).digest().subarray(0, 16).toString('base64url'),
})

function seal(state, detail) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(Array.from({ length: 32 }, (_, i) => i)), nonce)
  cipher.setAAD(Buffer.from('murmur-live-1 ' + state))
  return Buffer.concat([nonce, cipher.update(JSON.stringify({ v: 1, ...detail })), cipher.final(), cipher.getAuthTag()]).toString('base64url')
}

export function update(state, name) {
  const call = { sample: 'call', state: 'thinking', name }
  switch (state) {
    case 'hearing': return { ...call, state: 'listening', saying: { by: 'you', text: 'What time' } }
    case 'next': return { ...call, state: 'speaking', saying: { by: 'agent', text: 'It arrives in Lisbon at noon.' } }
    case 'heard': return { ...call, state: 'listening', saying: { by: 'you', text: 'What time does the train leave for Lisbon?' } }
    case 'private-phrase':
    case 'phrase': return { ...call, state: 'speaking', saying: { by: 'agent', text: 'The train leaves at ten in the morning.' }, hidden: state === 'private-phrase' }
    case 'step': return { ...call, doing }
    case 'legacy-call': return { ...call, ask }
    case 'private-call': return { ...call, ...choice(ask), ask, hidden: true }
    case 'muted-question': return { ...call, ...choice(ask), ask, muted: true }
    case 'long-call': return { ...call, ...choice(long), ask: long }
    case 'question': return { ...call, ...choice(ask), ask }
    case 'open-call': return { ...call, ...choice(open), ask: open }
    case 'answering': return { ...call, ...choice(ask), ask, delivery: 'telling' }
    case 'failed-call': return { ...call, ...choice(ask), ask, delivery: 'unreachable' }
  }
  if (state.startsWith('muted-') && states.call.includes(state)) {
    return { sample: 'call', state: state.slice(6), muted: true, name }
  }
  if (states.call.includes(state)) return { sample: 'call', state, name }
  if (!states.work.includes(state)) throw new Error('Unknown state ' + state)
  const lost = state === 'lost'
  const aps = { event: 'update', 'content-state': { state: lost ? 'working' : state } }
  const content = aps['content-state']
  switch (state) {
    case 'doing':
      Object.assign(content, { state: 'working', rev: 6, sealed: seal('working', { doing }) })
      break
    case 'legacy':
    case 'private':
    case 'answer':
    case 'open':
    case 'long': {
      const request = state === 'open' ? open : state === 'long' ? long : ask
      Object.assign(content, { state: 'asking', ...(state === 'legacy' ? {} : choice(request)), sealed: seal('asking', { ask: request }) })
      break
    }
    case 'telling':
    case 'unreachable':
      Object.assign(content, { state: 'asking', delivery: state, sealed: seal('asking', { ask }) })
      break
    case 'due':
    case 'legacy-wait':
    case 'waiting':
    case 'cancel':
      Object.assign(content, {
        state: 'waiting', until: Math.floor(Date.now() / 1000) + (state === 'due' ? -2 : 134), rev: 9,
        sealed: seal('waiting', { wait: state === 'legacy-wait' ? {} : { id: 'AAECAwQFBgcICQoLDA0ODw', ...(state === 'cancel' && { now: false }) } }),
      })
      break
  }
  if (lost) aps['stale-date'] = Math.floor(Date.now() / 1000) - 60
  return { href: '/chat/sample', payload: { aps } }
}

// Do not mistake a previous answer for this one, or take a picture of a sample iOS refused.
export function samples(udid, bundle = app) {
  const folder = sim('get_app_container', udid, bundle, 'data') + '/tmp'
  const out = folder + '/live.out'
  return async function tell(json) {
    if (existsSync(out)) unlinkSync(out)
    writeFileSync(folder + '/live.json', JSON.stringify(json))
    const until = Date.now() + 20000
    for (;;) {
      sim('spawn', udid, 'notifyutil', '-p', app + '.debug.live')
      for (let i = 0; i < 20 && !existsSync(out); i++) await wait(50)
      if (existsSync(out)) {
        const reply = readFileSync(out, 'utf8')
        if (reply === json.sample || reply.startsWith('update ')) return
        if (reply !== 'not ready') throw new Error(reply)
        unlinkSync(out)
      }
      if (Date.now() > until) throw new Error('No answer from DebugLive')
    }
  }
}
