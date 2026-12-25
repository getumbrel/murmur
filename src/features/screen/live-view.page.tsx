import { createRoot } from 'react-dom/client'
import { startGateway } from '@/hermes/gateway'
import { setHermesIds } from '@/hermes/instance'
import { useScreens } from '@/state/screen'
import { giveBack } from './live-view'
import { openViewer, ScreenViewer } from './viewer'
import '../../styles.css'

// The agent's browser, live, while you have it (live-view.test.ts).

setHermesIds(['main'])
startGateway()
useScreens.setState({ held: { default: 'you' } })
openViewer({ profile: 'default', agent: { id: 'default', name: 'Juno', hue: 278 } })
Object.assign(window, { giveBack: () => giveBack('default') })

createRoot(document.getElementById('root')!).render(<ScreenViewer />)
