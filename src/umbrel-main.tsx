// Dev-only entry for the Umbrel cards' gallery: /umbrel.html
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Gallery } from './features/umbrel/gallery'
import './styles.css'

const params = new URLSearchParams(location.search)
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
// As on an Umbrel, where each card opens its place in umbrelOS; ?umbrel=0 is Murmur anywhere else.
client.setQueryData(['hermes-on-umbrel', ''], params.get('umbrel') !== '0')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <Gallery />
    </QueryClientProvider>
  </StrictMode>,
)
