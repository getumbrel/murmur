import type { ReactNode } from 'react'
import { Plus, QrCode, Settings } from 'lucide-react'
import { DevicesIcon } from '@/ui/icons'
import { Tile } from '@/features/settings/page'
import { GET_MURMUR_URL, whereWords } from './words'

// Where the code is, shown rather than told: the three places to tap, each
// with the icon Murmur's own Settings gives it, one leading down to the next
// along a dotted path, with the code waiting at the end. It stands in the
// middle of Connect to your Murmur, where the Buddy stands on other screens.
// A picture, not buttons (the tapping happens in Murmur, wherever the person
// has it open), so nothing here looks pressable: no row lines, no chevrons,
// no raised list, and it's one image to a screen reader, said as a sentence.

export function WhereTheCodeIs() {
  const [settings, devices, add] = whereWords.trail
  return (
    <div className="found-rise" style={{ animationDelay: '0.12s' }}>
      <div role="img" aria-label={whereWords.said} className="rounded-[26px] bg-fill-1 px-5 py-4">
        <div aria-hidden className="relative">
          {/* The path, through the middle of the icons: from the first to the last, dotted, the way Murmur draws a link to be made. */}
          <span className="absolute top-[22px] bottom-[22px] left-[14px] w-0 border-l-[1.5px] border-dotted border-line-strong" />
          <Step
            icon={
              <span className="grid size-[29px] place-items-center rounded-[7px] bg-elevated text-ink-2 ring-[0.5px] ring-line">
                <Settings size={18} strokeWidth={1.85} />
              </span>
            }
            title={settings}
          />
          <Step
            icon={
              <Tile>
                <DevicesIcon size={19} />
              </Tile>
            }
            title={devices}
          />
          <Step
            icon={
              <Tile>
                <Plus size={16} strokeWidth={2.25} />
              </Tile>
            }
            // In plain ink, as the others: in a picture, the accent would read as something to tap here.
            title={add}
            // The end of the trail: the code itself, the one thing here to go and get.
            end={<QrCode size={22} strokeWidth={1.75} className="flex-none text-ink-3" />}
          />
        </div>
      </div>
      <p className="mt-3 text-center text-footnote text-ink-3">
        {whereWords.none}{' '}
        <a href={GET_MURMUR_URL} target="_blank" rel="noopener noreferrer" className="font-medium whitespace-nowrap text-accent underline-offset-2 hover:underline">
          {whereWords.get}
        </a>
      </p>
    </div>
  )
}

function Step({ icon, title, end }: { icon: ReactNode; title: ReactNode; end?: ReactNode }) {
  return (
    <div className="relative flex h-11 items-center gap-3.5">
      {/* (On the bg of the panel, so the path runs behind the icon, not through it.) */}
      <span className="relative grid flex-none place-items-center">{icon}</span>
      <span className="min-w-0 flex-1 truncate text-body">{title}</span>
      {end}
    </div>
  )
}
