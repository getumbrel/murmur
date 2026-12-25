// Reads an IPv6 address, for the two that need to know more of one than that it is one:
// where a push may go (notifications.ts), and who's asking the gate (gate/registry.ts).

import { isIP } from 'node:net'

/** The address as eight 16-bit words, `::` and a trailing IPv4 address written out; null when it isn't one. */
export function ipv6Words(ip: string): number[] | null {
  let text = ip
  let ipv4Tail: number[] | null = null
  const lastColon = text.lastIndexOf(':')
  if (lastColon >= 0 && text.slice(lastColon + 1).includes('.')) {
    const tail = text.slice(lastColon + 1)
    if (isIP(tail) !== 4) return null
    const octets = tail.split('.').map(Number)
    ipv4Tail = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]]
    text = text.slice(0, lastColon)
    if (text.endsWith(':')) text += '0'
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const parsePart = (part: string) => {
    if (!part) return []
    const groups = part.split(':')
    if (groups.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null
    return groups.map((g) => parseInt(g, 16))
  }
  const left = parsePart(halves[0])
  const right = halves.length === 2 ? parsePart(halves[1]) : null
  if (!left || (halves.length === 2 && !right)) return null
  const target = ipv4Tail ? 6 : 8
  if (halves.length === 1) {
    if (left.length !== target) return null
    return ipv4Tail ? [...left, ...ipv4Tail] : left
  }
  const missing = target - left.length - right!.length
  if (missing < 1) return null
  const words = [...left, ...Array<number>(missing).fill(0), ...right!]
  return ipv4Tail ? [...words, ...ipv4Tail] : words
}
