import { useState } from 'react'
import { keepRoom, roomOf, type Room } from '@/lib/room'

/** Pictures already drawn since the app opened: shown again, they're simply there. */
const drawn = new Set<string>()

/** What a picture's size is remembered by. (One that's its own address is megabytes long: its end will do.) */
export const pictureName = (src: string) => (src.startsWith('data:') ? `${src.length}:${src.slice(-200)}` : src)

/**
 * A picture's size, held for it before it's here: `room` is how big it was
 * last time (undefined the first), and `loaded` whether it's in.
 */
export function usePictureRoom(what: string | undefined, src: string | undefined) {
  const [room, setRoom] = useState<Room | undefined>(() => (what ? roomOf(what) : undefined))
  const [loaded, setLoaded] = useState(() => !!src && !!room && drawn.has(src))
  return {
    room,
    loaded,
    onLoad: (img: HTMLImageElement) => {
      // (A drawing can come without a size of its own: browsers give it this one.)
      const [w, h] = img.naturalWidth && img.naturalHeight ? [img.naturalWidth, img.naturalHeight] : [300, 150]
      if (what) keepRoom(what, w, h)
      if (room?.w !== w || room.h !== h) setRoom({ w, h })
      if (src) drawn.add(src)
      setLoaded(true)
    },
  }
}

/**
 * Takes the room a picture will, the way the picture itself would: give it the
 * picture's own limits. (A canvas is sized like an image, by its numbers alone,
 * with nothing to load; one nobody draws in costs nothing.)
 */
export function Hold({ room, className }: { room: Room; className?: string }) {
  return <canvas width={room.w} height={room.h} aria-hidden className={className} />
}
