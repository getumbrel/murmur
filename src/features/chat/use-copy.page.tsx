import { createRoot } from 'react-dom/client'
import { Sheet } from '@/ui/sheet'
import { CopyLine } from './copy-line'
import '../../styles.css'

// Something to copy and somewhere to paste it, on the page or, at /sheet, in a sheet (use-copy.test.ts).

const both = (
  <>
    <CopyLine text="murmur://anywhere/code" />
    <input aria-label="Paste here" />
  </>
)

createRoot(document.getElementById('root')!).render(
  location.pathname === '/sheet' ? (
    <Sheet open onOpenChange={() => {}} title="A sheet">
      {both}
    </Sheet>
  ) : (
    both
  ),
)
