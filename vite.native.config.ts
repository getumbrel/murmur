import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import app from './vite.config.ts'

// The app's own page (native.html, src/features/native/), the same in the
// iPhone and Android apps: what the app shows before a Murmur is chosen, or in
// place of one that can't be reached. `npm run ios:shell` builds it into the
// iPhone app's bundle (ios/Shell), and `npm run android:shell` into the Android
// app's (android/app/src/main/assets/shell, by --outDir), apart from the web
// app: the same source, tokens and primitives, and none of the chat. The relay
// in the app serves the folder at /__app/, and its index.html for any other
// address while it stands in for a Murmur, so every file is asked for by its
// full path under /__app/ and nothing comes from the network.

/** The page is the folder's index.html. */
function shellFiles(): Plugin {
  return {
    name: 'murmur:shell-files',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const page = bundle['native.html']
      if (page?.type !== 'asset') throw new Error('native.html wasn’t built')
      delete bundle['native.html']
      this.emitFile({ type: 'asset', fileName: 'index.html', source: page.source })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), shellFiles()],
  define: app.define,
  resolve: app.resolve,
  base: '/__app/',
  // public/ is the web app's (its icons, manifest and service worker).
  publicDir: false,
  build: {
    target: app.build?.target,
    outDir: 'ios/Shell',
    emptyOutDir: true,
    rollupOptions: { input: 'native.html' },
  },
})
