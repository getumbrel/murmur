import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { Route, Router } from 'wouter'
import { useTalk } from '@/features/talk/talk'
import { startGateway } from '@/hermes/gateway'
import { setHermesIds } from '@/hermes/instance'
import { navigate, useTransitionLocation } from '@/lib/transitions'
import { agentsKey } from '@/state/agents'
import { wireChats } from '@/state/chats'
import { ChatScreen } from './chat'
import '../styles.css'

// A chat, and a call over it as the test says it is (chat.test.ts).

const client = new QueryClient()
client.setQueryData(agentsKey, [{ id: 'default', name: 'Buddy', hue: 24, isDefault: true, role: '' }])
setHermesIds(['main'])
wireChats()
startGateway()
Object.assign(window, {
  go: (to: string) => navigate(to),
  call: (chatId?: string) => useTalk.setState({ open: true, minimized: true, phase: 'listening', profile: 'default', chatId }),
  calling: () => useTalk.getState().open,
})

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}>
    <Router hook={useTransitionLocation}>
      <Route path="/chat/:agent/:chat">{({ agent, chat }) => <ChatScreen agentId={agent} chatId={chat} />}</Route>
    </Router>
  </QueryClientProvider>,
)
