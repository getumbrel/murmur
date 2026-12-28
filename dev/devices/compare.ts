// Before and after in one picture: what a script took without a change beside what it took with it, in light and in dark.
//
//   node dev/devices/compare.ts <before> <after>      two folders of pictures, from runs of the same script

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { startChrome } from './browser.ts'

const LOOK = /-(light|dark)\.png$/

/** Makes one for each name the script gave, in `after`: `02-home.png`, of `02-home-light.png` and `02-home-dark.png`. Answers their files. */
export async function compare(before: string, after: string) {
  const names = [before, after].flatMap((folder) => readdirSync(folder).filter((file) => LOOK.test(file)).map((file) => file.replace(LOOK, '')))
  const chrome = await startChrome()
  try {
    const page = await chrome.newPage({ deviceScaleFactor: 2 })
    const made: string[] = []
    for (const name of [...new Set(names)].sort()) {
      const pairs = ['light', 'dark']
        .map((look) => [before, after].map((folder) => join(folder, `${name}-${look}.png`)).map((file) => (existsSync(file) ? readFileSync(file) : undefined)))
        .filter((pair) => pair.some(Boolean))
      await page.setContent(sheet(pairs))
      const file = join(after, `${name}.png`)
      await page.locator('main').screenshot({ path: file })
      made.push(file)
    }
    return made
  } finally {
    await chrome.close()
  }
}

/** Light and dark go below each other for a computer's window, and next to each other for anything taller. */
function sheet(pairs: (Buffer | undefined)[][]) {
  // A PNG starts with how wide and how high it is.
  const [width, height] = [16, 20].map((at) => pairs.flat().find(Boolean)!.readUInt32BE(at)) as [number, number]
  const wide = width > height
  const picture = (png: Buffer | undefined, i: number) =>
    `<figure>${i ? 'After' : 'Before'}${png ? `<img src="data:image/png;base64,${png.toString('base64')}">` : '<p>Not there</p>'}</figure>`
  return `<!doctype html><style>
    body { margin: 0 }
    main { display: inline-grid; grid-template-columns: repeat(${wide ? 2 : pairs.length * 2}, ${wide ? 800 : 380}px); gap: 32px; padding: 32px; background: #dcdce1; color: #5b5b63; font: 600 18px system-ui; text-align: center }
    figure { margin: 0 }
    img, p { display: block; width: 100%; margin: 12px 0 0; border-radius: ${wide ? 12 : 24}px }
    p { display: grid; place-items: center; aspect-ratio: ${width} / ${height}; background: #d0d0d6 }
  </style><main>${pairs.map((pair) => pair.map(picture).join('')).join('')}</main>`
}

if (import.meta.main) {
  const [before, after] = process.argv.slice(2) as [string, string]
  console.log((await compare(before, after)).join('\n'))
}
