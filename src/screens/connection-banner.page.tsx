import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MotionGlobalConfig } from 'motion/react'
import { createRoot } from 'react-dom/client'
import { AllChats } from '@/features/home/all-chats'
import { NestedChats } from '@/features/home/nested-chats'
import { MemorySheet } from '@/features/memory/memory-sheet'
import { MessagingSheet } from '@/features/messaging'
import { RoutinesSheet } from '@/features/routines/routines-sheet'
import { ModelsSection } from '@/features/settings/models-section'
import { SkillsSheet } from '@/features/skills/skills-sheet'
import { retryUnlessMissing } from '@/hermes/compat'
import { startGateway } from '@/hermes/gateway'
import { setHermesIds } from '@/hermes/instance'
import { agentsKey } from '@/state/agents'
import { wireReach } from '@/state/reach'
import { wireSessionLists } from '@/state/sync'
import { ConnectionBanner } from './connection-banner'
import '../styles.css'

// The notice about the connection, and Home's chats under it, or the screen its address names, over one that comes and
// goes (connection-banner.test.ts).

// The test keeps the time, which an animation in the browser doesn't go by.
MotionGlobalConfig.skipAnimations = true
const client = new QueryClient({ defaultOptions: { queries: { retry: retryUnlessMissing } } })
const agent = { id: 'default', name: 'Buddy', hue: 24, isDefault: true, role: '' }
client.setQueryData(agentsKey, [agent])
const nothing = () => {}
const screen = {
  '#memory': <MemorySheet agent={agent} open onOpenChange={nothing} />,
  '#skills': <SkillsSheet agent={agent} open onOpenChange={nothing} />,
  '#models': <ModelsSection />,
  '#routines': <RoutinesSheet agent={agent} open onOpenChange={nothing} />,
  '#messaging': <MessagingSheet agent={agent} open onOpenChange={nothing} />,
  '#sidebar': <NestedChats id="chats" agent={agent} open />,
}[location.hash]

setHermesIds(['main'])
wireReach()
wireSessionLists(client)
startGateway()

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}>
    <ConnectionBanner />
    {screen ?? (
      <AllChats compact={false} actions={{ renameGroup: nothing, removeGroupChat: nothing }}>
        {null}
      </AllChats>
    )}
  </QueryClientProvider>,
)
