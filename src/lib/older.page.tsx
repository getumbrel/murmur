import './older'
import { createRoot } from 'react-dom/client'
import '../styles.css'

/** What Tailwind writes with parts that can have no value, each around another that wasn't given the same ones. */
const NESTED = [
  ['shadow-lg ring-1 ring-accent/40 ring-inset', 'shadow-sm ring-2'],
  ['blur drop-shadow', 'saturate-50'],
  ['backdrop-blur-xl backdrop-saturate-150', 'backdrop-blur-sm'],
  ['bg-linear-to-t from-bg to-transparent', 'bg-linear-to-t from-elevated'],
  ['touch-pan-y tabular-nums contain-layout', 'font-medium'],
  ['leading-6 font-semibold tracking-[-0.01em]', 'text-sm'],
  ['transition duration-300 ease-out', 'transition'],
]

createRoot(document.getElementById('root')!).render(
  <>
    {NESTED.map(([around, inside]) => (
      <p key={around} className={around}>
        <i className={inside}>Murmur</i>
      </p>
    ))}
    <button>Start chatting</button>
    <button>Not now</button>
  </>,
)
