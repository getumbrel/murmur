// The room things take: how big a picture, a widget or a diagram came out, by
// what it is, remembered on this device. Whatever loads after its chat is
// drawn asks here first, so from its second showing on it has its full size
// before a byte of it arrives, and nothing around it moves when it does.

export type Room = { w: number; h: number }

const KEY = 'murmur:room'
/** About as many as a year of chats would show again. The ones longest unseen go first. */
const MOST = 800

let rooms: Map<string, Room> | undefined
let saving: ReturnType<typeof setTimeout> | undefined

/** What a thing is, as a short name: what's kept says nothing of files or sites. */
function nameOf(what: string) {
  let a = 0xdeadbeef
  let b = 0x41c6ce57
  for (let i = 0; i < what.length; i++) {
    const c = what.charCodeAt(i)
    a = Math.imul(a ^ c, 2654435761)
    b = Math.imul(b ^ c, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return (b >>> 0).toString(36) + (a >>> 0).toString(36)
}

function all() {
  if (rooms) return rooms
  rooms = new Map()
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? '[]') as [string, number, number][]
    for (const [name, w, h] of kept) if (w > 0 && h > 0) rooms.set(name, { w, h })
  } catch {
    // Nothing kept, or nowhere to keep it: sizes are learned afresh.
  }
  return rooms
}

/** How big it was when last shown here; undefined the first time. */
export const roomOf = (what: string): Room | undefined => all().get(nameOf(what))

/** Remembers how big it came out. */
export function keepRoom(what: string, w: number, h: number) {
  if (!(w > 0 && h > 0)) return
  const name = nameOf(what)
  const rooms = all()
  const had = rooms.get(name)
  // (Moved to the end: the newest shown is the last to go.)
  rooms.delete(name)
  rooms.set(name, had?.w === w && had.h === h ? had : { w, h })
  for (const oldest of rooms.keys()) {
    if (rooms.size <= MOST) break
    rooms.delete(oldest)
  }
  saving ??= setTimeout(() => {
    saving = undefined
    try {
      localStorage.setItem(KEY, JSON.stringify([...rooms].map(([name, { w, h }]) => [name, w, h])))
    } catch {
      // Full, or private browsing: good for as long as the app is open.
    }
  }, 400)
}
