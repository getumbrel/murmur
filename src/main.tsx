import '@/lib/older'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App, firstScreen } from './app'
import { AccessGate } from '@/features/connection/gate'
import { Broken } from '@/screens/broken'
import { TitlebarStrip } from '@/ui/titlebar'
import { Contained } from '@/lib/contained'
import { keepApp } from '@/lib/keep-app'
import { native } from '@/lib/native'
import { hearBack } from '@/lib/back'
import { onMove, previous } from '@/lib/transitions'
import './styles.css'

// The page has what it's made of (index.html). What it loads from here on asks for itself (lib/lazy.tsx).
dispatchEvent(new Event('murmur:here'))

// Kept on the device, so Murmur opens even when its server can't be reached.
keepApp()

// In Murmur's own app, every screen minds the sides of the window itself.
native?.whole?.()
hearBack({ previous, onMove })

const root = createRoot(document.getElementById('root')!)
function draw() {
  root.render(
    <StrictMode>
      {/* The desktop app's window drags by its top edge; first, so everything after can opt out. */}
      <TitlebarStrip />
      <Contained fallback={<Broken />}>
        {/* Standalone installs can require a password before anything connects. */}
        <AccessGate>
          <App />
        </AccessGate>
      </Contained>
    </StrictMode>,
  )
}
void firstScreen().then(draw, draw)
