// Before a run: under which keys might there be an installed Hermes and a phone's app from an earlier one? What the
// workflow kept under these is exactly what run.ts would make again. Murmur's pages come from its server and are in
// neither, so most changes don't touch them.

import { execFileSync } from 'node:child_process'
import { createHash, type Hash } from 'node:crypto'
import { appendFileSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildAndroid } from './android.ts'
import { buildApple, useNewestXcode } from './apple.ts'
import { platformOf } from './device.ts'
import { hermesVersion, installHermes } from './hermes.ts'

/** What each app is made of: its own files, the first page it carries, built from Murmur's, and how it's built. */
const MADE_OF = {
  apple: { files: ['ios', 'dev/devices/apple/hand.m', 'dev/devices/apple/words.swift'], page: 'ios/Shell', script: 'ios:shell', build: buildApple },
  android: { files: ['android'], page: 'android/app/src/main/assets/shell', script: 'android:shell', build: buildAndroid },
}

const tell = (what: string, hash: Hash) => appendFileSync(process.env.GITHUB_OUTPUT!, `${what}=${what}-${process.platform}-${hash.digest('hex').slice(0, 20)}\n`)

const platform = platformOf(process.argv[2]!)
if (platform !== 'umbrelos' && platform !== 'tests') tell('hermes', createHash('sha256').update(hermesVersion()).update(String(installHermes)))
if (platform === 'apple' || platform === 'android') {
  const { files, page, script, build } = MADE_OF[platform]
  execFileSync('npm', ['run', script], { stdio: 'inherit' })
  // Git knows each file by what's in it, the change that was put on top included.
  const hash = createHash('sha256').update(execFileSync('git', ['ls-files', '--stage', '--', ...files])).update(String(build))
  for (const file of readdirSync(page, { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).map((one) => join(one.parentPath, one.name)).sort()) hash.update(file).update(readFileSync(file))
  if (platform === 'apple') {
    useNewestXcode()
    hash.update(execFileSync('xcodebuild', ['-version']))
  }
  tell('app', hash)
}
