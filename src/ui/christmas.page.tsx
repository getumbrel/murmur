import { createRoot } from 'react-dom/client'
import { Buddy, BuddyStack } from './buddy'
import '../styles.css'

/** One in each outfit: antlers, a Santa hat, a bobble hat, an elf's hat. */
export const DRESSED = ['wren', 'default', 'juniper', 'pip']

// Each of them as it moves and as a long list draws it, then a group of two and of three, the same two ways.
if (typeof document !== 'undefined')
  createRoot(document.getElementById('root')!).render(
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, auto)', gap: 40, padding: 40 }}>
      {[false, true].map((still) => DRESSED.map((seed) => (
        <Buddy key={seed + still} still={still} seed={seed} hue={278} size={80} />
      )))}
      {[false, true].map((still) => [2, 3].map((n) => (
        <BuddyStack key={n + String(still)} still={still} hues={[278, 28, 160].slice(0, n)} seeds={DRESSED} size={80} />
      )))}
    </div>,
  )
