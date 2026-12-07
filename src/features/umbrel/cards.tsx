// What an agent found or did on its Umbrel, shown rather than told, in
// umbrelOS's own pictures (icons.tsx): the photos a search turned up as a
// mosaic you can swipe through, files as Files shows them with why each
// matched, a folder as its icons, an album it made as a fan of its photos, the
// apps as a home screen, an app filling in as it installs, the Umbrel's health,
// an update. The same cards sit in the chat under the step that found them and
// on a call's stage, where photos get a view of their own (talk/stage-photos).
// Pictures come through Murmur's server, which asks umbrelOS for them with the
// agent's own key (server/umbrel.ts).
//
// Where there's somewhere to go, a card opens it in umbrelOS: the search in
// Photos or Files, a photo itself, a folder, an album, the App Store's page.

import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { ArrowRight, ArrowUpRight, CalendarDays, Camera, Check, Heart, Images, MapPin, Play, SearchX, Shapes, TriangleAlert, User } from 'lucide-react'
import { cn } from '@/lib/cn'
import { linkOut } from '@/lib/device'
import { firstHermes, HERMES_PARAM, hermesOf, profileOf } from '@/hermes/instance'
import { useMediaContext } from '@/features/media/context'
import { fileUrl } from '@/features/media/files'
import { Lightbox } from '@/features/media/lightbox'
import { useServer } from '@/state/connection'
import { umbrelLinkOrigin, useHermesOnUmbrel, useOtherUmbrels, UMBREL_SERVER } from '@/state/umbrel-mcp'
import {
  appName,
  count,
  filedTitle,
  folderName,
  folderOf,
  searchTitle,
  sentence,
  tidiedWords,
  type Album,
  type AppHit,
  type FileChange,
  type FileHit,
  type Filter,
  type Find,
  type Person,
  type Photo,
  type PhotoChange,
  type Reading,
  type Update,
  type Vitals,
} from './finds'
import { AppIcon, DevicePicture, FileIcon, Glyph, looksLikeFolder, type GlyphName } from './icons'
import '@/features/media/media.css'
import './cards.css'

type Link = ReturnType<typeof linkOut>
type UmbrelUrl = (path: string) => Link

/** The agent a card is from (`FindCard`), for what's inside it. */
const CardAgent = createContext<string | undefined>(undefined)

/**
 * Where a card's links go: umbrelOS (its Photos, Files and App Store) on the
 * Umbrel the agent found it on, the one its own Hermes runs on or another it
 * was connected to (`umbrelLinkOrigin`). Undefined when there's nowhere to go.
 */
export function useUmbrelLink(server: string, agent?: string): UmbrelUrl | undefined {
  const mine = useContext(CardAgent)
  const chat = useMediaContext().profile
  const who = agent ?? mine ?? chat
  const hermes = who ? hermesOf(who) : firstHermes()
  const onUmbrel = useHermesOnUmbrel(hermes).data
  const hermesUrl = useServer(hermes)?.url
  const other = useOtherUmbrels(server !== UMBREL_SERVER, hermes).data?.find((u) => u.name === server)
  const origin = umbrelLinkOrigin({ server, onUmbrel: !!onUmbrel, hermesUrl, other })
  return origin ? (path: string) => linkOut(`${origin}${path}`) : undefined
}

/** umbrelOS's pages, by address (umbrel: packages/ui/src/features/{photos,files}). */
export const umbrelPage = {
  photos: (query?: string) => `/photos${query ? `?${new URLSearchParams({ q: query })}` : ''}`,
  /** One photo, open; a video at the moment that matched. */
  photo: (photo: Photo, query?: string) =>
    `/photos?${new URLSearchParams({
      ...(query && { q: query }),
      dialog: 'photos-item',
      'photos-item-id': photo.id,
      ...(photo.at != null && { 'photos-item-t': String(Math.round(photo.at * 1000)) }),
    })}`,
  album: (id: string) => `/photos/albums/${encodeURIComponent(id)}`,
  person: (id: string) => `/photos/people/${encodeURIComponent(id)}`,
  folder: (path: string) => `/files${path.split('/').map(encodeURIComponent).join('/')}`,
  search: (query: string) => `/files/Search?${new URLSearchParams({ q: query })}`,
  app: (id: string) => `/app-store/${encodeURIComponent(id)}`,
  usage: '/?dialog=live-usage',
  settings: '/settings',
}

function pictureUrl(params: Record<string, string>, server: string, agent?: string) {
  const q = new URLSearchParams({ agent: agent ? profileOf(agent) : 'default', server, ...params, v: __MURMUR_VERSION__ })
  // (An image carries no header: the agent's Hermes goes in the address, unless it's the first.)
  const hermes = agent ? hermesOf(agent) : firstHermes()
  if (hermes && hermes !== firstHermes()) q.set(HERMES_PARAM, hermes)
  return `/murmur/umbrel/photo?${q}`
}

export function photoSrc(photo: Photo, server: string, agent?: string) {
  // One the agent looked at is already on Hermes, full size.
  if (photo.media) return fileUrl({ path: photo.media, profile: agent })
  return pictureUrl({ id: photo.id }, server, agent)
}

/** Cards for what was found (finds.ts `gather`, or a turn's share of them from `placeFinds`). */
export function Finds({ finds, agent }: { finds: Find[]; agent?: string }) {
  if (!finds.length) return null
  return (
    <div className="flex flex-col gap-3">
      {finds.map((f) => (
        <FindCard key={f.key} find={f} agent={agent} />
      ))}
    </div>
  )
}

/** One card. One still waiting on its result shows what it's waiting for. */
export function FindCard({ find, agent }: { find: Find; agent?: string }) {
  const profile = useMediaContext().profile
  const who = agent ?? profile
  return (
    <CardAgent.Provider value={who}>
      <Card find={find} agent={who} />
    </CardAgent.Provider>
  )
}

function Card({ find, agent: who }: { find: Find; agent?: string }) {
  switch (find.kind) {
    case 'photos':
      return <PhotosCard find={find} agent={who} />
    case 'folder':
      return <FolderCard find={find} />
    case 'filed':
      return <FiledCard changes={find.changes} server={find.server} />
    case 'albums':
      return <AlbumsCard albums={find.albums} server={find.server} agent={who} pending={find.pending} />
    case 'people':
      return <PeopleCard people={find.people} server={find.server} pending={find.pending} />
    case 'tidied':
      return <TidiedCard change={find.change} server={find.server} agent={who} />
    case 'apps':
      if (!find.apps.length && find.pending)
        return (
          <section className="umb-card">
            <Head glyph={find.store ? 'app-store' : 'apps'} title={find.store ? 'App Store' : 'Apps'} busy />
            <Rows />
          </section>
        )
      return find.store ? <StoreCard apps={find.apps} server={find.server} /> : <AppsCard apps={find.apps} />
    case 'app':
      return <AppCard app={find.app} server={find.server} />
    case 'vitals':
      return <VitalsCard vitals={find.vitals} server={find.server} pending={find.pending} />
    case 'update':
      return <UpdateCard update={find.update} server={find.server} pending={find.pending} />
    case 'restart':
      return (
        <section className="umb-card umb-one">
          <Glyph name="settings" size={44} />
          <div className="min-w-0 flex-1">
            <h3 className="umb-title">Restarting</h3>
            <p className="umb-meta text-shimmer">Everything on it pauses until it’s back</p>
          </div>
        </section>
      )
  }
}

/** Sizes the way umbrelOS writes them: 812 GB of 2 TB. */
function bytes(n: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  let i = 0
  while (n >= 1000 && i < units.length - 1) (n /= 1000), i++
  return `${n < 10 && i > 0 ? n.toFixed(1).replace(/\.0$/, '') : Math.round(n)} ${units[i]}`
}

const clock = (s: number) => {
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(Math.floor(s % 60)).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

const shortDate = (when: number | string | Date) => {
  const d = new Date(when)
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return d.toLocaleDateString(undefined, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })
}

/** The round button a card opens its place in umbrelOS with. */
function Open({ to, label }: { to: Link; label: string }) {
  return (
    <a className="umb-open pressable" {...to} aria-label={label} title={label}>
      <ArrowUpRight size={16} strokeWidth={2.2} aria-hidden />
    </a>
  )
}

type HeadProps = {
  /** The umbrelOS app it comes from. */
  glyph?: GlyphName
  /** Something of its own in the glyph's place: the Umbrel's picture. */
  lead?: ReactNode
  title: string
  meta?: ReactNode
  /** Still looking: the line under the title says so, shimmering, until the result comes. */
  busy?: boolean
  open?: { to: Link; label: string }
}

function Head({ glyph, lead, title, meta, busy, open }: HeadProps) {
  return (
    <header className="umb-head">
      {lead ?? (glyph && <Glyph name={glyph} />)}
      <div className="min-w-0 flex-1">
        <h3 className="umb-title">{title}</h3>
        {busy ? <p className="umb-meta text-shimmer">{meta ? <>{meta} · Looking…</> : 'Looking…'}</p> : meta && <p className="umb-meta">{meta}</p>}
      </div>
      {open && !busy && <Open {...open} />}
    </header>
  )
}

/** Rows shaped like what's coming. */
function Rows() {
  return (
    <div className="umb-coming" aria-hidden>
      {[0, 1, 2].map((i) => (
        <span key={i} style={{ animationDelay: `${i * 0.12}s` }}>
          <i className="media-skeleton" />
          <b className="media-skeleton" />
        </span>
      ))}
    </div>
  )
}

// ── Photos ──────────────────────────────────────────────────────────────────

/** When a photo was taken, in words. */
export function taken(photo?: Photo) {
  const when = photo?.takenAt ? new Date(photo.takenAt.slice(0, 19)) : undefined
  if (!when || Number.isNaN(+when)) return {}
  return {
    date: when.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' }),
    time: when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }),
  }
}

/** From when to when a run of photos was taken: "Mar 14 – Aug 2", or the one day. */
function span(photos: Photo[]) {
  const days = photos.flatMap((p) => (p.takenAt ? [p.takenAt.slice(0, 10)] : [])).sort()
  if (!days.length) return undefined
  const [first, last] = [days[0], days[days.length - 1]]
  return first === last ? shortDate(`${first}T12:00`) : `${shortDate(`${first}T12:00`)} – ${shortDate(`${last}T12:00`)}`
}

const FILTER_ICONS: Record<string, typeof User> = { person: User, place: MapPin, date: CalendarDays, kind: Shapes, subKind: Shapes }

/** What umbrelOS read out of the search: who, where, when, what kind. */
function Chips({ filters }: { filters: Filter[] }) {
  return (
    <ul className="umb-chips">
      {filters.map((f, i) => {
        const Icon = FILTER_ICONS[f.type ?? '']
        return (
          <li key={`${f.label}${i}`} className="umb-chip">
            {Icon && <Icon size={12} strokeWidth={2.2} aria-hidden />}
            {f.label}
          </li>
        )
      })}
    </ul>
  )
}

/** How far umbrelOS has got reading the library, where that's why a search may have missed something. */
function ReadingNote({ reading }: { reading: Reading }) {
  const percent = reading.percent ?? 0
  return (
    <p className="umb-note">
      {reading.percent != null && (
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
          <circle cx="8" cy="8" r="6" className="umb-note-track" />
          <circle cx="8" cy="8" r="6" className="umb-note-fill" pathLength={100} strokeDasharray={`${percent} 100`} />
        </svg>
      )}
      {reading.names
        ? 'Searched by name only'
        : reading.off
          ? `Only ${percent}% of your files have been read, so there may be more`
          : `Still reading your files (${percent}%), so there may be more`}
    </p>
  )
}

/** A small label over part of a card that goes somewhere of its own (a search that found photos and files). */
function Part({ glyph, label, to }: { glyph: GlyphName; label: string; to?: Link }) {
  const body = (
    <>
      <Glyph name={glyph} size={18} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {to && <ArrowUpRight size={14} strokeWidth={2.2} aria-hidden />}
    </>
  )
  return to ? (
    <a className="umb-part pressable" {...to} title={`Open in ${glyph === 'photos' ? 'Photos' : 'Files'}`}>
      {body}
    </a>
  ) : (
    <div className="umb-part">{body}</div>
  )
}

/** How many of a card's photos its mosaic shows: a hero and two beside it, six once there are enough. */
const mosaicOf = (n: number) => (n >= 6 ? 6 : n)

function PhotosCard({ find, agent }: { find: Extract<Find, { kind: 'photos' }>; agent?: string }) {
  const umbrelUrl = useUmbrelLink(find.server)
  // The one it looked at leads: it's the one it's talking about.
  const photos = useMemo(
    () => [...find.photos].sort((a, b) => Number(find.looked.includes(b.id)) - Number(find.looked.includes(a.id))),
    [find.photos, find.looked],
  )
  const { files, query } = find
  const mixed = photos.length > 0 && files.length > 0
  // A search's count is of everything it found; photos alone are all of it when there are no files.
  const total = Math.max(mixed ? 0 : (find.total ?? 0), photos.length)
  const moreFiles = Math.max(0, (photos.length ? 0 : (find.total ?? 0)) - files.length)
  const title = query ? searchTitle(query, find.filters) : (find.title ?? 'Photos')
  const one = photos.length === 1 && !files.length ? photos[0] : undefined
  // Found nothing: says so plainly, where it looked.
  if (!find.pending && !photos.length && !files.length)
    return (
      <section className="umb-card umb-one">
        <span aria-hidden className="umb-none">
          <SearchX size={20} strokeWidth={1.8} />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="umb-title">{title}</h3>
          <p className="umb-meta">{find.reading?.names ? 'No file with that name' : 'Nothing in your photos or files'}</p>
        </div>
      </section>
    )
  const photosLink = umbrelUrl && photos.length ? umbrelUrl(query ? umbrelPage.photos(query) : (find.link ?? umbrelPage.photos())) : undefined
  const filesLink = umbrelUrl && files.length && query ? umbrelUrl(umbrelPage.search(query)) : undefined
  // One photo, opened: when it was taken says more than "1 photo".
  const { date, time } = taken(one)
  const meta = one
    ? [query ? date : time, one.about?.camera].filter(Boolean).join(' · ') || undefined
    : [
        photos.length ? count(total, 'photo') : '',
        files.length ? count(files.length + moreFiles, 'file') : '',
        !query && photos.length > 1 ? span(photos) : '',
      ]
        .filter(Boolean)
        .join(' · ')
  return (
    <section className="umb-card">
      <Head
        glyph={mixed || (query && !photos.length && !files.length) ? 'search' : photos.length || !files.length ? 'photos' : 'files'}
        title={one && !query && date ? date : title}
        meta={meta}
        busy={find.pending}
        open={
          mixed
            ? undefined
            : photosLink
              ? { to: one && umbrelUrl ? umbrelUrl(umbrelPage.photo(one, query)) : photosLink, label: 'Open in Photos' }
              : filesLink && { to: filesLink, label: 'Open in Files' }
        }
      />
      {find.filters.length > 0 && <Chips filters={find.filters} />}
      {/* The shape of what's coming, while it looks. */}
      {!photos.length && !files.length && find.pending && (
        <div className="umb-mosaic" data-count={3} aria-hidden>
          {[0, 1, 2].map((i) => (
            <span key={i} className="umb-tile media-skeleton" style={{ animationDelay: `${i * 0.12}s` }} />
          ))}
        </div>
      )}
      {mixed && <Part glyph="photos" label="Photos" to={photosLink} />}
      {photos.length > 0 && (
        <Mosaic photos={photos} total={total} server={find.server} agent={agent} query={query} umbrelUrl={umbrelUrl} hearts={find.title !== 'Favorites'} />
      )}
      {one?.about && <About photo={one} said={find.filters.map((f) => f.label)} />}
      {mixed && <Part glyph="files" label="Files" to={filesLink} />}
      {files.length > 0 && <Files files={files} server={find.server} more={moreFiles} moreLink={filesLink} />}
      {find.reading && <ReadingNote reading={find.reading} />}
    </section>
  )
}

type MosaicProps = { photos: Photo[]; total: number; server: string; agent?: string; query?: string; umbrelUrl?: UmbrelUrl; hearts?: boolean }

/** The photos, the first large; a tap opens one full screen, to swipe on through the rest. */
function Mosaic({ photos, total, server, agent, query, umbrelUrl, hearts = true }: MosaicProps) {
  const shown = mosaicOf(photos.length)
  const [open, setOpen] = useState<number>()
  const tiles = useRef(new Map<number, HTMLElement>())
  const album = useMemo(
    () => photos.map((p) => ({ src: photoSrc(p, server, agent), name: taken(p).date ?? (p.video ? 'Video' : 'Photo') })),
    [photos, server, agent],
  )
  const origin = open != null ? (tiles.current.get(open) ?? tiles.current.get(shown - 1)) : undefined
  return (
    <div className="umb-mosaic" data-count={shown}>
      {photos.slice(0, shown).map((p, i) => (
        <Tile
          key={p.id}
          ref={(el) => void (el ? tiles.current.set(i, el) : tiles.current.delete(i))}
          photo={hearts ? p : { ...p, favorite: false }}
          src={album[i].src}
          index={i}
          more={i === shown - 1 && total > shown ? total - shown : 0}
          // A video plays where it lives, at the moment that matched; a photo opens right here.
          plays={p.video && umbrelUrl ? umbrelUrl(umbrelPage.photo(p, query)) : undefined}
          onOpen={() => setOpen(i)}
        />
      ))}
      {open != null && origin && (
        <Lightbox
          src={album[open].src}
          alt={album[open].name}
          name={album[open].name}
          origin={origin}
          radius={4}
          album={album}
          start={open}
          total={total}
          thumbnail={(i) => tiles.current.get(i)}
          openIn={umbrelUrl && ((i) => ({ label: 'Open in Photos', ...umbrelUrl(umbrelPage.photo(photos[i], query)) }))}
          onClose={() => setOpen(undefined)}
        />
      )}
    </div>
  )
}

type TileProps = { ref: (el: HTMLElement | null) => void; photo: Photo; src: string; index: number; more: number; plays?: Link; onOpen: () => void }

function Tile({ ref, photo, src, index, more, plays, onOpen }: TileProps) {
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const reduce = useReducedMotion()
  const label = `${photo.video ? 'Video' : 'Photo'}${taken(photo).date ? `, ${taken(photo).date}` : ''}${more ? `, and ${more} more` : ''}`
  const length = photo.at ?? photo.duration
  const inside = (
    <>
      {!failed && (
        <img src={src} alt="" decoding="async" draggable={false} data-loaded={loaded || undefined} onLoad={() => setLoaded(true)} onError={() => setFailed(true)} />
      )}
      {(photo.video || photo.at != null) && !more && (
        <span className="umb-badge">
          <Play size={9} strokeWidth={0} fill="currentColor" aria-hidden />
          {length != null ? clock(length) : null}
        </span>
      )}
      {photo.favorite && !more && <Heart className="umb-heart" size={13} strokeWidth={0} fill="currentColor" aria-hidden />}
      {more > 0 && <span className="umb-more">+{more.toLocaleString()}</span>}
    </>
  )
  const motionProps = {
    className: cn('umb-tile', !loaded && !failed && 'media-skeleton'),
    'aria-label': label,
    initial: reduce ? false : { opacity: 0, scale: 0.96 },
    animate: { opacity: 1, scale: 1 },
    transition: { type: 'spring', duration: 0.5, bounce: 0.1, delay: Math.min(index, 6) * 0.045 },
  } as const
  return plays ? (
    <motion.a ref={ref} {...motionProps} {...plays} title="Play in Photos">
      {inside}
    </motion.a>
  ) : (
    <motion.button ref={ref} type="button" {...motionProps} onClick={() => loaded && onOpen()}>
      {inside}
    </motion.button>
  )
}

/** What umbrelOS knows about a photo the agent opened: who's in it, its albums, what took it. */
function About({ photo, said = [] }: { photo: Photo; said?: string[] }) {
  // (What the search's own filters say above isn't said again under the photo.)
  const fresh = (names: string[]) => names.filter((name) => !said.includes(name))
  const about = photo.about && { ...photo.about, people: fresh(photo.about.people), albums: fresh(photo.about.albums) }
  if (!about) return null
  const facts = [about.width && about.height ? `${about.width.toLocaleString()} × ${about.height.toLocaleString()}` : '', about.size ? bytes(about.size) : '']
    .filter(Boolean)
    .join(' · ')
  if (!about.people.length && !about.albums.length && !facts) return null
  return (
    <div className="umb-about">
      {(about.people.length > 0 || about.albums.length > 0) && (
        <ul className="umb-chips">
          {about.people.map((name) => (
            <li key={`p${name}`} className="umb-chip">
              <User size={12} strokeWidth={2.2} aria-hidden />
              {name}
            </li>
          ))}
          {about.albums.map((name) => (
            <li key={`a${name}`} className="umb-chip">
              <Images size={12} strokeWidth={2.2} aria-hidden />
              {name}
            </li>
          ))}
        </ul>
      )}
      {facts && (
        <p className="umb-facts">
          <Camera size={12} strokeWidth={2} aria-hidden />
          {[about.name, facts].filter(Boolean).join(' · ')}
        </p>
      )}
    </div>
  )
}

/** A picture for something only its photos can show: an album's cover, by asking for its newest photo. */
function Cover({ src, className }: { src: string; className?: string }) {
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  return (
    <span className={cn('umb-cover', !loaded && !failed && 'media-skeleton', className)} data-empty={failed || undefined}>
      {failed ? (
        <Images size={20} strokeWidth={1.7} aria-hidden />
      ) : (
        <img src={src} alt="" decoding="async" draggable={false} data-loaded={loaded || undefined} onLoad={() => setLoaded(true)} onError={() => setFailed(true)} />
      )}
    </span>
  )
}

function AlbumsCard({ albums, server, agent, pending }: { albums: Album[]; server: string; agent?: string; pending?: boolean }) {
  const umbrelUrl = useUmbrelLink(server)
  const reduce = useReducedMotion()
  if (!albums.length)
    return (
      <section className="umb-card">
        <Head glyph="photos" title="Albums" busy={pending} />
        <Rows />
      </section>
    )
  return (
    <section className="umb-card">
      <Head glyph="photos" title="Albums" meta={count(albums.length, 'album')} busy={pending} open={umbrelUrl && { to: umbrelUrl('/photos/albums'), label: 'Open in Photos' }} />
      <ul className="umb-albums">
        {albums.slice(0, 6).map((album, i) => {
          const body = (
            <>
              <span className="umb-album-stack">
                <Cover src={pictureUrl({ album: album.id }, server, agent)} />
              </span>
              <span className="umb-label">{album.name}</span>
              {album.count != null && <span className="umb-sub">{count(album.count, 'photo')}</span>}
            </>
          )
          return (
            <motion.li
              key={album.id}
              initial={reduce ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ type: 'spring', duration: 0.5, bounce: 0.1, delay: Math.min(i, 6) * 0.05 }}
            >
              {umbrelUrl ? (
                <a className="umb-album pressable" {...umbrelUrl(umbrelPage.album(album.id))} title={`Open ${album.name} in Photos`}>
                  {body}
                </a>
              ) : (
                <div className="umb-album">{body}</div>
              )}
            </motion.li>
          )
        })}
      </ul>
      {albums.length > 6 && <p className="umb-foot">{count(albums.length - 6, 'more album')}</p>}
    </section>
  )
}

/** A colour of their own for each person, the same every time. */
const hueOf = (id: string) => ([...id].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261) >>> 0) % 360

function PeopleCard({ people, server, pending }: { people: Person[]; server: string; pending?: boolean }) {
  const umbrelUrl = useUmbrelLink(server)
  const reduce = useReducedMotion()
  const named = people.filter((p) => p.name)
  const unnamed = people.length - named.length
  if (!people.length)
    return (
      <section className="umb-card">
        <Head glyph="photos" title="People" busy={pending} />
        <Rows />
      </section>
    )
  return (
    <section className="umb-card">
      <Head
        glyph="photos"
        title="People"
        meta={[named.length ? count(named.length, 'person', 'people') : '', unnamed ? `${unnamed} not named yet` : ''].filter(Boolean).join(' · ')}
        busy={pending}
        open={umbrelUrl && { to: umbrelUrl('/photos/people'), label: 'Open in Photos' }}
      />
      {named.length > 0 && (
        <ul className="umb-people">
          {named.slice(0, 8).map((person, i) => {
            const body = (
              <>
                <span className="umb-face" style={{ ['--face' as string]: hueOf(person.id) }} aria-hidden>
                  {person.name!.charAt(0).toUpperCase()}
                </span>
                <span className="umb-label">{person.name}</span>
                {person.count != null && <span className="umb-sub">{count(person.count, 'photo')}</span>}
              </>
            )
            return (
              <motion.li
                key={person.id}
                initial={reduce ? false : { opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ type: 'spring', duration: 0.45, bounce: 0.2, delay: Math.min(i, 8) * 0.04 }}
              >
                {umbrelUrl ? (
                  <a className="umb-person pressable" {...umbrelUrl(umbrelPage.person(person.id))} title={`Open ${person.name} in Photos`}>
                    {body}
                  </a>
                ) : (
                  <div className="umb-person">{body}</div>
                )}
              </motion.li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

/** A few photos, fanned: what was just put in an album, made a favourite, or deleted. */
function Fan({ ids, server, agent, faded }: { ids: string[]; server: string; agent?: string; faded?: boolean }) {
  const reduce = useReducedMotion()
  const shown = ids.slice(0, 3)
  const tilt = shown.length === 1 ? [0] : shown.length === 2 ? [-7, 6] : [-10, 0, 9]
  const shift = shown.length === 1 ? [0] : shown.length === 2 ? [-7, 7] : [-12, 0, 12]
  return (
    <span className="umb-fan" data-faded={faded || undefined} aria-hidden>
      {shown.map((id, i) => (
        <motion.span
          key={id}
          style={{ zIndex: i === 1 || shown.length < 3 ? 2 : 1 }}
          initial={reduce ? false : { rotate: 0, x: 0, scale: 0.85, opacity: 0 }}
          animate={{ rotate: tilt[i], x: shift[i], scale: 1, opacity: 1 }}
          transition={{ type: 'spring', duration: 0.6, bounce: 0.3, delay: 0.05 + i * 0.05 }}
        >
          <Cover src={pictureUrl({ id }, server, agent)} />
        </motion.span>
      ))}
    </span>
  )
}

function TidiedCard({ change, server, agent }: { change: PhotoChange; server: string; agent?: string }) {
  const umbrelUrl = useUmbrelLink(server)
  const { title, meta } = tidiedWords(change)
  const to =
    change.did === 'deleted'
      ? '/photos/deleted'
      : change.did === 'favorite' || change.did === 'unfavorite'
        ? '/photos/favorites'
        : change.album?.id
          ? umbrelPage.album(change.album.id)
          : '/photos'
  return (
    <section className="umb-card umb-one">
      {change.ids.length ? <Fan ids={change.ids} server={server} agent={agent} faded={change.did === 'deleted'} /> : <Glyph name="photos" size={44} />}
      <div className="min-w-0 flex-1">
        <h3 className="umb-title">{title}</h3>
        <p className="umb-meta">{meta}</p>
      </div>
      {umbrelUrl && <Open to={umbrelUrl(to)} label="Open in Photos" />}
    </section>
  )
}

// ── Files ───────────────────────────────────────────────────────────────────

const SHOWN_FILES = 4

/** Why a file matched, where its name alone doesn't say: what's written in it, said in it, or how it looks. */
function why(f: FileHit) {
  const at = f.at != null ? clock(f.at) : undefined
  if (f.match === 'speech') return at ? `Says it at ${at}` : 'Says it'
  if (f.match === 'text') return f.page ? `Mentions it on page ${f.page}` : 'Mentions it'
  if (f.match === 'visual') return 'Looks like it'
  return [f.page ? `Page ${f.page}` : undefined, at ? `At ${at}` : undefined].filter(Boolean).join(' · ') || undefined
}

function Files({ files, server, more = 0, moreLink }: { files: FileHit[]; server: string; more?: number; moreLink?: Link }) {
  const umbrelUrl = useUmbrelLink(server)
  const reduce = useReducedMotion()
  const rest = files.length - SHOWN_FILES + more
  return (
    <ul className="umb-rows">
      {files.slice(0, SHOWN_FILES).map((f, i) => {
        const folder = folderOf(f.path)
        const where = [folderName(folder), f.modified ? shortDate(f.modified) : undefined, !f.folder && f.size != null ? bytes(f.size) : undefined]
          .filter(Boolean)
          .join(' · ')
        const reason = why(f)
        const body = (
          <>
            <FileIcon name={f.name} type={f.type} folder={f.folder} path={f.path} />
            <span className="min-w-0 flex-1">
              <span className="umb-name">{f.name}</span>
              {f.snippet && (f.match === 'text' || f.match === 'speech') ? (
                <span className="umb-snippet">{f.match === 'speech' ? `“${f.snippet}”` : f.snippet}</span>
              ) : (
                <span className="umb-where">{where}</span>
              )}
              {reason && <span className="umb-why">{reason}</span>}
            </span>
          </>
        )
        // Where it lives, in Files: the folder opens with the file in it.
        return (
          <motion.li
            key={f.path}
            initial={reduce ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: 'spring', duration: 0.45, bounce: 0, delay: Math.min(i, 6) * 0.04 }}
          >
            {umbrelUrl ? (
              <a className="umb-row pressable" {...umbrelUrl(umbrelPage.folder(f.folder ? f.path : folder))} title={f.folder ? `Open ${f.name} in Files` : `Show in Files: ${f.path}`}>
                {body}
              </a>
            ) : (
              <div className="umb-row" title={f.path}>
                {body}
              </div>
            )}
          </motion.li>
        )
      })}
      {rest > 0 && (
        <li>
          {moreLink ? (
            <a className="umb-rest pressable" {...moreLink}>
              {count(rest, 'more file')}
              <ArrowUpRight size={13} strokeWidth={2.2} aria-hidden />
            </a>
          ) : (
            <span className="umb-rest">{count(rest, 'more file')}</span>
          )}
        </li>
      )}
    </ul>
  )
}

const SHOWN_ITEMS = 8

/** A folder, the way Files shows one: what's in it, as icons. */
function FolderCard({ find }: { find: Extract<Find, { kind: 'folder' }> }) {
  const umbrelUrl = useUmbrelLink(find.server)
  const reduce = useReducedMotion()
  const { files } = find
  const total = Math.max(find.total ?? 0, files.length)
  // Folders first, as Files lists them.
  const sorted = useMemo(() => [...files].sort((a, b) => Number(!!b.folder) - Number(!!a.folder)), [files])
  const shown = total > SHOWN_ITEMS ? SHOWN_ITEMS - 1 : sorted.length
  const open = umbrelUrl && { to: umbrelUrl(umbrelPage.folder(find.path)), label: 'Open in Files' }
  return (
    <section className="umb-card">
      <Head glyph="files" title={folderName(find.path)} meta={files.length ? count(total, 'item') : find.pending ? undefined : 'Empty'} busy={find.pending} open={open || undefined} />
      {files.length ? (
        <ul className="umb-items">
          {sorted.slice(0, shown).map((f, i) => {
            const body = (
              <>
                <FileIcon name={f.name} type={f.type} folder={f.folder} path={f.path} size={48} />
                <span className="umb-label" data-lines="2">
                  {f.name}
                </span>
              </>
            )
            return (
              <motion.li
                key={f.path}
                initial={reduce ? false : { opacity: 0, y: 6, scale: 0.94 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ type: 'spring', duration: 0.45, bounce: 0.15, delay: Math.min(i, 8) * 0.03 }}
              >
                {umbrelUrl ? (
                  <a className="umb-item pressable" {...umbrelUrl(umbrelPage.folder(f.folder ? f.path : find.path))} title={f.folder ? `Open ${f.name} in Files` : `Show in Files: ${f.path}`}>
                    {body}
                  </a>
                ) : (
                  <div className="umb-item" title={f.path}>
                    {body}
                  </div>
                )}
              </motion.li>
            )
          })}
          {total > shown && (
            <li>
              {open ? (
                <a className="umb-item umb-item-more pressable" {...open.to} title="Open in Files">
                  <span>+{(total - shown).toLocaleString()}</span>
                </a>
              ) : (
                <div className="umb-item umb-item-more">
                  <span>+{(total - shown).toLocaleString()}</span>
                </div>
              )}
            </li>
          )}
        </ul>
      ) : (
        find.pending && (
          <ul className="umb-items" aria-hidden>
            {[0, 1, 2, 3].map((i) => (
              <li key={i} className="umb-item umb-item-coming" style={{ animationDelay: `${i * 0.1}s` }}>
                <i className="media-skeleton" />
                <b className="media-skeleton" />
              </li>
            ))}
          </ul>
        )
      )}
    </section>
  )
}

/** What was done to one file, under its name: where it went, or what it was called. */
function filedLine(c: FileChange) {
  const to = folderName(folderOf(c.path))
  const from = c.from ? folderName(folderOf(c.from)) : undefined
  switch (c.did) {
    case 'moved':
      return { did: 'Moved', from, to }
    case 'copied':
      return { did: 'Copied', from, to }
    case 'trashed':
      return { did: 'Moved to Trash', from: undefined, to: undefined }
    case 'renamed':
      return { did: c.from ? `Was ${folderName(c.from)}` : 'Renamed', from: undefined, to: undefined }
    case 'made':
      return { did: `New folder in ${to}`, from: undefined, to: undefined }
  }
}

/** A file or folder the agent moved, copied, renamed, made or threw away, where it is now. */
function FiledCard({ changes, server }: { changes: FileChange[]; server: string }) {
  const umbrelUrl = useUmbrelLink(server)
  // Several put in one place from one place: the head says it once, and the rows are just names.
  const [first] = changes
  const origin = first.from ? folderOf(first.from) : undefined
  const together = changes.length > 1 && changes.every((c) => c.did === first.did && folderOf(c.path) === folderOf(first.path))
  const sameOrigin = together && !!origin && changes.every((c) => c.from && folderOf(c.from) === origin)
  const row = (c: FileChange, alone: boolean) => {
    // Its name where it is now; in the Trash, the name it had.
    const name = folderName(c.did === 'trashed' && c.from ? c.from : c.path)
    const line = filedLine(c)
    const from = c.from ? folderName(folderOf(c.from)) : undefined
    // What the head hasn't said already: nothing, or just where this one came from.
    const said = together && (c.did === 'moved' || c.did === 'copied' || c.did === 'trashed')
    const to = umbrelUrl?.(umbrelPage.folder(c.did === 'trashed' ? '/Trash' : c.did === 'made' ? c.path : folderOf(c.path)))
    const body = (
      <>
        <span className="umb-filed-icon" data-gone={c.did === 'trashed' || undefined}>
          <FileIcon name={name} folder={c.did === 'made' || looksLikeFolder(name)} path={c.path} size={alone ? 44 : 40} />
        </span>
        <span className="min-w-0 flex-1">
          <span className={alone ? 'umb-title' : 'umb-name'}>{name}</span>
          {said ? (
            !sameOrigin && from && <span className="umb-where">From {from}</span>
          ) : (
            <span className={cn('umb-where', 'umb-route')}>
              {line.did}
              {line.from && line.to && line.from !== line.to ? (
                <>
                  <span aria-hidden>·</span>
                  {line.from}
                  <ArrowRight size={12} strokeWidth={2.2} aria-label="to" />
                  {line.to}
                </>
              ) : (
                line.to && ` to ${line.to}`
              )}
            </span>
          )}
        </span>
      </>
    )
    return { body, to }
  }
  if (changes.length === 1) {
    const { body, to } = row(changes[0], true)
    return (
      <section className="umb-card umb-one">
        {body}
        {to && <Open to={to} label="Show in Files" />}
      </section>
    )
  }
  return (
    <section className="umb-card">
      <Head
        glyph="files"
        title={filedTitle(changes)}
        meta={sameOrigin ? `From ${folderName(origin!)}` : together ? undefined : count(changes.length, 'file')}
        open={together && umbrelUrl ? { to: umbrelUrl(umbrelPage.folder(first.did === 'trashed' ? '/Trash' : folderOf(first.path))), label: 'Open in Files' } : undefined}
      />
      <ul className="umb-rows">
        {changes.slice(0, 6).map((c) => {
          const { body, to } = row(c, false)
          return (
            <li key={c.path}>
              {to ? (
                <a className="umb-row pressable" {...to} title="Show in Files">
                  {body}
                </a>
              ) : (
                <div className="umb-row">{body}</div>
              )}
            </li>
          )
        })}
        {changes.length > 6 && (
          <li>
            <span className="umb-rest">{count(changes.length - 6, 'more')}</span>
          </li>
        )}
      </ul>
    </section>
  )
}

// ── Apps ────────────────────────────────────────────────────────────────────

const RUNNING = new Set(['ready', 'running'])

function AppsCard({ apps }: { apps: AppHit[] }) {
  const reduce = useReducedMotion()
  const running = apps.filter((a) => RUNNING.has(a.state ?? '')).length
  const updates = apps.filter((a) => a.update).length
  const meta = [`${running} running`, updates ? count(updates, 'update') : ''].filter(Boolean).join(' · ')
  return (
    <section className="umb-card">
      <Head glyph="apps" title={count(apps.length, 'app')} meta={meta} />
      <ul className="umb-apps">
        {apps.map((a, i) => (
          <motion.li
            key={a.id}
            initial={reduce ? false : { opacity: 0, y: 6, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ type: 'spring', duration: 0.45, bounce: 0.2, delay: Math.min(i, 10) * 0.03 }}
            className="umb-app"
          >
            <span className="relative">
              <AppIcon id={a.id} name={a.name} dim={!RUNNING.has(a.state ?? 'ready')} />
              {a.update && <span className="umb-update" title="Update available" />}
            </span>
            <span className="umb-label" data-lines="2">
              {a.name ?? appName(a.id)}
            </span>
            {!RUNNING.has(a.state ?? 'ready') && <span className="umb-sub">{stateLabel(a)}</span>}
          </motion.li>
        ))}
      </ul>
    </section>
  )
}

function StoreCard({ apps, server }: { apps: AppHit[]; server: string }) {
  const umbrelUrl = useUmbrelLink(server)
  const reduce = useReducedMotion()
  return (
    <section className="umb-card">
      <Head glyph="app-store" title="App Store" meta={count(apps.length, 'app')} />
      <ul className="umb-rows">
        {apps.slice(0, 5).map((a, i) => {
          const body = (
            <>
              <AppIcon id={a.id} name={a.name} size={44} />
              <span className="min-w-0 flex-1">
                <span className="umb-name">{a.name ?? appName(a.id)}</span>
                {a.tagline && <span className="umb-where">{a.tagline}</span>}
              </span>
              {a.installed && (
                <span className="umb-pill">
                  <Check size={11} strokeWidth={3} aria-hidden />
                  Installed
                </span>
              )}
            </>
          )
          return (
            <motion.li
              key={a.id}
              initial={reduce ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ type: 'spring', duration: 0.45, bounce: 0, delay: Math.min(i, 6) * 0.04 }}
            >
              {umbrelUrl ? (
                <a className="umb-row pressable" {...umbrelUrl(umbrelPage.app(a.id))} title={`Open ${a.name ?? appName(a.id)} in the App Store`}>
                  {body}
                </a>
              ) : (
                <div className="umb-row">{body}</div>
              )}
            </motion.li>
          )
        })}
      </ul>
      {apps.length > 5 && <p className="umb-foot">{count(apps.length - 5, 'more app')}</p>}
    </section>
  )
}

const BUSY: Record<string, string> = {
  installing: 'Installing',
  starting: 'Starting',
  stopping: 'Stopping',
  restarting: 'Restarting',
  updating: 'Updating',
  uninstalling: 'Removing',
}

function stateLabel(a: AppHit) {
  const s = a.state ?? ''
  if (RUNNING.has(s)) return 'Running'
  if (s === 'stopped') return 'Stopped'
  if (s === 'not-installed') return 'Not installed'
  if (s === 'removed') return 'Removed'
  return BUSY[s] ?? (s ? sentence(s.replace(/-/g, ' ')) : '')
}

/** What umbrelOS measures as it goes: a download. Starting or removing an app has no percentage. */
const MEASURED = new Set(['installing', 'updating'])

/** One app, kept up to date as the agent installs, starts or checks on it. */
function AppCard({ app, server }: { app: AppHit; server: string }) {
  const umbrelUrl = useUmbrelLink(server)
  const busy = !!BUSY[app.state ?? '']
  const ready = RUNNING.has(app.state ?? '')
  const measured = busy && MEASURED.has(app.state ?? '')
  const progress = measured && app.progress != null ? Math.max(0, Math.min(100, app.progress)) : undefined
  const usage = ready ? app.usage : undefined
  const name = app.name ?? appName(app.id)
  // In the store, not on the Umbrel yet: what it is, and what installing it takes.
  const shelf = !busy && !ready && app.state !== 'removed' && app.state !== 'stopped' && (app.installed === false || app.state === 'not-installed' || app.description)
  const facts = [app.installSize ? bytes(app.installSize) : '', app.category ? sentence(app.category) : ''].filter(Boolean).join(' · ')
  return (
    <section className="umb-card umb-app-card">
      <div className="umb-one">
        <span className="umb-app-lead" data-busy={busy || undefined}>
          <AppIcon id={app.id} name={name} size={56} dim={(!ready && !busy && !shelf) || busy} />
          {busy &&
            (progress != null ? (
              // The way a phone shows an app arriving: a dial filling over its icon.
              <svg className="umb-dial" viewBox="0 0 36 36" role="progressbar" aria-valuenow={Math.round(progress)} aria-valuemin={0} aria-valuemax={100}>
                <circle cx="18" cy="18" r="12" className="umb-dial-track" />
                <motion.circle
                  cx="18"
                  cy="18"
                  r="12"
                  className="umb-dial-fill"
                  pathLength={100}
                  strokeDasharray="100"
                  initial={false}
                  animate={{ strokeDashoffset: 100 - Math.max(3, progress) }}
                  transition={{ type: 'spring', duration: 0.9, bounce: 0 }}
                />
              </svg>
            ) : (
              // Going, with no way to say how far: it turns.
              <svg className="umb-dial umb-dial-turning" viewBox="0 0 36 36" role="progressbar" aria-label={stateLabel(app)}>
                <circle cx="18" cy="18" r="12" className="umb-dial-track" />
                <circle cx="18" cy="18" r="12" className="umb-dial-fill" pathLength={100} strokeDasharray="28 100" />
              </svg>
            ))}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="umb-title umb-title-lg">{name}</h3>
          <p className={cn('umb-meta', busy && 'text-shimmer')}>
            {busy
              ? `${stateLabel(app)}${progress != null ? ` · ${Math.round(progress)}%` : ''}`
              : app.state === 'removed'
                ? 'Removed'
                : ((ready && usage ? 'Running' : app.tagline) ?? stateLabel(app))}
          </p>
        </div>
        {ready && app.url ? (
          <a className="umb-go pressable" {...linkOut(app.url)}>
            Open
          </a>
        ) : (
          shelf && umbrelUrl && <Open to={umbrelUrl(umbrelPage.app(app.id))} label="Open in the App Store" />
        )}
      </div>
      {usage && (usage.cpu != null || usage.memory != null || usage.disk != null) && (
        <dl className="umb-stats">
          {usage.cpu != null && (
            <div>
              <dt>Processor</dt>
              <dd>{usage.cpu < 10 ? usage.cpu.toFixed(1).replace(/\.0$/, '') : Math.round(usage.cpu)}%</dd>
            </div>
          )}
          {usage.memory != null && (
            <div>
              <dt>Memory</dt>
              <dd>{bytes(usage.memory)}</dd>
            </div>
          )}
          {usage.disk != null && (
            <div>
              <dt>Storage</dt>
              <dd>{bytes(usage.disk)}</dd>
            </div>
          )}
        </dl>
      )}
      {shelf && app.description && <p className="umb-blurb">{app.description}</p>}
      {shelf && facts && <p className="umb-facts">{facts}</p>}
    </section>
  )
}

// ── The Umbrel itself ───────────────────────────────────────────────────────

function VitalsCard({ vitals, server, pending }: { vitals: Vitals; server: string; pending?: boolean }) {
  const umbrelUrl = useUmbrelLink(server)
  const reduce = useReducedMotion()
  const rings = [
    vitals.storage && { label: 'Storage', value: vitals.storage.used / vitals.storage.size, detail: `${bytes(vitals.storage.used)} of ${bytes(vitals.storage.size)}` },
    vitals.memory && { label: 'Memory', value: vitals.memory.used / vitals.memory.size, detail: `${bytes(vitals.memory.used)} of ${bytes(vitals.memory.size)}` },
    vitals.cpu != null && {
      label: 'Processor',
      value: vitals.cpu / 100,
      detail: vitals.temperature != null ? `${Math.round(vitals.temperature)}°C` : `${Math.round(vitals.cpu)}%`,
      warm: !!vitals.heat,
    },
  ].filter((r): r is { label: string; value: number; detail: string; warm?: boolean } => !!r)
  // Checking: the rings are there, empty, until the numbers come.
  const shown = rings.length || !pending ? rings : ['Storage', 'Memory', 'Processor'].map((label) => ({ label, value: 0, detail: '' }))
  const most = Math.max(...(vitals.apps ?? []).map((a) => a.memory ?? 0), 1)
  return (
    <section className="umb-card">
      <Head
        lead={<DevicePicture model={vitals.model} device={vitals.device} />}
        title={vitals.device ?? 'Your Umbrel'}
        meta={vitals.version}
        busy={pending}
        open={umbrelUrl && rings.length ? { to: umbrelUrl(umbrelPage.usage), label: 'Open Live Usage' } : undefined}
      />
      {shown.length > 0 && (
        <div className="umb-rings">
          {shown.map((r, i) => (
            <Ring key={r.label} {...r} index={i} />
          ))}
        </div>
      )}
      {(vitals.degraded || vitals.heat) && (
        <p className="umb-warning">
          <TriangleAlert size={14} strokeWidth={2.2} aria-hidden />
          {vitals.degraded ? 'A drive needs looking at' : 'Running hot'}
        </p>
      )}
      {vitals.apps && vitals.apps.length > 0 && (
        <ul className="umb-busiest" aria-label="Using the most memory">
          {vitals.apps.map((a, i) => (
            <li key={a.id}>
              <AppIcon id={a.id} size={24} />
              <span className="min-w-0 flex-1 truncate">{appName(a.id)}</span>
              <span className="umb-bar" aria-hidden>
                <motion.i
                  initial={reduce ? false : { scaleX: 0 }}
                  animate={{ scaleX: (a.memory ?? 0) / most }}
                  transition={{ type: 'spring', duration: 0.9, bounce: 0, delay: 0.25 + i * 0.06 }}
                />
              </span>
              <span className="umb-amount">{bytes(a.memory ?? 0)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function Ring({ label, value, detail, warm, index }: { label: string; value: number; detail: string; warm?: boolean; index: number }) {
  const reduce = useReducedMotion()
  const v = Math.max(0, Math.min(1, value))
  return (
    <figure className="umb-ring" data-high={v > 0.85 || warm || undefined}>
      <svg viewBox="0 0 64 64" width="64" height="64" aria-hidden>
        <circle cx="32" cy="32" r="26" className="umb-ring-track" />
        <motion.circle
          cx="32"
          cy="32"
          r="26"
          className="umb-ring-fill"
          pathLength={100}
          strokeDasharray="100"
          initial={reduce ? false : { strokeDashoffset: 100 }}
          animate={{ strokeDashoffset: 100 * (1 - v) }}
          transition={{ type: 'spring', duration: 1.1, bounce: 0, delay: 0.1 + index * 0.08 }}
        />
      </svg>
      <span className="umb-ring-value">{detail ? `${Math.round(v * 100)}%` : ''}</span>
      <figcaption>
        <span className="block text-footnote font-medium text-ink">{label}</span>
        <span className="block text-caption text-ink-3 tabular-nums">{detail || ' '}</span>
      </figcaption>
    </figure>
  )
}

/** An umbrelOS update: what's new in it, how far along it is, or that there's none. */
function UpdateCard({ update, server, pending }: { update: Update; server: string; pending?: boolean }) {
  const umbrelUrl = useUmbrelLink(server)
  const progress = update.installing && update.progress != null ? Math.max(0, Math.min(100, update.progress)) : undefined
  const name = update.name || (update.version ? `umbrelOS ${update.version}` : 'umbrelOS')
  const notes = (update.notes ?? '')
    .split('\n')
    .map((line) => line.replace(/^[\s*•–-]+|#+\s*/g, '').trim())
    .filter(Boolean)
  const meta = update.failed
    ? 'The update didn’t finish'
    : update.installing
      ? `${update.step ?? 'Updating'}${progress != null ? ` · ${Math.round(progress)}%` : ''}`
      : update.available
        ? 'Update available'
        : update.available === false
          ? 'Up to date'
          : undefined
  return (
    <section className="umb-card">
      <Head
        glyph="settings"
        title={update.available === false && !update.installing ? 'umbrelOS' : name}
        meta={
          update.installing && !update.failed ? (
            <span className="text-shimmer">{meta}</span>
          ) : update.available === false && !update.failed ? (
            <span className="umb-ok">
              <Check size={12} strokeWidth={3} aria-hidden />
              {meta}
            </span>
          ) : (
            meta
          )
        }
        busy={pending}
        open={umbrelUrl && update.available && !update.installing ? { to: umbrelUrl(umbrelPage.settings), label: 'Open Settings' } : undefined}
      />
      {update.installing && !update.failed && (
        <div className="umb-progress" data-sweep={progress == null || undefined} role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
          <motion.i initial={false} animate={progress != null ? { width: `${Math.max(3, progress)}%` } : undefined} transition={{ type: 'spring', duration: 0.9, bounce: 0 }} />
        </div>
      )}
      {update.available && !update.installing && notes.length > 0 && (
        <ul className="umb-notes">
          {notes.slice(0, 4).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
    </section>
  )
}
