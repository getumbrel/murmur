import '@/styles.css'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Lightbox } from '@/features/media/lightbox'
import { TalkCall } from '@/features/talk/call'
import { useTalk } from '@/features/talk/talk'
import { Sheet } from '@/ui/sheet'

const photo = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
const album = [{ src: photo, name: 'First' }, { src: photo + '#2', name: 'Second' }]
const list = <div>{Array.from({ length: 5000 }, (_, i) => <div key={i}><span>{i}</span></div>)}</div>

function Layers() {
  const [open, show] = useState(false)
  const [origin, view] = useState<HTMLButtonElement>()
  return (
    <>
      <button id="show" onClick={() => show(true)}>Sheet</button>
      <button id="call" onClick={() => useTalk.setState({ open: true, minimized: false, phase: 'connecting' })}>Call</button>
      <button id="album" onClick={(e) => view(e.currentTarget)}>Album</button>
      {list}
      <TalkCall name="River" hue={160} seed="river" media={{}} onType={() => {}} onSetup={() => show(true)} />
      {origin && (
        <Lightbox
          src={photo}
          origin={origin}
          album={origin.id === 'album' ? album : undefined}
          onDownload={() => {}}
          onClose={() => view(undefined)}
        />
      )}
      <Sheet open={open} onOpenChange={show} title="Choices">
        <button onClick={(e) => view(e.currentTarget)}>Photo</button>
      </Sheet>
    </>
  )
}

const root = createRoot(document.getElementById('root')!)
const client = new QueryClient()
flushSync(() => root.render(<QueryClientProvider client={client}><Layers /></QueryClientProvider>))
