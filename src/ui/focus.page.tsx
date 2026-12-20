import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { toast } from 'sonner'
import { setHermesIds } from '@/hermes/instance'
import { SearchField } from '@/features/search/search-field'
import { SearchResults, useFound, useResultKeys } from '@/features/search/search-results'
import { Lightbox } from '@/features/media/lightbox'
import { EmptyState } from '@/features/chat-screen/empty-state'
import { Thread } from '@/features/chat/thread'
import { Playground } from '@/features/chat/playground'
import { MediaProvider } from '@/features/media/context'
import { DocumentLink } from '@/features/media/document-link'
import { Everyone } from '@/features/share/share-sheet'
import { useReplay, WhatsNewHost } from '@/features/whats-new/whats-new'
import type { ChatSearch } from '@/state/search'
import { Toasts } from './toasts'
import '../styles.css'

const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false, staleTime: Infinity } } })
const agents = ['default', 'b~default'].map((id) => ({
  id,
  name: 'Research and Editorial Planning Team',
  isDefault: true,
  hue: 160,
  role: '',
}))
setHermesIds(['a', 'b'])
client.setQueryData(['agents'], agents)
client.setQueryData(['chats', 'b~default'], [{ id: 'saved', title: 'Sunday morning', at: Date.now() }])
client.setQueryData(['murmur', 'connections'], {
  active: 'a',
  connections: [
    { id: 'a', name: 'Home' },
    { id: 'b', name: 'Work' },
  ],
})

const search: ChatSearch = {
  query: 'Saturday',
  previous: false,
  searching: false,
  failed: false,
  retry() {},
  results: agents.map((agent, i) => ({
    agent,
    title: 'Saturday morning',
    at: Date.now(),
    chatId: String(i),
    snippet: [],
    from: 'agent',
  })),
}

function Search({ compact = false }: { compact?: boolean }) {
  const [text, set] = useState(search.query)
  const keys = useResultKeys(useFound(search, text).results, (r) => {
    location.hash = r.chatId
  })
  return (
    <>
      <SearchField
        look={compact ? 'well' : 'glass'}
        size={compact ? 'sm' : 'md'}
        value={text}
        onValueChange={set}
        onKeyDown={keys.onKeyDown}
      />
      <SearchResults search={search} text={text} density={compact ? 'compact' : 'roomy'} activeIndex={keys.active} />
    </>
  )
}

function Notices() {
  const undo = (name: string) => toast(name, { duration: Infinity, action: { label: 'Undo', onClick() {} } })
  return (
    <>
      <button onClick={() => undo('Chat deleted')}>First</button>
      <button onClick={() => undo('Note deleted')}>Second</button>
      <button onClick={() => toast('This file is empty.', { duration: Infinity })}>Before</button>
      <Toasts />
      <button>After</button>
    </>
  )
}

function Documents() {
  return (
    <>
      <DocumentLink href="/Lisbon%2Etxt">Notes</DocumentLink>
      <DocumentLink href="/map.py">Map</DocumentLink>
      <DocumentLink href="/plan.pdf">Plan</DocumentLink>
      <DocumentLink href="https://example.org/file.txt">Website</DocumentLink>
      <DocumentLink href="/chat/default/a.txt">Chat</DocumentLink>
    </>
  )
}

function Photo() {
  const [origin, setOrigin] = useState<HTMLButtonElement>()
  return (
    <>
      <button onClick={(e) => setOrigin(e.currentTarget)}>Open photo</button>
      {origin && (
        <Lightbox
          origin={origin}
          src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='72' height='72'/%3E"
          onShare={() => {}}
          onDownload={() => {}}
          onClose={() => setOrigin(undefined)}
        />
      )}
    </>
  )
}

function News() {
  const replay = useReplay()
  return (
    <>
      <button onClick={replay ?? undefined}>Replay</button>
      <WhatsNewHost />
    </>
  )
}

const scenes = {
  news: <News />,
  greeting: (
    <div className="h-dvh">
      <Thread
        items={[]}
        busy={false}
        className="[&_[role=log]]:pt-[4.5rem]"
        emptyState={<EmptyState agent={{ ...agents[0], role: 'Here to help you plan your day.' }} onStart={() => {}} />}
        footer={<div className="h-24" />}
        onApprove={() => {}}
        onAnswer={() => {}}
      />
    </div>
  ),
  files: (
    <MediaProvider value={{ profile: 'b~default', sessionId: 'saved' }}>
      <DocumentLink href="/home/plan.md">Plan</DocumentLink>
      <DocumentLink href="/another/plan.md">Other</DocumentLink>
    </MediaProvider>
  ),
  docs: <Documents />,
  picker: <Everyone onPick={() => {}} />,
  search: <Search />,
  sidebar: <Search compact />,
  toast: <Notices />,
  photo: <Photo />,
  long: <Playground />,
}
const scene = new URLSearchParams(location.search).get('scene') as keyof typeof scenes
if (scene === 'news') {
  client.setQueryData(['murmur', 'anywhere'], { available: true, phones: [{ id: 'phone', added: 1 }] })
  client.setQueryData(['murmur', 'news'], { fresh: false, seen: null })
}
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}>{scenes[scene]}</QueryClientProvider>,
)
