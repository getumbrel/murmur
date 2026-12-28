import { useEffect, useSyncExternalStore } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { AppIcon, InitialIcon } from '@/features/apps/app-icon'
import { SITES } from '@/features/apps/sites'
import { IconChip, PasswordsIcon } from '@/ui/icons'

// A site the way a saved login shows it, as a phone would: its brand's icon
// when Murmur draws one (Notion, Stripe, PayPal), else the site's own, which
// Murmur's server asks the site itself for (server/site-icons.ts), so no
// favicon service hears which sites an agent signs in to. Until it's in, and
// for a site with none, its initial on a colour that's always the same for
// that site.
//
// A brand's icon is only for the brand's own addresses. One that puts another
// site's address in front of its own ("paypal.com.sign-in.shop") shows the
// initial of the name it's really under, and isn't asked for an icon, which
// would be the other site's.

const BRANDS = new Map(Object.entries(SITES).flatMap(([brand, sites]) => sites.map((site) => [site, brand] as const)))

/** A host by its name alone: no port, nor the dot one may end in. */
const bare = (host: string) => host.toLowerCase().replace(/\.?(?::\d+)?$/, '')

/** The brand whose site this is: "app.notion.so" → "notion", and nothing for "notion.so.sign-in.shop". */
export function brandOf(host: string) {
  const labels = bare(host).split('.')
  return labels.map((_, i) => BRANDS.get(labels.slice(i).join('.'))).find(Boolean)
}

/** What anyone reads as the end of a whole address, with more to come. */
const ENDED = /[^.]\.(?:(?:com|net|org|gov|edu)\.|(?:com|gov)-)$/
/** No more to come after all, or only a country ("amazon.com.au"). */
const DONE = /^(?:[a-z]{2})?\.?(?::\d+)?$/

/**
 * Where a look-alike really is, behind the address it borrows: "sign-in.shop"
 * for "paypal.com.sign-in.shop", "parcel.info" for "usps.com-parcel.info".
 * Nothing for an honest one.
 */
export function siteBehind(host: string) {
  const site = host.toLowerCase().replace(/^www\./, '')
  return [...site.matchAll(/[.-]/g)]
    .map(({ index }) => index + 1)
    .filter((at) => ENDED.test(site.slice(0, at)) || brandOf(site.slice(0, at - 1)))
    .map((at) => site.slice(at))
    .findLast((rest) => !DONE.test(rest))
}

/** The part of an address that names the site: "github.com" → "github". */
function nameOf(host: string) {
  const labels = bare(siteBehind(host) ?? host).split('.')
  return labels.find((label) => label !== 'www' && label !== 'm') ?? labels[0]
}

/** Tells one site from another: a brand's by the brand, any other by its name and a dot, which no brand has. */
export const siteKey = (host: string) => brandOf(host) ?? `${nameOf(host)}.`

/** How much of an address's end always shows: most sites' whole name. */
const END = 20

/**
 * A site's address. What comes before its own name is quieter ("www.paypal.com."
 * of "www.paypal.com.sign-in.shop"), and in a line that's short of room it goes
 * first: cut to what fits, then left out. A name too long by itself is cut in
 * its middle, as its end says whose site it is.
 */
export function SiteAddress({
  host,
  own = siteBehind(host),
  whole,
}: {
  host: string
  /** The site's own name, at the address's end, where it's known: only a look-alike's is told from its address. */
  own?: string
  /** All of it, among words that run over as many lines as they take. Its name keeps to one where it can. */
  whole?: boolean
}) {
  if (!own) return host
  const before = host.slice(0, host.length - own.length)
  if (whole)
    return (
      <>
        <span className="text-ink-3">{before}</span>
        <span className="inline-block max-w-full">{own}</span>
      </>
    )
  return (
    // The name is placed first, from the right. With no room beside it, the rest falls to a second line, out of sight.
    <span className="inline-flex h-[1lh] max-w-full flex-row-reverse flex-wrap justify-end overflow-hidden">
      <span className="order-2 max-w-max flex-[1_1_2em] truncate text-ink-3">{before}</span>
      <span className="order-1 flex max-w-full flex-none">
        {own.length > END && <span className="truncate">{own.slice(0, -END)}</span>}
        <span className="flex-none">{own.slice(-END)}</span>
      </span>
    </span>
  )
}

export function SiteIcon({
  host,
  own,
  size = 28,
  ask = true,
}: {
  host?: string
  /** The site's own name, as `SiteAddress` takes it, for a look-alike's initial. */
  own?: string
  size?: number
  /** False for an address still being typed: its initial, and no site asked about one that isn't finished. */
  ask?: boolean
}) {
  if (!host) return <IconChip icon={PasswordsIcon} size={size} radius={Math.round(size * 0.2237)} />
  const brand = brandOf(host)
  if (brand) return <AppIcon name={brand} size={size} />
  if (!ask || siteBehind(host)) return <InitialIcon name={nameOf(own ?? host)} size={size} />
  return <OwnIcon host={host} size={size} />
}

type Look = {
  /** The icon, its clear margin trimmed off. */
  src: string
  /** A tile already, like a Home Screen icon, so it fills the square; else a mark set on a plate. */
  full: boolean
  /** What's under it: a tile's own colour, else white, or Murmur's ink under a white mark. */
  plate: string
}

// Each site's icon as it shows, for as long as the app is open: undefined
// until it's in, null for a site with none.
const looks = new Map<string, Look | null>()
const asking = new Set<string>()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

function lookUp(host: string) {
  if (looks.has(host) || asking.has(host)) return
  asking.add(host)
  const src = `/murmur/site-icon?host=${encodeURIComponent(host)}`
  const img = new Image()
  const settle = (look: Look | null) => {
    asking.delete(host)
    looks.set(host, look)
    for (const listener of listeners) listener()
  }
  img.onload = () => settle(lookOf(img, src))
  img.onerror = () => settle(null)
  img.src = src
}

/**
 * How an icon shows. Its clear margin comes off, so every site's sits at one
 * size. Solid just inside where a rounded square's corners curve, it's a tile
 * already (GitHub's, Amazon's) and fills the square, or, too small to fill one
 * without blurring, sits in the middle of a square of its own colour. Else (a
 * round logo, a lone mark on clear) it sits on white, or on Murmur's ink when
 * the mark is white itself. Null when nothing's drawn.
 */
function lookOf(img: HTMLImageElement, src: string): Look | null {
  const scale = Math.min(1, 256 / Math.max(img.naturalWidth, img.naturalHeight))
  const [w, h] = [Math.round(img.naturalWidth * scale), Math.round(img.naturalHeight * scale)]
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx || !w || !h) return null
  ctx.drawImage(img, 0, 0, w, h)
  const { data } = ctx.getImageData(0, 0, w, h)
  const at = (x: number, y: number) => (y * w + x) * 4

  // What's drawn: its box, and how much of it is white.
  const box = { left: w, top: h, right: -1, bottom: -1 }
  let inked = 0
  let white = 0
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = at(x, y)
      if (data[i + 3] < 24) continue
      box.left = Math.min(box.left, x)
      box.top = Math.min(box.top, y)
      box.right = Math.max(box.right, x)
      box.bottom = Math.max(box.bottom, y)
      inked++
      if (data[i] > 225 && data[i + 1] > 225 && data[i + 2] > 225) white++
    }
  if (!inked) return null
  const { left, top } = box
  const [bw, bh] = [box.right - left + 1, box.bottom - top + 1]
  const inset = [0.12, 0.88].flatMap((fy) =>
    [0.12, 0.88].map((fx) => at(left + Math.round(fx * (bw - 1)), top + Math.round(fy * (bh - 1)))),
  )
  const solid = Math.abs(bw - bh) <= Math.max(bw, bh) * 0.06 && inset.every((i) => data[i + 3] > 230)
  const full = solid && Math.max(bw, bh) / scale >= 32

  // Trimmed, at the icon's own resolution, on a square.
  let trimmed = src
  if (bw < w || bh < h) {
    const side = Math.max(bw, bh) / scale
    const out = document.createElement('canvas')
    out.width = out.height = Math.round(side)
    const [cw, ch] = [bw / scale, bh / scale]
    out.getContext('2d')?.drawImage(img, left / scale, top / scale, cw, ch, (side - cw) / 2, (side - ch) / 2, cw, ch)
    trimmed = out.toDataURL('image/png')
  }
  const [r, g, b] = data.slice(inset[0], inset[0] + 3)
  const plate = solid ? `rgb(${r} ${g} ${b})` : white / inked > 0.85 ? '#1d1626' : '#fff'
  return { src: trimmed, full, plate }
}

function OwnIcon({ host, size }: { host: string; size: number }) {
  const look = useSyncExternalStore(
    subscribe,
    () => looks.get(host),
    () => undefined,
  )
  const reduce = useReducedMotion()
  useEffect(() => lookUp(host), [host])
  return (
    <span aria-hidden className="relative block flex-none" style={{ width: size, height: size }}>
      <InitialIcon name={nameOf(host)} size={size} />
      {/* Already in, it's simply there; arriving, it fades in over the initial. */}
      <AnimatePresence initial={false}>
        {look && (
          <motion.span
            initial={{ opacity: 0, scale: reduce ? 1 : 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.26, ease: [0.16, 1, 0.3, 1] }}
            className="absolute inset-0 grid place-items-center overflow-hidden shadow-[inset_0_0_0_0.5px_var(--line-strong)] select-none"
            style={{ borderRadius: size * 0.2237, background: look.plate }}
          >
            <img
              src={look.src}
              alt=""
              draggable={false}
              decoding="async"
              className="block object-contain"
              style={look.full ? { width: size, height: size } : { width: size * 0.62, height: size * 0.62 }}
            />
            {/* The light from above and the hairline lie over it, as over the icons Murmur draws. */}
            <span className="absolute inset-0 rounded-[inherit] bg-[linear-gradient(180deg,rgb(255_255_255/0.14),transparent_55%)] [box-shadow:inherit]" />
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  )
}
