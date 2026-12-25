import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Playground } from './features/onboarding/playground'
import './styles.css'

// Dev-only page for the onboarding and agent screens: /onboarding.html
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* The new group's sheet reads which servers there are. */}
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Playground />
    </QueryClientProvider>
  </StrictMode>,
)
