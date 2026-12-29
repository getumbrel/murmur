import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { extname, join, relative, resolve, sep } from 'node:path'
import { brotliCompress, constants, gzip } from 'node:zlib'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'

// In development the Murmur server (npm run dev:server, :3000) proxies Hermes;
// Vite forwards those paths to it so the browser stays same-origin. Host is
// kept as the browser sent it: the server checks Origin against it.
const server = process.env.MURMUR_SERVER ?? 'http://localhost:3000'

// Settings → About shows the version in package.json, baked in at build time.
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }

const src = (path = '') => fileURLToPath(new URL(`./src${path && '/' + path}`, import.meta.url))
// Code the server runs too (shared/): plain TypeScript, no browser or Node APIs.
const shared = fileURLToPath(new URL('./shared', import.meta.url))

/**
 * Writes `.br` and `.gz` beside every text asset in the build, compressed once
 * at the highest settings, so the server (server/index.ts) only picks a file
 * and never compresses per request. A sibling is skipped when it saves too
 * little to be worth a lookup. Images, fonts and source maps are left alone.
 */
function precompress(): Plugin {
  const TEXT = new Set(['.js', '.mjs', '.css', '.html', '.svg', '.json', '.webmanifest', '.txt', '.xml', '.wasm'])
  let outDir = 'dist'
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))
  return {
    name: 'murmur:precompress',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir)
    },
    closeBundle: {
      order: 'post',
      sequential: true,
      async handler(failed) {
        if (failed) return
        const files = walk(outDir).filter((file) => TEXT.has(extname(file)) && statSync(file).size >= 1024)
        // Side by side, since the highest settings take seconds for the larger files.
        await Promise.all(
          files.map(async (file) => {
            const raw = readFileSync(file)
            const params = { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length }
            const [br, gz] = await Promise.all([promisify(brotliCompress)(raw, { params }), promisify(gzip)(raw, { level: 9 })])
            if (br.length < raw.length * 0.9) writeFileSync(`${file}.br`, br)
            if (gz.length < raw.length * 0.9) writeFileSync(`${file}.gz`, gz)
          }),
        )
      },
    },
  }
}

/**
 * The kinds of diagram (src/features/chat/diagram-draw.ts) agents draw most,
 * kept on the device with the app so a chat kept there draws them offline.
 * The others, which few people meet, come from the server the first time one
 * does: every update would otherwise fetch them all onto every device.
 */
const OFFLINE_DIAGRAMS = new Set(['flowchart', 'sequence', 'class', 'state', 'er', 'pie', 'gantt', 'gitGraph', 'mindmap', 'timeline', 'journey', 'xychart', 'quadrantChart'])

/**
 * Tells the service worker (public/sw.js) what this build is made of, so it
 * can keep the app on the device and open it when the server can't be reached:
 * every file but the page itself, source maps, the worker and the diagram
 * kinds left to the server (OFFLINE_DIAGRAMS), and a version that changes when
 * any of them does. Runs before `precompress`, which compresses the worker as
 * written here.
 */
function keepApp(): Plugin {
  const HOLE = 'const SHELL = null'
  let outDir = 'dist'
  /** Files only a diagram kind left to the server needs. */
  const left = new Set<string>()
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))
  return {
    name: 'murmur:keep-app',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir)
    },
    generateBundle(_, bundle) {
      const chunks = Object.values(bundle).filter((c) => c.type === 'chunk')
      const kindOf = (id: string | null) => /[\\/]pele[\\/]dist[\\/]esm[\\/]diagrams[\\/](\w+)\.js$/.exec(id ?? '')?.[1]
      for (const c of chunks) {
        const kind = kindOf(c.facadeModuleId)
        if (kind && !OFFLINE_DIAGRAMS.has(kind)) left.add(c.fileName)
      }
      // Pele moved its kinds (an upgrade): say so, rather than quietly keep them all offline again.
      if (!left.size) this.error('No Pele diagram kinds found to leave out of the offline app: has Pele moved them?')
      // And what only those need: a file every one of whose importers is left out.
      const importers = new Map<string, string[]>()
      for (const c of chunks) for (const to of [...c.imports, ...c.dynamicImports]) importers.set(to, [...(importers.get(to) ?? []), c.fileName])
      for (let more = true; more; ) {
        more = false
        for (const c of chunks) {
          const by = importers.get(c.fileName)
          if (!left.has(c.fileName) && by?.length && by.every((f) => left.has(f))) {
            left.add(c.fileName)
            more = true
          }
        }
      }
    },
    closeBundle: {
      order: 'pre',
      sequential: true,
      handler(failed) {
        // A build that failed ends here too, and should say why itself.
        if (failed) return
        const worker = join(outDir, 'sw.js')
        const source = readFileSync(worker, 'utf8')
        if (!source.includes(HOLE)) throw new Error('public/sw.js has no place for the build’s files')
        const hash = createHash('sha256')
        const files = walk(outDir)
          .map((file) => ({ file, path: '/' + relative(outDir, file).split(sep).join('/') }))
          .filter(({ path }) => !['/index.html', '/sw.js', '/murmur-shell.json'].includes(path) && !/\.(map|br|gz)$/.test(path))
          .filter(({ path }) => !left.has(path.slice(1)))
          .sort((a, b) => a.path.localeCompare(b.path))
        const manifestFiles: { path: string; sha256: string }[] = []
        for (const { file, path } of [...files, { file: join(outDir, 'index.html'), path: '/index.html' }]) {
          const content = readFileSync(file)
          hash.update(path).update(content)
          manifestFiles.push({ path, sha256: createHash('sha256').update(content).digest('hex') })
        }
        const shellVersion = hash.digest('hex').slice(0, 12)
        const shell = { version: shellVersion, files: files.map((f) => f.path) }
        writeFileSync(worker, source.replace(HOLE, `const SHELL = ${JSON.stringify(shell)}`))
        writeFileSync(join(outDir, 'murmur-shell.json'), JSON.stringify({ version: shellVersion, files: manifestFiles }))
      },
    },
  }
}

/**
 * noVNC (the agent's screen, src/features/screen/live-view.tsx) checks at load whether the device can decode H.264 by
 * decoding one frame, and waits for that at the top of its module. Where a phone's decoder takes the frame and never
 * gives it back (a Galaxy S25, a Xiaomi), that wait never ends, and since every module that imports it waits too, so
 * does the whole app: nothing draws, in a browser on a secure page or in Murmur's own app. Here the check runs beside
 * the app instead of in front of it, gives up after a moment, and lets the decoder go: a device that never answers is
 * one without H.264, and its screen comes in the usual way. noVNC reads the answer when a screen connects.
 * The build stops if noVNC's code no longer reads as expected, so an upgrade is looked at here.
 */
function patientNoVNC(): Plugin {
  const FILE = '/@novnc/novnc/core/util/browser.js'
  const edits: [string, string][] = [
    [
      'await decoder.flush();',
      "await Promise.race([decoder.flush(), new Promise((_, late) => setTimeout(() => late(new Error('No frame in time')), 2000))]);",
    ],
    ['    // Firefox fails to deliver the error on Windows', '    try { decoder.close(); } catch (e) { /* closed already */ }\n\n    // Firefox fails to deliver the error on Windows'],
    [
      'supportsWebCodecsH264Decode = await _checkWebCodecsH264DecodeSupport();',
      '_checkWebCodecsH264DecodeSupport().then((supported) => { supportsWebCodecsH264Decode = supported; }, () => {});',
    ],
  ]
  return {
    name: 'murmur:patient-novnc',
    enforce: 'pre',
    transform(code, id) {
      if (!id.split('?')[0].replaceAll('\\', '/').endsWith(FILE)) return
      for (const [from, to] of edits) {
        if (code.split(from).length !== 2) throw new Error(`noVNC's H.264 check has changed (${from.trim()}): look at patientNoVNC in vite.config.ts`)
        code = code.replace(from, to)
      }
      return { code, map: null }
    },
  }
}

/** Says which Murmur this build is, in a file beside the app: the server tells its own apps on a phone (server/app.ts, `pageHeaders`). */
function sayVersion(): Plugin {
  return {
    name: 'murmur-version',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ version }) })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), patientNoVNC(), sayVersion(), keepApp(), precompress()],
  // Served as it is in development too, so patientNoVNC reaches it there as well.
  optimizeDeps: { exclude: ['@novnc/novnc'] },
  define: { __MURMUR_VERSION__: JSON.stringify(version) },
  // The oldest browsers Murmur opens in, all from 2023: an iPhone X stops at iOS 16, and an Android's web view can be as
  // old as the phone. Newer syntax and styles become what these know. Functions they lack are filled in by src/lib/older.ts.
  build: { target: ['chrome111', 'edge111', 'firefox115', 'safari16.4', 'ios16.4'] },
  resolve: {
    alias: [
      { find: '@', replacement: src() },
      { find: '@shared', replacement: shared },
      // @streamdown/code's `shiki` becomes Murmur's cut-down bundle: ~28 common
      // languages and the JavaScript regex engine, no WASM (src/features/chat/shiki.ts).
      { find: /^shiki$/, replacement: src('features/chat/shiki.ts') },
    ],
  },
  server: {
    host: true,
    // The iPhone and Android apps (ios/, android/) are built by their own tools, which churn through files there; none of them is the page's.
    watch: { ignored: ['**/ios/**', '**/android/**'] },
    proxy: {
      '/hermes': { target: server, ws: true },
      '/murmur': { target: server },
    },
  },
})
