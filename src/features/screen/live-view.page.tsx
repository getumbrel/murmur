import { createRoot } from 'react-dom/client'
import { startGateway } from '@/hermes/gateway'
import { setHermesIds } from '@/hermes/instance'
import { useScreens } from '@/state/screen'
import { giveBack, LiveView } from './live-view'
import '../../styles.css'

// The agent's browser, live, while you have it (live-view.test.ts).

setHermesIds(['main'])
startGateway()
useScreens.setState({ held: { default: 'you' } })
Object.assign(window, { giveBack: () => giveBack('default') })

createRoot(document.getElementById('root')!).render(
  <div className="fixed inset-x-0 top-20 bottom-20">
    <LiveView profile="default" className="size-full" />
  </div>,
)
