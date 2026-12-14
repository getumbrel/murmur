// Send touches, button presses and hinge movements to one simulated phone, with no Simulator window,
// through the helper whose path is in MURMUR_SIM_INPUT. Nothing else here needs it.
import { spawn } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'

export const helperNeeded = (step) =>
  step + ' needs a helper that can send touches to a simulator and move the hinge of a folding one: put its path in MURMUR_SIM_INPUT.'

export function input(udid, helper = process.env.MURMUR_SIM_INPUT) {
  if (!helper) {
    const missing = () => Promise.reject(new Error(helperNeeded('Touching, pressing a button or folding the phone')))
    return { send: missing, close() {} }
  }
  const child = spawn(helper)
  let buffer = Buffer.alloc(0)
  let id = 0
  let pending
  let error
  function failed(reason) {
    error = reason
    pending?.reject(error)
  }
  child.on('error', failed)
  child.on('exit', () => failed(new Error('Simulator input closed')))
  child.stdin.on('error', failed)
  child.stderr.resume()
  child.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    // The length counts just the payload. A fifth byte says what kind of frame follows.
    while (buffer.length >= 5) {
      const end = 5 + buffer.readUInt32LE()
      if (end > buffer.length) return
      const frame = buffer.subarray(4, end)
      buffer = buffer.subarray(end)
      if (frame[0] !== 0x4a) continue
      const reply = JSON.parse(frame.subarray(1))
      if (reply.id !== id) continue
      if (reply.ok) pending?.resolve(reply)
      else pending?.reject(new Error(reply.error))
    }
  })

  async function send(op, args) {
    // A phone can finish booting before it accepts touches. Retry only when nothing was sent.
    for (let attempt = 0; ; attempt++) {
      try {
        return await gesture(op, args)
      } catch (error) {
        if (attempt >= 4 || !error.message.includes('input connection is still starting up')) throw error
        await wait(10000)
      }
    }
  }

  async function gesture(op, args = {}) {
    if (error) throw error
    if (pending) throw new Error('Finish one gesture before starting another')
    const body = Buffer.from(JSON.stringify({ id: ++id, op, udid, ...args }))
    const header = Buffer.alloc(5)
    header.writeUInt32LE(body.length)
    header[4] = 0x4a
    const timeout = setTimeout(() => failed(new Error('No answer to ' + op)), 20000)
    try {
      return await new Promise((resolve, reject) => {
        pending = { resolve, reject }
        child.stdin.write(Buffer.concat([header, body]))
      })
    } finally {
      clearTimeout(timeout)
      pending = undefined
    }
  }
  return { send, close: () => child.stdin.end() }
}
