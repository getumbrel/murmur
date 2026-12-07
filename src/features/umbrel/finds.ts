// What an agent found or did on its Umbrel, read out of umbrelOS's MCP tool
// results so Murmur can show it instead of the agent describing it: the photos
// and files a search turned up, an album it made, a file it moved, the apps it
// listed or installed, how the Umbrel is doing, an update. Each call gives a
// piece (`pieceOf`); a turn's pieces settle into what's worth showing
// (`gather`): the latest search, one card per app that keeps up with its
// install, the photos it looked at picked out in the grid.
//
// The shapes are umbrelOS's (packages/umbreld/source/modules/mcp/tools/*.ts),
// and they changed with umbrelOS 2.1, so a result is read by its shape:
//
//   2.1      search_files answers {files, totalFiles, filters, note}: photos and
//            files by what's in them, a photo named by `photoId`. The Photos
//            tools (list_photos, get_photo, albums, people) name it the same way.
//   2.0      search_files answers a bare list of files, found by name. No Photos.
//   preview  a `search` tool with {results, understood} and photos named by `id`,
//            which Murmur 0.8 to 0.15 read.
//
// Hermes hands each result over as {"result": "<the tool's text>"}, with any
// picture it returned cached and named on a MEDIA: line after the JSON.
//
// A call can also show what's coming (`pendingIn`): a search's card appears,
// titled and shimmering, the moment the agent starts looking.

/** What umbrelOS knows about one photo the agent opened. */
export type PhotoAbout = {
  name?: string
  path?: string
  camera?: string
  people: string[]
  albums: string[]
  width?: number
  height?: number
  size?: number
}

export type Photo = {
  id: string
  takenAt?: string
  video?: boolean
  /** Seconds into a video or recording where the match is. */
  at?: number
  /** How long a video is, in seconds. */
  duration?: number
  favorite?: boolean
  /** A copy of the picture Hermes already has (the agent looked at it). */
  media?: string
  about?: PhotoAbout
}

export type FileHit = {
  path: string
  name: string
  type?: string
  kind?: string
  size?: number
  modified?: number
  /** Why it matched: its name, words in it, words said in it, or how it looks. */
  match?: string
  snippet?: string
  page?: number
  at?: number
  folder?: boolean
}

export type AppHit = {
  id: string
  name?: string
  state?: string
  progress?: number
  version?: string
  tagline?: string
  description?: string
  category?: string
  /** What installing it downloads, in bytes. */
  installSize?: number
  update?: boolean
  installed?: boolean
  url?: string
  usage?: { cpu?: number; memory?: number; disk?: number }
}

export type Vitals = {
  cpu?: number
  memory?: { used: number; size: number }
  storage?: { used: number; size: number }
  temperature?: number
  /** umbrelOS's word on the temperature, when it isn't "normal". */
  heat?: string
  /** A drive in its storage needs looking at. */
  degraded?: boolean
  /** What's using the most memory. */
  apps?: { id: string; cpu?: number; memory?: number }[]
  device?: string
  /** Which Umbrel it is (umbrel-home, umbrel-pro, …), for its picture. */
  model?: string
  version?: string
}

/** What umbrelOS read out of a search as a filter: who, where, when, what kind. */
export type Filter = { type?: string; label: string }

/** How far umbrelOS has got reading the library, where a search says it isn't done. */
export type Reading = { percent?: number; names?: boolean; off?: boolean }

export type Album = { id: string; name: string; count?: number; from?: string; to?: string }
export type Person = { id: string; name?: string; count?: number }

/** Something done to a file or folder: where it is now, and where it was. */
export type FileChange = { did: 'moved' | 'copied' | 'renamed' | 'trashed' | 'made'; path: string; from?: string }

/** Something done to photos: an album made or added to, favourites, what it deleted. */
export type PhotoChange = {
  did: 'album' | 'added' | 'removed' | 'favorite' | 'unfavorite' | 'deleted' | 'restored'
  ids: string[]
  count: number
  album?: { id?: string; name?: string }
}

export type Update = {
  available?: boolean
  version?: string
  name?: string
  notes?: string
  installing?: boolean
  progress?: number
  step?: string
  failed?: boolean
}

/** Where a list of photos came from, when it wasn't a search. */
type Shelf = { title?: string; link?: string; albumId?: string; personId?: string }

/** What one call to an Umbrel tool turned up. */
export type Piece =
  | { kind: 'search'; query?: string; filters: Filter[]; photos: Photo[]; files: FileHit[]; total?: number; reading?: Reading }
  | ({ kind: 'photos'; photos: Photo[]; total?: number } & Shelf)
  | { kind: 'look'; photo: Photo }
  | { kind: 'folder'; path: string; files: FileHit[]; total?: number }
  | { kind: 'filed'; change: FileChange }
  | { kind: 'albums'; albums: Album[] }
  | { kind: 'people'; people: Person[] }
  | { kind: 'tidied'; change: PhotoChange }
  | { kind: 'apps'; apps: AppHit[]; store: boolean }
  | { kind: 'app'; app: AppHit }
  | { kind: 'vitals'; vitals: Vitals }
  | { kind: 'update'; update: Update }
  | { kind: 'restart' }

/**
 * A card's worth: what a turn found, settled. `server` is the agent's name for
 * its Umbrel. `pending` while a call that will fill it is still running.
 */
export type Find = { key: string; server: string; pending?: boolean } & (
  | ({
      kind: 'photos'
      query?: string
      filters: Filter[]
      photos: Photo[]
      files: FileHit[]
      /** How many there are in all, which can be more than came back. */
      total?: number
      looked: string[]
      reading?: Reading
    } & Shelf)
  | { kind: 'folder'; path: string; files: FileHit[]; total?: number }
  | { kind: 'filed'; changes: FileChange[] }
  | { kind: 'albums'; albums: Album[] }
  | { kind: 'people'; people: Person[] }
  | { kind: 'tidied'; change: PhotoChange }
  | { kind: 'apps'; apps: AppHit[]; store: boolean }
  | { kind: 'app'; app: AppHit }
  | { kind: 'vitals'; vitals: Vitals }
  | { kind: 'update'; update: Update }
  | { kind: 'restart' }
)

const MCP = /^mcp__(.+?)__(.+)$/
/**
 * Murmur connects agents to their Umbrel as "umbrel", and to other Umbrels as
 * "umbrel_office" and so on (umbrel-mcp.ts); an agent may have named it umbrelOS.
 */
const isUmbrel = (server: string) => /^umbrel(os)?(_[a-z0-9_]+)?$/i.test(server)

/** The server and tool an Umbrel call went to, or null for any other tool. */
export function umbrelTool(name: string): { server: string; tool: string } | null {
  const m = MCP.exec(name)
  return m && isUmbrel(m[1]) ? { server: m[1], tool: m[2] } : null
}

type Json = Record<string, unknown>
const obj = (v: unknown): Json | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : undefined)
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const PHOTO_ID = /^[a-f0-9]{64}$/
const photoIds = (v: unknown) => list(v).flatMap((id) => (typeof id === 'string' && PHOTO_ID.test(id) ? [id] : []))

/**
 * A stored result, as the model saw it: a server the agent asks before acting
 * on (umbrel-mcp.ts) has its results wrapped as untrusted data, around the
 * same {"result": …} the live event carries.
 */
const UNTRUSTED = /^<untrusted_tool_result\b[^>]*>[\s\S]*?\n\n(\{[\s\S]*?\})\s*<\/untrusted_tool_result>/

/**
 * A result that hands the model a picture to look at (get_photo with `image`)
 * is several parts: the tool's text first, then a note and the picture. Live
 * it's Hermes's `{_multimodal, text_summary, content}`; stored, each text part
 * is its own untrusted block.
 */
function textOf(raw: unknown): unknown {
  const parts = obj(raw)
  if (!parts?._multimodal) return raw
  return str(parts.text_summary) ?? list(parts.content).flatMap((p) => str(obj(p)?.text) ?? [])[0]
}

/** The tool's own text and any picture Hermes cached from it. */
export function unwrap(result: unknown): { value: unknown; media: string[] } | null {
  let raw: unknown = textOf(result)
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(UNTRUSTED.exec(raw.trim())?.[1] ?? raw)
    } catch {
      return null
    }
  }
  const text = str(obj(raw)?.result)
  if (!text) return null
  const media: string[] = []
  const json = text
    .split('\n')
    .filter((line) => {
      const m = /^MEDIA:(\S.*)$/.exec(line.trim())
      if (m) media.push(m[1].trim())
      return !m
    })
    .join('\n')
  try {
    return { value: JSON.parse(json), media }
  } catch {
    return null
  }
}

/** A photo, by `photoId` (umbrelOS 2.1) or `id` (the preview). */
function photoOf(v: unknown): Photo | null {
  const p = obj(v)
  const id = str(p?.photoId) ?? str(p?.id)
  if (!p || !id || !PHOTO_ID.test(id)) return null
  const duration = num(p.durationMs)
  return {
    id,
    takenAt: str(p.takenAt),
    video: p.kind === 'video' || undefined,
    ...(duration != null && { duration: duration / 1000 }),
    ...(p.favorite === true && { favorite: true }),
  }
}

/** When in a video or recording: `startMs` (2.1) or `startSeconds` (the preview). */
function momentOf(v: unknown) {
  const m = obj(v)
  const ms = num(m?.startMs)
  return ms != null ? ms / 1000 : num(m?.startSeconds)
}

function fileOf(v: unknown): FileHit | null {
  const f = obj(v)
  const path = str(f?.path)
  const name = str(f?.name) ?? path?.split('/').pop()
  if (!f || !path || !name) return null
  return {
    path,
    name,
    type: str(f.type),
    kind: str(f.kind),
    size: num(f.size),
    modified: num(f.modified),
    match: str(f.match),
    snippet: str(f.snippet),
    page: num(f.page),
    at: momentOf(f.moment),
    folder: f.type === 'directory' || undefined,
  }
}

function appOf(v: unknown): AppHit | null {
  const a = obj(v)
  const id = str(a?.id) ?? str(a?.appId)
  if (!a || !id) return null
  const usage = obj(a.usage)
  return {
    id,
    name: str(a.name),
    state: str(a.state),
    progress: num(a.progress),
    version: str(a.version),
    tagline: str(a.tagline),
    description: str(a.description),
    category: str(a.category),
    installSize: num(a.installSize),
    update: typeof a.updateAvailable === 'boolean' ? a.updateAvailable : undefined,
    installed: typeof a.installed === 'boolean' ? a.installed : undefined,
    url: str(a.url),
    usage: usage && { cpu: num(usage.cpu), memory: num(usage.memory), disk: num(usage.disk) },
  }
}

const OPERATION_STATE: Record<string, string> = {
  install: 'installing',
  start: 'starting',
  stop: 'stopping',
  restart: 'restarting',
  update: 'updating',
  uninstall: 'uninstalling',
}

/** What a search's `note` says about how far umbrelOS has read the library. */
function readingOf(note?: string): Reading | undefined {
  if (!note) return undefined
  const percent = /(\d{1,3})%/.exec(note)
  if (/only file names/i.test(note)) return { names: true }
  if (percent) return { percent: Math.min(100, Number(percent[1])), ...(/turned off/i.test(note) && { off: true }) }
  return undefined
}

/** Which photos a list_photos call asked for, as Photos names the place. */
function shelfOf(a?: Json): Shelf {
  if (a?.deleted === true) return { title: 'Deleted', link: '/photos/deleted' }
  const album = str(a?.albumId)
  if (album) return { albumId: album, link: `/photos/albums/${encodeURIComponent(album)}` }
  const people = list(a?.personIds)
  if (people.length === 1 && typeof people[0] === 'string') return { personId: people[0], link: `/photos/people/${encodeURIComponent(people[0])}` }
  if (a?.favorite === true) return { title: 'Favorites', link: '/photos/favorites' }
  if (a?.kind === 'video') return { title: 'Videos', link: '/photos/videos' }
  return { link: '/photos' }
}

/** A tool's arguments, which a call that's just started may still have as text. */
function argsOf(args: unknown) {
  if (typeof args !== 'string') return obj(args)
  try {
    return obj(JSON.parse(args))
  } catch {
    return undefined
  }
}

/** What a call to an Umbrel tool turned up, or null for anything Murmur doesn't show. */
export function pieceOf(name: string, args: unknown, result: unknown): Piece | null {
  const tool = umbrelTool(name)?.tool
  if (!tool) return null
  const out = unwrap(result)
  if (!out) return null
  const v = out.value
  const r = obj(v)
  const a = argsOf(args)
  switch (tool) {
    // umbrelOS 2.1: photos and files by what's in them. 2.0: files, by name, as a bare list.
    case 'search_files': {
      const query = str(a?.query)
      if (Array.isArray(v)) return { kind: 'search', query, filters: [], photos: [], files: v.flatMap((f) => fileOf(f) ?? []) }
      if (!r || !Array.isArray(r.files)) return null
      const photos: Photo[] = []
      const files: FileHit[] = []
      for (const hit of r.files) {
        const h = obj(hit)
        const id = str(h?.photoId)
        if (h && id && PHOTO_ID.test(id)) {
          const at = momentOf(h.moment)
          photos.push({ id, video: str(h.type)?.startsWith('video/') || undefined, ...(at != null && { at }) })
        } else {
          const file = fileOf(hit)
          if (file) files.push(file)
        }
      }
      const filters = list(r.filters).flatMap((f): Filter[] => {
        const label = str(obj(f)?.label)
        return label ? [{ type: str(obj(f)?.type), label }] : []
      })
      return { kind: 'search', query, filters, photos, files, total: num(r.totalFiles), reading: readingOf(str(r.note)) }
    }
    case 'search': {
      const photos: Photo[] = []
      const files: FileHit[] = []
      for (const hit of list(r?.results)) {
        const h = obj(hit)
        const photo = photoOf(obj(h?.photo))
        if (photo) {
          const at = momentOf(h?.moment)
          photos.push({ ...photo, video: h?.kind === 'video' || undefined, ...(at != null && { at }) })
        } else {
          const file = fileOf(h)
          if (file) files.push(file)
        }
      }
      const understood = obj(r?.understood)
      const filters = list(understood?.filters).flatMap((f): Filter[] => {
        const label = str(obj(f)?.label)
        return label ? [{ type: str(obj(f)?.type), label }] : []
      })
      // What the agent asked for reads better than what's left once umbrelOS took its filters out.
      const query = str(a?.query) ?? str(understood?.text)
      // Nothing found is worth showing too (`gather` keeps it out of the chat).
      return { kind: 'search', query, filters, photos, files }
    }
    case 'list_photos': {
      const photos = list(r?.photos ?? r?.items).flatMap((i) => photoOf(i) ?? [])
      return photos.length ? { kind: 'photos', photos, total: num(r?.totalPhotos) ?? num(r?.total), ...shelfOf(a) } : null
    }
    case 'get_photo': {
      const photo = photoOf(r)
      if (!photo || !r) return null
      const names = (v: unknown) => list(v).flatMap((x) => str(obj(x)?.name) ?? [])
      // umbrelOS 2.1 says what it knows about it; the preview said where its file is.
      const about: PhotoAbout = {
        name: str(r.name) ?? str(r.fileName),
        path: str(r.path),
        camera: str(r.camera),
        people: names(r.people),
        albums: names(r.albums),
        width: num(r.width),
        height: num(r.height),
        size: num(r.size),
      }
      return { kind: 'look', photo: { ...photo, media: out.media[0], about } }
    }
    case 'list_albums': {
      const albums = list(r?.albums).flatMap((x): Album[] => {
        const al = obj(x)
        const id = str(al?.albumId)
        const name = str(al?.name)
        return al && id && name ? [{ id, name, count: num(al.photos), from: str(al.takenFrom), to: str(al.takenTo) }] : []
      })
      return albums.length ? { kind: 'albums', albums } : null
    }
    case 'list_people': {
      const people = list(r?.people).flatMap((x): Person[] => {
        const p = obj(x)
        const id = str(p?.personId)
        return p && id ? [{ id, name: str(p.name), count: num(p.photos) }] : []
      })
      return people.length ? { kind: 'people', people } : null
    }
    case 'create_album': {
      const id = str(r?.albumId)
      const album = { id, name: str(r?.name) ?? str(a?.name) }
      const ids = photoIds(a?.photoIds)
      return id ? { kind: 'tidied', change: { did: 'album', ids, count: num(r?.photos) ?? ids.length, album } } : null
    }
    case 'add_photos_to_album':
    case 'remove_photos_from_album': {
      const count = num(r?.added) ?? num(r?.removed)
      const ids = photoIds(a?.photoIds)
      if (!count) return null
      return { kind: 'tidied', change: { did: tool === 'add_photos_to_album' ? 'added' : 'removed', ids, count, album: { id: str(a?.albumId) } } }
    }
    case 'set_photos_favorite': {
      const count = num(r?.changed)
      return count ? { kind: 'tidied', change: { did: a?.favorite === false ? 'unfavorite' : 'favorite', ids: photoIds(a?.photoIds), count } } : null
    }
    case 'trash_photos':
    case 'restore_photos': {
      const count = num(r?.moved) ?? num(r?.restored)
      return count ? { kind: 'tidied', change: { did: tool === 'trash_photos' ? 'deleted' : 'restored', ids: photoIds(a?.photoIds), count } } : null
    }
    case 'list_directory': {
      const files = list(r?.files).flatMap((f) => fileOf(f) ?? [])
      return files.length ? { kind: 'folder', path: str(r?.path) ?? str(a?.path) ?? '/', files, total: num(r?.totalFiles) } : null
    }
    case 'create_directory': {
      const path = str(r?.path)
      return path ? { kind: 'filed', change: { did: 'made', path } } : null
    }
    case 'copy':
    case 'move':
    case 'rename':
    case 'trash': {
      const path = str(r?.path)
      const did = ({ copy: 'copied', move: 'moved', rename: 'renamed', trash: 'trashed' } as const)[tool]
      return path ? { kind: 'filed', change: { did, path, from: str(a?.path) } } : null
    }
    case 'list_apps':
      return { kind: 'apps', apps: list(v).flatMap((x) => appOf(x) ?? []), store: false }
    case 'search_app_store': {
      const apps = list(v).flatMap((x) => appOf(x) ?? [])
      return apps.length ? { kind: 'apps', apps, store: true } : null
    }
    case 'get_app_details':
    case 'get_app_store_details':
    case 'get_app_status': {
      const app = appOf(r)
      return app ? { kind: 'app', app } : null
    }
    case 'install_app':
    case 'start_app':
    case 'stop_app':
    case 'restart_app':
    case 'update_app':
    case 'uninstall_app': {
      const id = str(r?.appId)
      const state = OPERATION_STATE[str(r?.operation) ?? '']
      return id && r?.accepted ? { kind: 'app', app: { id, state, progress: state === 'installing' ? 0 : undefined } } : null
    }
    case 'get_system_resources': {
      const cpu = obj(r?.cpu)
      const memory = obj(r?.memory)
      const storage = obj(r?.storage)
      const temperature = obj(r?.temperature)
      const pair = (o?: Json) => {
        const used = num(o?.totalUsed)
        const size = num(o?.size)
        return used != null && size ? { used, size } : undefined
      }
      // What each app is using, by memory: the three that use the most.
      const usage = new Map<string, { id: string; cpu?: number; memory?: number }>()
      for (const [what, apps] of [['memory', list(memory?.apps)], ['cpu', list(cpu?.apps)]] as const) {
        for (const x of apps) {
          const id = str(obj(x)?.id)
          const used = num(obj(x)?.used)
          if (id && used != null) usage.set(id, { ...usage.get(id), id, [what]: used })
        }
      }
      const apps = [...usage.values()].filter((u) => (u.memory ?? 0) > 0).sort((x, y) => (y.memory ?? 0) - (x.memory ?? 0))
      const heat = str(temperature?.warning)
      return {
        kind: 'vitals',
        vitals: {
          cpu: num(cpu?.totalUsed),
          memory: pair(memory),
          storage: pair(storage),
          temperature: num(temperature?.temperature),
          heat: heat && heat !== 'normal' ? heat : undefined,
          degraded: obj(r?.storageHealth)?.degraded === true || undefined,
          apps: apps.length ? apps.slice(0, 3) : undefined,
        },
      }
    }
    case 'get_system_info':
      return {
        kind: 'vitals',
        vitals: { device: str(r?.productName) ?? str(r?.device), model: str(r?.deviceId), version: str(r?.versionName) },
      }
    case 'check_os_update':
      if (typeof r?.available !== 'boolean') return null
      return { kind: 'update', update: { available: r.available, version: str(r.version), name: str(r.name), notes: str(r.releaseNotes) } }
    case 'install_os_update':
      return r?.accepted ? { kind: 'update', update: { installing: true, progress: 0 } } : null
    case 'get_os_update_status': {
      if (!r) return null
      const failed = !!r.error
      // Nothing running and nothing gone wrong: there's nothing to show of it.
      if (!r.running && !failed) return null
      return { kind: 'update', update: { installing: !failed, progress: num(r.progress), step: str(r.description), failed: failed || undefined } }
    }
    case 'restart_device':
      return r?.accepted ? { kind: 'restart' } : null
  }
  return null
}

/** What a step found on the Umbrel, kept on the step (ChatItem `found`), or what it's about to (`pending`). */
export type Found = { server: string; piece: Piece; pending?: boolean }

export function foundIn(name: string, args: unknown, result: unknown): Found | undefined {
  const tool = umbrelTool(name)
  const piece = tool && pieceOf(name, args, result)
  return piece ? { server: tool.server, piece } : undefined
}

/**
 * What a call that's just started will turn up, as far as its arguments say:
 * a search's query, the photo it's opening, the app it's installing. Its card
 * shows at once and fills in when the result comes.
 */
export function pendingIn(name: string, args: unknown): Found | undefined {
  const tool = umbrelTool(name)
  if (!tool) return undefined
  const a = argsOf(args)
  const piece = ((): Piece | null => {
    switch (tool.tool) {
      case 'search':
      case 'search_files':
        return { kind: 'search', query: str(a?.query), filters: [], photos: [], files: [] }
      case 'list_photos':
        return { kind: 'photos', photos: [], ...shelfOf(a) }
      case 'get_photo': {
        const id = str(a?.photoId) ?? str(a?.id)
        return id && PHOTO_ID.test(id) ? { kind: 'look', photo: { id } } : null
      }
      case 'list_albums':
        return { kind: 'albums', albums: [] }
      case 'list_people':
        return { kind: 'people', people: [] }
      case 'list_directory':
        return { kind: 'folder', path: str(a?.path) ?? '/', files: [] }
      case 'list_apps':
        return { kind: 'apps', apps: [], store: false }
      case 'search_app_store':
        return { kind: 'apps', apps: [], store: true }
      case 'install_app':
      case 'start_app':
      case 'stop_app':
      case 'restart_app':
      case 'update_app':
      case 'uninstall_app': {
        const id = str(a?.appId)
        const state = OPERATION_STATE[tool.tool.replace(/_app$/, '')]
        return id ? { kind: 'app', app: { id, state, progress: state === 'installing' ? 0 : undefined } } : null
      }
      case 'get_system_resources':
      case 'get_system_info':
        return { kind: 'vitals', vitals: {} }
      case 'check_os_update':
        return { kind: 'update', update: {} }
    }
    return null
  })()
  return piece ? { server: tool.server, piece, pending: true } : undefined
}

const defined = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>

/**
 * A turn's pieces, settled into cards: the newest search or photo list (with
 * what the agent looked at picked out in it), each folder, what it did to files
 * and to photos, one list of apps, one card per app that follows it as it
 * installs, one for the Umbrel's health and one for its update. Cards keep the
 * order they first appeared in.
 *
 * On a call (`live`) the cards also show what's still coming (pieces marked
 * `pending`) and a search that found nothing; the chat shows neither.
 */
export function gather(pieces: Found[], { live = false } = {}): Find[] {
  // (A Map keeps a key where it was first set: a newer card takes the older one's place in line.)
  const cards = new Map<string, Find>()
  const put = (find: Find) => cards.set(find.key, find)
  const looks: Photo[] = []
  for (const { server, piece, pending } of pieces) {
    if (pending && !live) continue
    switch (piece.kind) {
      case 'search':
      case 'photos': {
        const had = cards.get('photos')
        const found = piece.photos.length > 0 || (piece.kind === 'search' && piece.files.length > 0)
        const shown = had?.kind === 'photos' && (had.photos.length > 0 || had.files.length > 0)
        const query = piece.kind === 'search' ? piece.query : undefined
        // Another look, or a look that found nothing: what's on screen stays while it does.
        if (shown && (pending || !found)) {
          put({ ...had, pending: pending || undefined, ...(pending && query ? { query } : {}) })
          break
        }
        const search = piece.kind === 'search' ? piece : undefined
        put({
          key: 'photos',
          server,
          kind: 'photos',
          query,
          filters: search?.filters ?? [],
          photos: piece.photos,
          files: search?.files ?? [],
          total: piece.total,
          reading: search?.reading,
          looked: [],
          pending: pending || undefined,
          ...(piece.kind === 'photos' && defined({ title: piece.title, link: piece.link, albumId: piece.albumId, personId: piece.personId })),
        })
        break
      }
      case 'look':
        looks.push(piece.photo)
        if (!cards.has('photos')) put({ key: 'photos', server, kind: 'photos', filters: [], photos: [], files: [], looked: [] })
        break
      case 'folder': {
        const key = `folder:${piece.path}`
        const had = cards.get(key)
        put(
          pending && had
            ? { ...had, pending }
            : { key, server, kind: 'folder', path: piece.path, files: piece.files, total: piece.total, pending: pending || undefined },
        )
        break
      }
      case 'filed': {
        const had = cards.get('filed')
        const before = had?.kind === 'filed' ? had.changes.filter((c) => c.path !== piece.change.path) : []
        put({ key: 'filed', server, kind: 'filed', changes: [...before, piece.change] })
        break
      }
      case 'albums':
      case 'people': {
        const had = cards.get(piece.kind)
        if (pending && had) put({ ...had, pending })
        else if (piece.kind === 'albums') put({ key: 'albums', server, kind: 'albums', albums: piece.albums, pending: pending || undefined })
        else put({ key: 'people', server, kind: 'people', people: piece.people, pending: pending || undefined })
        break
      }
      case 'tidied': {
        // The same thing done again (more photos into one album) adds up in one card,
        // and photos put in an album it has just made are that album's.
        const { change } = piece
        const made = `tidied:album:${change.album?.id ?? ''}`
        const key = change.did === 'added' && cards.has(made) ? made : `tidied:${change.did}:${change.album?.id ?? ''}`
        const had = cards.get(key)
        const before = had?.kind === 'tidied' ? had.change : undefined
        put({
          key,
          server,
          kind: 'tidied',
          change: before ? { ...before, ids: [...new Set([...before.ids, ...change.ids])], count: before.count + change.count } : change,
        })
        break
      }
      case 'apps': {
        const key = piece.store ? 'store' : 'apps'
        const had = cards.get(key)
        put(pending && had ? { ...had, pending } : { key, server, kind: 'apps', apps: piece.apps, store: piece.store, pending: pending || undefined })
        // The installed apps, listed after it worked on one, say how that went: an app it was
        // removing that isn't there any more is gone, and one that is there is as listed.
        if (piece.store || pending) break
        for (const card of cards.values()) {
          if (card.kind !== 'app') continue
          const now = piece.apps.find((x) => x.id === card.app.id)
          if (now) put({ ...card, app: { ...card.app, ...defined(now) } })
          else if (card.app.state === 'uninstalling') put({ ...card, app: { ...card.app, state: 'removed', progress: undefined } })
        }
        break
      }
      case 'app': {
        const key = `app:${piece.app.id}`
        const had = cards.get(key)
        const before = had?.kind === 'app' ? had.app : undefined
        // Known from a list this turn: start from what it said.
        const listed = [...cards.values()].flatMap((c) => (c.kind === 'apps' ? c.apps : [])).find((x) => x.id === piece.app.id)
        // A check on an app that's already changing doesn't reset its progress.
        const next = pending && before ? { state: piece.app.state ?? before.state } : defined(piece.app)
        put({ key, server, kind: 'app', app: { ...listed, ...before, ...next, id: piece.app.id } })
        break
      }
      case 'vitals': {
        const had = cards.get('vitals')
        put({
          key: 'vitals',
          server,
          kind: 'vitals',
          vitals: { ...(had?.kind === 'vitals' ? had.vitals : {}), ...defined(piece.vitals) },
          pending: pending || undefined,
        })
        break
      }
      case 'update': {
        const had = cards.get('update')
        const before = had?.kind === 'update' ? had.update : {}
        put({ key: 'update', server, kind: 'update', update: { ...before, ...defined(piece.update) }, pending: pending || undefined })
        break
      }
      case 'restart':
        put({ key: 'restart', server, kind: 'restart' })
        break
    }
  }
  // What it looked at: picked out where the grid has it, added where it doesn't.
  const grid = cards.get('photos')
  if (grid?.kind === 'photos' && looks.length) {
    const photos = grid.photos.map((p) => {
      const seen = looks.find((l) => l.id === p.id)
      return seen ? { ...p, ...defined(seen), at: p.at } : p
    })
    const extra = looks.filter((l) => !photos.some((p) => p.id === l.id))
    cards.set('photos', { ...grid, photos: [...extra, ...photos], looked: [...new Set(looks.map((l) => l.id))] })
  }
  // An album or a person known only by id takes the name a list this turn gave it.
  const albums = cards.get('albums')
  const people = cards.get('people')
  const albumName = (id?: string) => (albums?.kind === 'albums' ? albums.albums.find((x) => x.id === id)?.name : undefined)
  for (const card of cards.values()) {
    if (card.kind === 'photos' && !card.title) {
      const title = albumName(card.albumId) ?? (people?.kind === 'people' ? people.people.find((p) => p.id === card.personId)?.name : undefined)
      if (title) cards.set(card.key, { ...card, title })
    }
    if (card.kind === 'tidied' && card.change.album && !card.change.album.name) {
      const name = albumName(card.change.album.id)
      if (name) cards.set(card.key, { ...card, change: { ...card.change, album: { ...card.change.album, name } } })
    }
  }
  const followed = new Set([...cards.values()].flatMap((c) => (c.kind === 'app' ? [c.app.id] : [])))
  return [...cards.values()].filter((c) => {
    if (c.kind === 'photos') return c.photos.length > 0 || c.files.length > 0 || live
    // The store's results, once the app it picked has its own card, say nothing more.
    if (c.kind === 'apps' && c.store) return !c.apps.every((x) => followed.has(x.id))
    // An update check that found none, off a call, is the agent's to say.
    if (c.kind === 'update') return live || c.update.available || c.update.installing || c.update.failed || !!c.update.version
    return true
  })
}

/**
 * Cards for a turn's runs of steps (a reply can stop for your OK and carry on
 * in a new run). Each card shows once, under the last run that changed it,
 * with everything the turn knew about it by then: an install that started
 * before you said OK finishes in the run after.
 */
export function placeFinds(runs: Found[][]): Find[][] {
  const sofar: Found[] = []
  const cards = runs.map((run) => {
    sofar.push(...run)
    return run.length ? gather(sofar) : []
  })
  const touched = runs.map((run) => new Set(gather(run).map((f) => f.key)))
  return cards.map((list, i) => list.filter((f) => touched[i].has(f.key) && !touched.slice(i + 1).some((later) => later.has(f.key))))
}

export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`

export const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

const NAMED = new Set(['person', 'place', 'album', 'source'])

/**
 * A search as a card's title: the words as they were asked, with the names
 * umbrelOS read in them spelled its way ("maya in maui" is "Maya in Maui").
 */
export function searchTitle(query: string, filters: Filter[] = []) {
  let title = query
  for (const { type, label } of filters) {
    if (!type || !NAMED.has(type)) continue
    const name = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    title = title.replace(new RegExp(`(?<![\\p{L}\\p{N}])${name}(?![\\p{L}\\p{N}])`, 'giu'), () => label)
  }
  return sentence(title)
}

/** "home-assistant" → "Home Assistant", for an app known only by its id. */
export const appName = (id: string) => id.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())

/** A folder's name, as Files shows it: "/Home" is Home, "/" is Files. */
export const folderName = (path: string) => path.split('/').filter(Boolean).pop() ?? 'Files'

/** The folder a file is in. */
export const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/'

/** What was done to files, in a few words: "Moved to Documents", "3 moved to Trash". */
export function filedTitle(changes: FileChange[]) {
  const [first] = changes
  const same = changes.every((c) => c.did === first.did && folderOf(c.path) === folderOf(first.path))
  if (!same) return count(changes.length, 'change')
  const n = changes.length === 1 ? '' : `${changes.length} `
  const to = folderName(folderOf(first.path))
  switch (first.did) {
    case 'moved':
      return sentence(`${n}moved to ${to}`)
    case 'copied':
      return sentence(`${n}copied to ${to}`)
    case 'trashed':
      return sentence(`${n}moved to Trash`)
    case 'renamed':
      return changes.length === 1 ? 'Renamed' : `${changes.length} renamed`
    case 'made':
      return changes.length === 1 ? 'New folder' : `${changes.length} new folders`
  }
}

/** What was done to photos: a title (the place they are now) and a line under it. */
export function tidiedWords({ did, count: n, album }: PhotoChange): { title: string; meta: string } {
  const photos = count(n, 'photo')
  switch (did) {
    case 'album':
      return { title: album?.name ?? 'New album', meta: n ? `New album · ${photos}` : 'New album' }
    case 'added':
      return { title: album?.name ?? 'Album', meta: `${photos} added` }
    case 'removed':
      return { title: album?.name ?? 'Album', meta: `${photos} taken out` }
    case 'favorite':
      return { title: 'Favorites', meta: `${photos} added` }
    case 'unfavorite':
      return { title: 'Favorites', meta: `${photos} taken out` }
    case 'deleted':
      return { title: 'Deleted', meta: `${photos} moved here` }
    case 'restored':
      return { title: 'Photos', meta: `${photos} put back` }
  }
}

/** A short name for a card, for the call's shelf. */
export function findLabel(find: Find) {
  switch (find.kind) {
    case 'photos':
      return find.photos.length
        ? count(Math.max(find.files.length ? 0 : (find.total ?? 0), find.photos.length), 'photo')
        : find.files.length
          ? count(find.files.length, 'file')
          : find.query
            ? searchTitle(find.query, find.filters)
            : (find.title ?? 'Photos')
    case 'folder':
      return folderName(find.path)
    case 'filed':
      return filedTitle(find.changes)
    case 'albums':
      return 'Albums'
    case 'people':
      return 'People'
    case 'tidied':
      return tidiedWords(find.change).title
    case 'apps':
      return find.store ? 'App Store' : 'Apps'
    case 'app':
      return find.app.name ?? appName(find.app.id)
    case 'vitals':
      return 'Your Umbrel'
    case 'update':
      return 'Update'
    case 'restart':
      return 'Restarting'
  }
}
