import { createRoot } from 'react-dom/client'
import { mock } from './mock'
import { Shell } from './shell'
import '../../styles.css'

createRoot(document.getElementById('root')!).render(<Shell {...mock()} />)
