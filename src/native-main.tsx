import '@/lib/older'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Shell, type ShellProps } from './features/native/shell'
import { hearBack } from '@/lib/back'
import { native } from '@/lib/native'
import './styles.css'

// The app's own page (features/native/shell.tsx), bundled into the iPhone and
// Android apps by `npm run ios:shell` and `android:shell`, and served by the
// relay inside each. Under `npm run dev:web` it's at /native.html, where the
// relay and the app's bridge are made up (features/native/mock.ts:
// ?mock=one-umbrel, and so on). That file is only
// ever asked for in development, so the app's bundle has none of it.

async function start() {
  let playground: ShellProps | undefined
  if (import.meta.env.DEV) playground = (await import('./features/native/mock')).mock()
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Shell {...playground} />
    </StrictMode>,
  )
}

// (Its frame minds the sides of the window itself: features/native/frame.tsx.)
native?.whole?.()
hearBack()

void start()
