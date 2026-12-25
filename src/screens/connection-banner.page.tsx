import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { AllChats } from '@/features/home/all-chats'
import { retryUnlessMissing } from '@/hermes/compat'
import { startGateway } from '@/hermes/gateway'
import { setHermesIds } from '@/hermes/instance'
import { agentsKey } from '@/state/agents'
import { wireReach } from '@/state/reach'
import { wireSessionLists } from '@/state/sync'
import { ConnectionBanner } from './connection-banner'
import '../styles.css'

// The notice about the connection, and Home's chats under it, over one that comes and goes (connection-banner.test.ts).

const client = new QueryClient({ defaultOptions: { queries: { retry: retryUnlessMissing } } })
client.setQueryData(agentsKey, [{ id: 'default', name: 'Buddy', hue: 24 }])

setHermesIds(['main'])
wireReach()
wireSessionLists(client)
startGateway()

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}>
    <ConnectionBanner />
    <AllChats compact={false} actions={{ renameGroup: () => {}, removeGroupChat: () => {} }}>
      {null}
    </AllChats>
  </QueryClientProvider>,
)
