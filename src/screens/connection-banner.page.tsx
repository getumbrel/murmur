import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { startGateway } from '@/hermes/gateway'
import { setHermesIds } from '@/hermes/instance'
import { wireReach } from '@/state/reach'
import { ConnectionBanner } from './connection-banner'
import '../styles.css'

// The notice about the connection, over one that comes and goes (connection-banner.test.ts).

setHermesIds(['main'])
wireReach()
startGateway()

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={new QueryClient()}>
    <ConnectionBanner />
  </QueryClientProvider>,
)
