// @vitest-environment node
import { afterAll, beforeAll, beforeEach, expect } from 'vitest'
import type { Page } from 'playwright'
import { inBrowser, openBrowser } from '@/ui/browser-page'

// What was on its way when you went to sign in again, as the page finds it once it's back.

type Back = { name: string; id: string; file?: string }
declare global {
  var back: Back[]
  var isCarried: (id: string) => boolean
  var signIn: (messages: { id: string; file?: File }[]) => void
  var late: () => void
  var bringBack: () => Promise<void>
}

let page: Page
beforeAll(async () => {
  page = await openBrowser(new URL('./carry.page.ts', import.meta.url))
}, 60_000)
afterAll(() => page?.context().browser()?.close())
beforeEach(() => page?.goto('https://murmur.test/chat/a/b'))

/** Off to sign in with a message and a photo, and back on the same page. */
async function there() {
  const again = page.waitForEvent('load')
  await page.evaluate(() => signIn([{ id: 'one' }, { id: 'two', file: new File(['pixels'], 'sofa.png', { type: 'image/png' }) }]))
  await again
}
const returned = () => page.evaluate(() => back)

inBrowser('brings messages back with their files, on the screen they were on, and only once', async () => {
  await there()
  expect(new URL(page.url()).pathname).toBe('/chat/a/b')
  // Known from the first moment: their chat doesn't give the words back meanwhile.
  expect(await page.evaluate(() => [isCarried('two'), isCarried('other')])).toEqual([true, false])
  await page.evaluate(() => bringBack())
  await expect.poll(returned).toEqual([
    { name: 'messages', id: 'one' },
    { name: 'messages', id: 'two', file: 'sofa.png image/png pixels' },
  ])
  await page.reload()
  await page.evaluate(() => bringBack())
  expect(await page.evaluate(() => isCarried('two'))).toBe(false)
  expect(await returned()).toEqual([])
})

inBrowser('keeps what’s for a screen that isn’t there yet until it is', async () => {
  await there()
  await page.evaluate(() => bringBack())
  expect((await returned()).some((b) => b.name === 'late')).toBe(false)
  await page.evaluate(() => late())
  await expect.poll(async () => (await returned()).filter((b) => b.name === 'late').map((b) => b.id)).toEqual(['late-one', 'late-two'])
})

inBrowser('keeps files as plain bytes where the browser can’t store them as they are, as in a private window', async () => {
  await page.evaluate(() => {
    const { put } = IDBObjectStore.prototype
    const holdsFile = (thing: unknown): boolean =>
      thing instanceof Blob || (!!thing && typeof thing === 'object' && !(thing instanceof ArrayBuffer) && Object.values(thing).some(holdsFile))
    IDBObjectStore.prototype.put = function (value, key) {
      if (holdsFile(value)) throw new DOMException('Error preparing Blob/File data to be stored in object store', 'UnknownError')
      return put.call(this, value, key)
    }
  })
  await there()
  await page.evaluate(() => bringBack())
  await expect.poll(async () => (await returned()).at(-1)?.file).toBe('sofa.png image/png pixels')
})

inBrowser('sends nothing by itself a day later', async () => {
  await there()
  await page.evaluate(() => {
    const now = Date.now
    Date.now = () => now() + 86_400_000
    const note = JSON.parse(sessionStorage.getItem('murmur:signing-in')!)
    sessionStorage.setItem('murmur:signing-in', JSON.stringify({ ...note, at: note.at - 86_400_000 }))
  })
  await page.reload()
  expect(await page.evaluate(() => isCarried('two'))).toBe(false)
  await page.evaluate(() => bringBack())
  expect(await returned()).toEqual([])
})
