import { Suspense, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Thread } from '@/features/chat/thread'
import { Broken } from '@/screens/broken'
import { Contained } from './contained'
import { lazyComponent } from './lazy'
import '../styles.css'

// Parts of the app that don't come, and a message that can't be drawn (lazy.test.ts).

declare global {
  /** Whether the part is cut off on its way this time: the test says. */
  function cut(): Promise<boolean>
}

const part = async () => {
  if (await cut()) throw new TypeError('Failed to fetch dynamically imported module')
  return ({ text }: { text: string }) => <strong>{text}</strong>
}
const Words = lazyComponent(part, ({ text }) => <em>{text}</em>)
const Screen = lazyComponent(part)

/** What's said in it isn't always words. */
function Chat() {
  const [text, say] = useState<any>('Hello')
  return (
    <>
      <button onClick={() => say({})}>Break</button>
      <button onClick={() => say('Mended')}>Mend</button>
      <Thread
        items={[
          { kind: 'notice', id: '1', text: 'The one before' },
          { kind: 'notice', id: '2', text },
        ]}
        busy={false}
        onApprove={() => {}}
        onAnswer={() => {}}
      />
    </>
  )
}

function Undrawable(): never {
  throw new Error('This can’t be drawn')
}

const scenes: Record<string, React.ReactNode> = {
  words: <Words text="A message" />,
  screen: (
    <Suspense>
      <Screen text="A screen" />
    </Suspense>
  ),
  chat: (
    <QueryClientProvider client={new QueryClient()}>
      <Chat />
    </QueryClientProvider>
  ),
  undrawable: <Undrawable />,
}

createRoot(document.getElementById('root')!).render(
  <Contained fallback={<Broken />}>{scenes[new URLSearchParams(location.search).get('scene') ?? '']}</Contained>,
)
