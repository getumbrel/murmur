import { useEffect, useState } from 'react'
import { NotFound } from '@/features/chat-screen/not-found'
import { loadAnew, served } from '@/lib/anew'
import { forgetPlaces } from '@/lib/restore'
import { Splash } from '@/ui/splash'

/**
 * Where an empty screen would be, when Murmur couldn't be drawn. It loads the page anew behind its mark, which gets over
 * most things. When it only just did, or there's no Murmur to load it from, it says so, with a way on.
 */
export function Broken() {
  const [stuck, setStuck] = useState(false)
  useEffect(() => void served().then((there) => (there && loadAnew()) || setStuck(true)), [])
  if (!stuck) return <Splash />
  return (
    <div className="grid h-dvh place-items-center bg-bg safe-x">
      <NotFound
        title="Can’t open this right now"
        body="Something got in the way. Your agents and chats are safe."
        action="Start again"
        onAction={() => {
          forgetPlaces()
          location.replace('/')
        }}
      />
    </div>
  )
}
