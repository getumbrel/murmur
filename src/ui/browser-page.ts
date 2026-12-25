import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { chromium, type BrowserContextOptions } from 'playwright'
import { build } from 'vite'
import { it, vi } from 'vitest'
import config from '../../vite.config'

// For what only a real browser can show, such as layout, the Tab order or how a drawing comes out: a page written
// for a test, built as the app is and opened in headless Chromium. It's kept in memory, with no server or network.

// (A page's test runs beside all the others, on a computer that may be busy with them: it gets time enough for that.)
vi.setConfig({ testTimeout: 30_000, expect: { poll: { timeout: 20_000 } } })

/** A test that needs the browser: skipped where Playwright's Chromium isn't installed. */
export const inBrowser = it.runIf(existsSync(chromium.executablePath()))

/** Builds the page and opens the browser, where https://murmur.test is that page at every path, as Murmur's server has it. */
export async function openBrowser(entry: URL, options?: BrowserContextOptions) {
  const built = await build({
    configFile: false,
    oxc: { jsx: { development: false } },
    plugins: [tailwindcss({ optimize: false })],
    resolve: config.resolve,
    define: { ...config.define, 'process.env.NODE_ENV': '"production"' },
    logLevel: 'error',
    build: { write: false, minify: false, lib: { entry: fileURLToPath(entry), formats: ['es'], fileName: 'page' } },
  })
  const bundle = Array.isArray(built) ? built[0] : built
  if (!('output' in bundle)) throw new Error('Expected a browser build')
  const files = bundle.output
  const script = files.find((f) => f.type === 'chunk' && f.isEntry)!
  const styles = files.find((f) => f.fileName.endsWith('.css'))!
  const html = `<!doctype html><link rel="stylesheet" href="/${styles.fileName}"><div id="root"></div><script type="module" src="/${script.fileName}"></script>`

  const browser = await chromium.launch()
  const page = await browser.newPage(options)
  await page.route('**/*', (route) => {
    if (route.request().isNavigationRequest()) return route.fulfill({ contentType: 'text/html', body: html })
    const file = files.find((f) => f.fileName === new URL(route.request().url()).pathname.slice(1))
    if (!file) return route.fulfill({ status: 404 })
    return file.type === 'chunk'
      ? route.fulfill({ contentType: 'text/javascript', body: file.code })
      : route.fulfill({ contentType: 'text/css', body: Buffer.from(file.source) })
  })
  return page
}
