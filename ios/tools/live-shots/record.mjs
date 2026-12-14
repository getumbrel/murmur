// Ask simctl for a movie, then take a picture every 80 ms. Keep the movie at the phone's own size.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { ready } from './phone.mjs'

export async function record(udid, display, path, change, crop = 'iw:ih:0:0', press = false) {
  if (await ready('record', press ? 99.99 : 400)) return false
  const movie = path + '.mov'
  const recorder = spawn('xcrun', ['simctl', 'io', udid, 'recordVideo', '--force', '--mask=black', ...display, movie])
  const stopped = once(recorder, 'exit')
  let log = ''
  recorder.stderr.on('data', (chunk) => {
    log += chunk
  })
  try {
    const until = Date.now() + 30000
    while (!log.includes('Recording started')) {
      if (Date.now() > until || recorder.exitCode !== null) throw new Error('No first frame. ' + log)
      await wait(50)
    }
    console.log('Recording', new Date().toISOString())
    await wait(320)
    await change()
    await wait(press ? 13000 : 3800)
  } finally {
    recorder.kill('SIGINT')
    await stopped
    console.log('Stopped', new Date().toISOString())
  }
  if (recorder.exitCode !== 0 && !existsSync(movie)) throw new Error(log)
  contactSheet(movie, path + '.png', crop)
  return true
}

// The response to a press or notify can come well after SpringBoard has already changed.
// Take every frame on the 80 ms grid, including the lead-in, up to the end of the recording.
export function contactSheet(movie, output, crop) {
  const ffmpeg = process.env.FFMPEG || 'ffmpeg'
  const count = execFileSync(ffmpeg, [
    '-loglevel', 'error', '-i', movie, '-vf', 'fps=25/2,scale=1:1,format=gray', '-f', 'rawvideo', '-',
  ]).length
  const rows = Math.max(1, Math.ceil(count / 5))
  execFileSync(ffmpeg, [
    '-loglevel',
    'error',
    '-y',
    '-i',
    movie,
    '-vf',
    'fps=25/2,crop=' + crop + ',scale=400:-2,tile=5x' + rows + ':padding=3:color=black',
    '-frames:v',
    '1',
    output,
  ])
}
