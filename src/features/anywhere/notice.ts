import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useLocation } from 'wouter'
import { isNative } from '@/lib/native'
import { anywhereKey, toldOf, useAnywhere } from '@/state/anywhere'
import { useThisDevice } from './anywhere-section'
import { addedItselfWords } from './words'

// A phone adds itself to Anywhere the first time Murmur's own app opens
// this Murmur at home: nothing to set up, and nobody asked. So it's said,
// once, to whoever has Murmur open next (often on that phone, a moment
// later), with the way to Settings, where a phone is removed. A phone added
// with a code isn't announced: the person watched it arrive.

/** How soon after opening the app looks again: the app adds itself a few seconds after its first screen. */
const LOOK_AGAIN_MS = 6_000

export function useAnywhereNotice() {
  const anywhere = useAnywhere().data
  const [location, navigate] = useLocation()
  const qc = useQueryClient()
  const said = useRef(new Set<string>())
  const here = useThisDevice()

  useEffect(() => {
    if (!isNative) return
    const again = setTimeout(() => void qc.invalidateQueries({ queryKey: anywhereKey }), LOOK_AGAIN_MS)
    return () => clearTimeout(again)
  }, [qc])

  useEffect(() => {
    if (!anywhere?.available || !anywhere.on) return
    // (Not over a first run or the agents gathering: it waits for Home.)
    if (location.startsWith('/welcome')) return
    for (const phone of anywhere.phones) {
      if (phone.told !== false || said.current.has(phone.id)) continue
      said.current.add(phone.id)
      toast(addedItselfWords(phone, here.id === phone.id ? here.name : undefined), { action: { label: 'Settings', onClick: () => navigate('/settings/anywhere') }, duration: 8_000 })
      // Said here is said everywhere: no other device repeats it.
      void toldOf(phone.id).then(
        (next) => qc.setQueryData(anywhereKey, next),
        () => {},
      )
    }
  }, [anywhere, location, navigate, qc, here.id, here.name])
}
