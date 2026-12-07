// A stand-in for umbrelOS's MCP server, for working on what Murmur shows of an
// agent's Umbrel (src/features/umbrel) without an Umbrel: a small household
// library of photos, files and apps, answered in the shapes umbrelOS answers in.
//
// Those shapes changed with umbrelOS 2.1, so it plays three of them:
//
//   2.1      search_files finds photos and files by what's in them ({files, filters,
//            totalFiles, …}), and the Photos tools name a photo by `photoId`
//            (umbrel: packages/umbreld/source/modules/mcp/tools/{search,photos}.ts).
//   2.0      search_files finds files by name and answers with a bare list; there
//            are no Photos tools.
//   preview  the search preview Murmur 0.8 to 0.15 read: a `search` tool with
//            {results, understood}, and photos named by `id`.
//
// Nothing here ships: the cards' gallery (umbrel.html) reads its answers
// directly, the contract suite reaches it through the fake model's server
// (test/contract/fake-model.ts), and dev/fake-umbrel.ts serves it to a real
// Hermes.

export type Era = '2.1' | '2.0' | 'preview'

export const FAKE_UMBREL_KEY = `umbrelmcp_${'c'.repeat(32)}_${'d'.repeat(64)}`

/** A Photos id, as umbrelOS makes them: 64 hex digits. */
export const photoId = (n: number) => n.toString(16).padStart(2, '0').repeat(32)

type LibraryPhoto = {
  n: number
  name: string
  takenAt: string
  about: string[]
  people?: string[]
  place?: string
  video?: { durationMs: number; saidAt?: number }
  favorite?: boolean
  album?: string
}

const DAY = 86_400_000
/** A fixed "now", so what the gallery shows doesn't drift from day to day. */
const NOW = Date.parse('2026-12-05T10:00:00Z')

export const FAKE_PHOTOS: LibraryPhoto[] = [
  { n: 1, name: 'IMG_4102.HEIC', takenAt: '2026-08-02T15:10:00.000Z', about: ['dog', 'beach', 'sea', 'biscuit', 'frisbee'], favorite: true, album: 'biscuit' },
  { n: 2, name: 'IMG_4107.HEIC', takenAt: '2026-03-14T17:51:00.000Z', about: ['beach', 'sea', 'sunset', 'maui'], place: 'Maui', people: ['Maya'], favorite: true, album: 'maui' },
  { n: 3, name: 'IMG_2291.HEIC', takenAt: '2024-11-09T09:12:00.000Z', about: ['dog', 'puppy', 'biscuit', 'asleep'], album: 'biscuit' },
  { n: 4, name: 'IMG_3688.HEIC', takenAt: '2025-07-16T12:30:00.000Z', about: ['mountain', 'hike', 'selfie'], place: 'Italy', people: ['Chad', 'Maya'] },
  { n: 5, name: 'IMG_3712.HEIC', takenAt: '2025-07-19T06:05:00.000Z', about: ['mountain', 'sunrise', 'snow', 'village'], place: 'Switzerland', favorite: true },
  { n: 6, name: 'IMG_3920.HEIC', takenAt: '2025-12-21T18:20:00.000Z', about: ['food', 'pasta', 'cooking', 'kitchen'] },
  { n: 7, name: 'IMG_4311.HEIC', takenAt: '2026-04-03T12:40:00.000Z', about: ['food', 'ramen', 'noodles', 'tokyo'], place: 'Tokyo', album: 'japan' },
  { n: 8, name: 'IMG_3402.HEIC', takenAt: '2025-06-21T20:45:00.000Z', about: ['city', 'night', 'bridge', 'skyline'], place: 'New York' },
  { n: 9, name: 'IMG_4410.HEIC', takenAt: '2026-10-18T16:25:00.000Z', about: ['receipt', 'hardware', 'paint'] },
  { n: 10, name: 'IMG_4188.HEIC', takenAt: '2026-05-30T19:48:00.000Z', about: ['sunset', 'sea', 'coast', 'beach', 'cliffs'], place: 'San Francisco' },
  { n: 11, name: 'IMG_4502.MOV', takenAt: '2026-11-14T18:00:00.000Z', about: ['birthday', 'cake', 'candles', 'family'], people: ['Ava'], video: { durationMs: 48_000, saidAt: 12_000 } },
  { n: 12, name: 'IMG_4340.HEIC', takenAt: '2026-04-06T10:02:00.000Z', about: ['gate', 'shrine', 'path', 'kyoto'], place: 'Kyoto', album: 'japan' },
  { n: 13, name: 'IMG_3391.HEIC', takenAt: '2025-06-02T11:02:00.000Z', about: ['city', 'tram', 'street', 'lisbon'], place: 'Lisbon' },
  { n: 14, name: 'IMG_2644.HEIC', takenAt: '2025-01-05T22:10:00.000Z', about: ['aurora', 'northern', 'lights', 'snow', 'night'], place: 'Iceland', favorite: true },
  { n: 15, name: 'IMG_4533.HEIC', takenAt: '2026-11-26T17:30:00.000Z', about: ['family', 'dinner', 'thanksgiving', 'turkey'], people: ['Maya', 'Chad', 'Ava'] },
  { n: 16, name: 'IMG_4190.HEIC', takenAt: '2026-05-31T19:55:00.000Z', about: ['bridge', 'sunset', 'fog'], place: 'San Francisco' },
]

const ALBUMS: { id: string; name: string }[] = [
  { id: 'japan', name: 'Japan 2026' },
  { id: 'biscuit', name: 'Biscuit' },
  { id: 'maui', name: 'Maui' },
]

/** The photo that stands for an album: its newest. */
export const fakeAlbumCover = (albumId: string) =>
  FAKE_PHOTOS.filter((p) => p.album === albumId).sort((a, b) => b.takenAt.localeCompare(a.takenAt))[0]?.n

const PEOPLE: { id: string; name?: string }[] = [
  { id: 'p-maya', name: 'Maya' },
  { id: 'p-chad', name: 'Chad' },
  { id: 'p-ava', name: 'Ava' },
  { id: 'p-unnamed' },
]

type LibraryFile = { path: string; type: string; size?: number; daysAgo: number; words?: string[]; page?: number; saidAt?: number }

const file = (path: string, type: string, size: number | undefined, daysAgo: number, words?: string[], more?: Partial<LibraryFile>): LibraryFile => ({
  path,
  type,
  size,
  daysAgo,
  words,
  ...more,
})

const FILES: LibraryFile[] = [
  file('/Home/Documents', 'directory', undefined, 2),
  file('/Home/Downloads', 'directory', undefined, 1),
  file('/Home/Photos', 'directory', undefined, 3),
  file('/Home/Videos', 'directory', undefined, 40),
  file('/Home/Documents/Taxes', 'directory', undefined, 12),
  file('/Home/Documents/Recipes', 'directory', undefined, 60),
  file('/Home/Documents/Lease 2026.pdf', 'application/pdf', 2_480_000, 6, ['lease', 'rent', 'deposit', 'landlord'], { page: 3 }),
  file('/Home/Documents/IKEA receipt.pdf', 'application/pdf', 184_000, 33, ['ikea', 'receipt', 'kallax', 'invoice'], { page: 1 }),
  file('/Home/Documents/Budget 2026.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 96_000, 4, ['budget', 'rent', 'savings']),
  file('/Home/Documents/Trip plan.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 48_000, 280, ['japan', 'flights', 'itinerary', 'kyoto']),
  file('/Home/Documents/Japan itinerary.pdf', 'application/pdf', 1_120_000, 270, ['japan', 'itinerary', 'tokyo', 'hotel'], { page: 2 }),
  file('/Home/Documents/Notes.txt', 'text/plain', 3_200, 1, ['notes', 'wifi', 'password']),
  file('/Home/Documents/Taxes/2025 return.pdf', 'application/pdf', 3_900_000, 200, ['tax', 'return', 'refund'], { page: 7 }),
  file('/Home/Documents/Taxes/Receipts.zip', 'application/zip', 18_400_000, 210, ['receipts']),
  file('/Home/Documents/Recipes/Grandma’s lasagne.pdf', 'application/pdf', 640_000, 400, ['lasagne', 'recipe', 'pasta']),
  file('/Home/Documents/Voice memo - landlord call.m4a', 'audio/mp4', 5_300_000, 9, ['landlord', 'deposit', 'rent', 'lease'], { saidAt: 84_000 }),
  file('/Home/Documents/Kitchen plans.key', 'application/vnd.apple.keynote', 22_000_000, 90, ['kitchen', 'plans', 'ikea']),
  file('/Home/Downloads/ubuntu-24.04.iso', 'application/x-iso9660-image', 6_100_000_000, 14, ['ubuntu']),
  file('/Home/Downloads/Atlas of Birds.epub', 'application/epub+zip', 48_000_000, 20, ['birds', 'atlas']),
  file('/Home/Downloads/Podcast - Home labs.mp3', 'audio/mpeg', 61_000_000, 3, ['podcast', 'homelab'], { saidAt: 1_265_000 }),
  file('/Home/Videos/Biscuit at the beach.mp4', 'video/mp4', 412_000_000, 120, ['dog', 'beach', 'biscuit'], { saidAt: 21_000 }),
]

type LibraryApp = { id: string; name: string; tagline: string; version: string; category: string; port?: number; installed?: boolean; state?: string; update?: boolean; memory?: number; cpu?: number; disk?: number }

const APPS: LibraryApp[] = [
  { id: 'immich', name: 'Immich', tagline: 'Photo and video backup, straight from your phone', version: '1.122.0', category: 'files', port: 2283, installed: true, state: 'ready', memory: 2_140_000_000, cpu: 6.2, disk: 84_000_000_000 },
  { id: 'jellyfin', name: 'Jellyfin', tagline: 'The free software media system', version: '10.10.3', category: 'media', port: 8096, installed: true, state: 'ready', update: true, memory: 1_310_000_000, cpu: 14.8, disk: 412_000_000_000 },
  { id: 'home-assistant', name: 'Home Assistant', tagline: 'Home automation that puts local control and privacy first', version: '2026.11.3', category: 'automation', port: 8123, installed: true, state: 'ready', memory: 890_000_000, cpu: 2.1, disk: 3_200_000_000 },
  { id: 'nextcloud', name: 'Nextcloud', tagline: 'Productivity platform that keeps you in control', version: '30.0.2', category: 'files', port: 8081, installed: true, state: 'ready', memory: 760_000_000, cpu: 1.4, disk: 21_000_000_000 },
  { id: 'bitcoin', name: 'Bitcoin Node', tagline: 'Run your personal node powered by Bitcoin Core', version: '28.0', category: 'bitcoin', port: 2100, installed: true, state: 'ready', memory: 3_420_000_000, cpu: 9.5, disk: 742_000_000_000 },
  { id: 'pi-hole', name: 'Pi-hole', tagline: 'Block ads on your entire network', version: '2025.11.0', category: 'networking', port: 8082, installed: true, state: 'stopped', update: true },
  { id: 'vaultwarden', name: 'Vaultwarden', tagline: 'Unofficial Bitwarden® compatible server', version: '1.32.5', category: 'files', port: 8812, installed: true, state: 'ready', memory: 96_000_000, cpu: 0.2, disk: 140_000_000 },
  { id: 'plex', name: 'Plex', tagline: 'Stream movies and TV', version: '1.41.2', category: 'media', port: 32400 },
  { id: 'audiobookshelf', name: 'Audiobookshelf', tagline: 'Audiobook and podcast server', version: '2.17.2', category: 'media', port: 13378 },
  { id: 'navidrome', name: 'Navidrome', tagline: 'Your personal streaming service', version: '0.53.3', category: 'media', port: 4533 },
  { id: 'paperless-ngx', name: 'Paperless-ngx', tagline: 'Scan, index and archive all your documents', version: '2.13.5', category: 'files', port: 8000 },
  { id: 'ollama', name: 'Ollama', tagline: 'Self-host open source AI models', version: '0.5.1', category: 'ai', port: 11434 },
]

/** A 1×1 PNG, where nothing paints a picture. */
const PIXEL = { data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', mimeType: 'image/png' }

const text = (value: unknown) => ({ type: 'text', text: JSON.stringify(value, null, 2) })
const failed = (message: string) => ({ content: [{ type: 'text', text: message }], isError: true })
const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const parentOf = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/'
const fileDto = (f: LibraryFile) => ({ name: baseName(f.path), path: f.path, type: f.type, ...(f.size === undefined ? {} : { size: f.size }), modified: NOW - f.daysAgo * DAY })
const words = (query: unknown) =>
  String(query ?? '')
    .toLowerCase()
    .replace(/"/g, '')
    .split(/\s+/)
    .filter((w) => w.length > 1)

/** A photo as the 2.1 Photos tools give it. */
const photoDto = (p: LibraryPhoto) => ({
  photoId: photoId(p.n),
  kind: p.video ? 'video' : 'photo',
  ...(p.about.includes('screenshot') ? { subKind: 'screenshot' } : {}),
  takenAt: p.takenAt,
  ...(p.video ? { durationMs: p.video.durationMs } : {}),
  favorite: !!p.favorite,
})

const photoFile = (p: LibraryPhoto): LibraryFile => ({
  path: `/Home/Photos/${p.name}`,
  type: p.video ? 'video/quicktime' : p.name.endsWith('.png') ? 'image/png' : 'image/heic',
  size: p.video ? 84_000_000 : 3_100_000,
  daysAgo: Math.round((NOW - Date.parse(p.takenAt)) / DAY),
})

/** What umbrelOS reads out of a query as filters: who, where, when and what kind. */
function understand(query: unknown) {
  const all = words(query)
  const chips: { type: string; label: string }[] = []
  const rest: string[] = []
  for (const w of all) {
    const person = PEOPLE.find((p) => p.name?.toLowerCase() === w)
    const place = FAKE_PHOTOS.find((p) => p.place?.toLowerCase() === w)?.place
    if (person?.name) chips.push({ type: 'person', label: person.name })
    else if (place) chips.push({ type: 'place', label: place })
    else if (/^20\d\d$/.test(w)) chips.push({ type: 'date', label: w })
    else if (/^videos?$/.test(w)) chips.push({ type: 'kind', label: 'Videos' })
    else if (/^screenshots?$/.test(w)) chips.push({ type: 'subKind', label: 'Screenshots' })
    else if (!['in', 'the', 'of', 'on', 'at', 'from', 'my', 'with', 'and', 'photos', 'photo', 'pictures'].includes(w)) rest.push(w)
  }
  return { chips, rest }
}

function findPhotos(query: unknown) {
  const { chips, rest } = understand(query)
  return FAKE_PHOTOS.filter((p) => {
    for (const chip of chips) {
      if (chip.type === 'person' && !p.people?.includes(chip.label)) return false
      if (chip.type === 'place' && p.place !== chip.label) return false
      if (chip.type === 'date' && !p.takenAt.startsWith(chip.label)) return false
      if (chip.type === 'kind' && !p.video) return false
      if (chip.type === 'subKind' && !p.about.includes('screenshot')) return false
    }
    if (!rest.length) return chips.length > 0
    return rest.some((w) => p.about.some((a) => a.startsWith(w) || w.startsWith(a)))
  })
}

function findFiles(query: unknown, byNameOnly = false) {
  const asked = words(query)
  return FILES.filter((f) => f.type !== 'directory').flatMap((f) => {
    const name = baseName(f.path).toLowerCase()
    const inName = asked.some((w) => name.includes(w))
    const inside = !byNameOnly && asked.some((w) => f.words?.some((k) => k.startsWith(w)))
    if (!inName && !inside) return []
    const match = inName ? 'name' : f.saidAt !== undefined ? 'speech' : 'text'
    return [{ file: f, match }]
  })
}

export type FakeOptions = {
  /** How far umbrelOS has read the library for search, 0 to 100. Under 100, results say so. */
  indexed?: number
  /** A picture for a photo, by its number: base64 and its type. */
  picture?: (n: number) => { data: string; mimeType: string }
  /** How far along an app's install is, 0 to 100 (it finishes by itself otherwise). */
  progress?: number
}

// Installs and other operations in flight, by app.
const operations = new Map<string, { operation: string; since: number }>()
let osUpdate: { since: number } | undefined

export const FAKE_TOOLS: Record<Era, string[]> = {
  '2.1': [
    'search_files', 'list_directory', 'create_directory', 'copy', 'move', 'rename', 'trash',
    'list_photos', 'get_photo', 'set_photos_favorite', 'trash_photos', 'restore_photos', 'list_albums', 'create_album', 'add_photos_to_album', 'list_people',
    'list_apps', 'get_app_status', 'get_app_details', 'start_app', 'stop_app', 'restart_app', 'update_app', 'uninstall_app', 'search_app_store', 'get_app_store_details', 'install_app',
    'get_system_info', 'get_system_resources', 'check_os_update', 'install_os_update', 'get_os_update_status', 'restart_device',
  ],
  '2.0': [
    'search_files', 'list_directory', 'create_directory', 'copy', 'move', 'rename', 'trash',
    'list_apps', 'get_app_status', 'get_app_details', 'start_app', 'stop_app', 'restart_app', 'update_app', 'uninstall_app', 'search_app_store', 'get_app_store_details', 'install_app',
    'get_system_info', 'get_system_resources', 'check_os_update', 'install_os_update', 'get_os_update_status', 'restart_device',
  ],
  preview: [
    'search', 'list_directory', 'list_photos', 'get_photo',
    'list_apps', 'get_app_status', 'get_app_details', 'search_app_store', 'get_app_store_details', 'install_app',
    'get_system_info', 'get_system_resources',
  ],
}

export const FAKE_VERSION: Record<Era, { version: string; name: string }> = {
  '2.1': { version: '2.1.0', name: 'umbrelOS 2.1' },
  '2.0': { version: '2.0.2', name: 'umbrelOS 2.0.2' },
  preview: { version: '2.0.0', name: 'umbrelOS 2.0' },
}

const WRITES = new Set(['create_directory', 'copy', 'move', 'rename', 'trash', 'set_photos_favorite', 'trash_photos', 'restore_photos', 'create_album', 'add_photos_to_album', 'start_app', 'stop_app', 'restart_app', 'update_app', 'uninstall_app', 'install_app', 'install_os_update', 'restart_device'])

function appState(app: LibraryApp, options: FakeOptions) {
  const op = operations.get(app.id)
  if (!op) return { state: app.installed ? (app.state ?? 'ready') : 'not-installed', progress: app.installed ? 100 : 0 }
  const progress = options.progress ?? Math.min(100, Math.round(((Date.now() - op.since) / 12_000) * 100))
  if (progress >= 100) {
    operations.delete(app.id)
    if (op.operation === 'install') app.installed = true
    if (op.operation === 'uninstall') app.installed = false
    app.state = op.operation === 'stop' ? 'stopped' : 'ready'
    return { state: op.operation === 'uninstall' ? 'not-installed' : app.state, progress: 100 }
  }
  const state = { install: 'installing', start: 'starting', stop: 'stopping', restart: 'restarting', update: 'updating', uninstall: 'uninstalling' }[op.operation] ?? 'ready'
  return { state, progress: op.operation === 'install' || op.operation === 'update' ? progress : 0 }
}

/** One tool call, answered as that umbrelOS answers it. */
export function callFakeUmbrel(era: Era, name: string, args: Record<string, unknown> = {}, options: FakeOptions = {}): { content: unknown[]; isError?: boolean } {
  if (!FAKE_TOOLS[era].includes(name)) return failed(`Tool ${name} not found`)
  const ok = (value: unknown) => ({ content: [text(value)] })
  const str = (v: unknown) => (typeof v === 'string' ? v : '')
  const indexed = options.indexed ?? 100
  const note = indexed < 100 ? { note: `Files are still being read for search (${indexed}% done): results may be incomplete.` } : {}
  const app = () => APPS.find((a) => a.id === str(args.appId))

  switch (name) {
    // ── Search ──────────────────────────────────────────────────────────────
    case 'search_files': {
      if (!str(args.query)) return failed('[invalid-input] query is required')
      if (era === '2.0') return ok(findFiles(args.query, true).map(({ file }) => fileDto(file)))
      const { chips, rest } = understand(args.query)
      const photos = findPhotos(args.query)
      const files = args.scope === 'photos' ? [] : findFiles(args.query)
      const found = [
        ...photos.map((p) => ({
          ...fileDto(photoFile(p)),
          photoId: photoId(p.n),
          match: !rest.length ? 'filters' : p.video?.saidAt !== undefined ? 'speech' : 'visual',
          ...(p.video?.saidAt !== undefined && rest.length ? { moment: { startMs: p.video.saidAt, endMs: p.video.saidAt + 4_000 } } : {}),
        })),
        ...files.map(({ file, match }) => ({
          ...fileDto(file),
          match,
          ...(match === 'speech' && file.saidAt !== undefined ? { moment: { startMs: file.saidAt } } : {}),
          ...(match === 'text' && file.page !== undefined ? { page: file.page } : {}),
        })),
      ]
      const limit = typeof args.limit === 'number' ? args.limit : 50
      return ok({
        files: found.slice(0, limit),
        totalFiles: found.length,
        hasMore: found.length > limit,
        ...(found.length > limit ? { nextCursor: limit } : {}),
        ...(chips.length ? { filters: chips } : {}),
        ...note,
      })
    }
    case 'search': {
      const { chips, rest } = understand(args.query)
      const results = [
        ...findPhotos(args.query).map((p) => ({
          ...fileDto(photoFile(p)),
          kind: p.video ? 'video' : 'photo',
          match: p.video ? 'speech' : 'visual',
          score: 0.9,
          ...(p.video?.saidAt !== undefined ? { moment: { startSeconds: p.video.saidAt / 1000 } } : {}),
          photo: { id: photoId(p.n), takenAt: p.takenAt },
        })),
        ...(args.scope === 'photos' ? [] : findFiles(args.query)).map(({ file, match }) => ({
          ...fileDto(file),
          kind: 'document',
          match,
          score: 0.7,
          ...(match === 'text' ? { snippet: `…${file.words?.join(' ')}…`, page: file.page } : {}),
          ...(match === 'speech' && file.saidAt !== undefined ? { snippet: `…${file.words?.join(' ')}…`, moment: { startSeconds: file.saidAt / 1000 } } : {}),
        })),
      ]
      return ok({ status: { available: true }, understood: { filters: chips, text: rest.join(' ') }, results })
    }

    // ── Files ───────────────────────────────────────────────────────────────
    case 'list_directory': {
      const path = str(args.path).replace(/\/+$/, '') || '/'
      const listed = (path === '/' ? [{ path: '/Home', type: 'directory', daysAgo: 0 } as LibraryFile] : FILES.filter((f) => parentOf(f.path) === path)).map(fileDto)
      const photos = path === '/Home/Photos' ? FAKE_PHOTOS.map((p) => fileDto(photoFile(p))) : []
      const files = [...listed, ...photos]
      if (path === '/') return ok({ path: '/', files, totalFiles: files.length, hasMore: false })
      if (path !== '/Home' && !FILES.some((f) => f.path === path && f.type === 'directory')) return failed(`[not-found] '${path}' does not exist`)
      return ok({ name: baseName(path), path, type: 'directory', modified: NOW - DAY, files, totalFiles: files.length, hasMore: false })
    }
    case 'create_directory':
      return ok({ path: str(args.path) })
    case 'copy':
    case 'move':
      return ok({ path: `${str(args.toDirectory).replace(/\/+$/, '')}/${baseName(str(args.path))}` })
    case 'rename':
      return ok({ path: `${parentOf(str(args.path))}/${str(args.name)}` })
    case 'trash':
      return ok({ path: `/Trash/${baseName(str(args.path))}` })

    // ── Photos ──────────────────────────────────────────────────────────────
    case 'list_photos': {
      let photos = FAKE_PHOTOS
      if (args.albumId) photos = photos.filter((p) => p.album === args.albumId)
      if (args.favorite === true) photos = photos.filter((p) => p.favorite)
      if (args.kind) photos = photos.filter((p) => (p.video ? 'video' : 'photo') === args.kind)
      const people = Array.isArray(args.personIds) ? args.personIds : args.personId ? [args.personId] : []
      for (const id of people) photos = photos.filter((p) => p.people?.includes(PEOPLE.find((x) => x.id === id)?.name ?? ''))
      const sorted = [...photos].sort((a, b) => b.takenAt.localeCompare(a.takenAt))
      if (era === 'preview') return ok({ total: sorted.length, items: sorted.map((p) => ({ id: photoId(p.n), kind: p.video ? 'video' : 'image', takenAt: p.takenAt })) })
      return ok({ photos: sorted.map(photoDto), totalPhotos: sorted.length, hasMore: false })
    }
    case 'get_photo': {
      const id = str(era === 'preview' ? args.id : args.photoId)
      const photo = FAKE_PHOTOS.find((p) => photoId(p.n) === id)
      if (!id) return failed(`[invalid-input] ${era === 'preview' ? 'id' : 'photoId'} is required`)
      if (!photo) return failed('[not-found] There is no photo with that id.')
      const details =
        era === 'preview'
          ? { id, kind: photo.video ? 'video' : 'image', takenAt: photo.takenAt, fileName: photo.name, path: `/Home/Photos/${photo.name}` }
          : {
              ...photoDto(photo),
              name: photo.name,
              path: `/Home/Photos/${photo.name}`,
              size: photoFile(photo).size,
              width: 4032,
              height: 3024,
              source: 'This Umbrel',
              camera: 'Apple iPhone 16 Pro',
              albums: ALBUMS.filter((a) => a.id === photo.album).map((a) => ({ albumId: a.id, name: a.name })),
              people: (photo.people ?? []).map((name) => ({ personId: PEOPLE.find((p) => p.name === name)!.id, name })),
            }
      const content: unknown[] = [text(details)]
      if (args.image !== false) content.push({ type: 'image', ...(options.picture?.(photo.n) ?? PIXEL) })
      return { content }
    }
    case 'list_albums':
      return ok({
        albums: ALBUMS.map((a) => {
          const photos = FAKE_PHOTOS.filter((p) => p.album === a.id).sort((x, y) => x.takenAt.localeCompare(y.takenAt))
          return { albumId: a.id, name: a.name, photos: photos.length, takenFrom: photos[0]?.takenAt, takenTo: photos.at(-1)?.takenAt }
        }),
      })
    case 'list_people':
      return ok({ people: PEOPLE.map((p) => ({ personId: p.id, ...(p.name ? { name: p.name } : {}), photos: p.name ? FAKE_PHOTOS.filter((x) => x.people?.includes(p.name!)).length : 3 })) })
    case 'create_album': {
      const ids = Array.isArray(args.photoIds) ? args.photoIds : []
      return ok({ albumId: 'new-album', name: str(args.name), photos: ids.length })
    }
    case 'add_photos_to_album':
      return ok({ added: Array.isArray(args.photoIds) ? args.photoIds.length : 0 })
    case 'set_photos_favorite':
      return ok({ changed: Array.isArray(args.photoIds) ? args.photoIds.length : 0 })
    case 'trash_photos':
      return ok({ moved: Array.isArray(args.photoIds) ? args.photoIds.length : 0 })
    case 'restore_photos':
      return ok({ restored: Array.isArray(args.photoIds) ? args.photoIds.length : 0 })

    // ── Apps ────────────────────────────────────────────────────────────────
    case 'list_apps':
      return ok(
        APPS.filter((a) => a.installed || operations.has(a.id)).map((a) => ({
          id: a.id,
          name: a.name,
          version: a.version,
          ...appState(a, options),
          updateAvailable: !!a.update,
          ...(a.update ? { updateCompatible: true } : {}),
        })),
      )
    case 'get_app_status': {
      const a = app()
      if (!a) return failed(`[app-not-found] App '${str(args.appId)}' is not installed`)
      const op = operations.get(a.id)
      return ok({ appId: a.id, ...appState(a, options), activeOperation: op ? { operation: op.operation } : null, lastOperationFailure: null })
    }
    case 'get_app_details': {
      const a = app()
      if (!a?.installed && !operations.has(a?.id ?? '')) return failed(`[app-not-found] App '${str(args.appId)}' is not installed`)
      return ok({
        id: a!.id,
        name: a!.name,
        version: a!.version,
        tagline: a!.tagline,
        description: `${a!.tagline}.`,
        ...appState(a!, options),
        url: `http://umbrel.local:${a!.port}`,
        credentials: { defaultUsername: '', defaultPassword: '' },
        dataDirectory: `/Apps/${a!.id}`,
        dependents: [],
        usage: { cpu: a!.cpu ?? 0, memory: a!.memory ?? 0, disk: a!.disk ?? 0 },
      })
    }
    case 'search_app_store': {
      const q = str(args.query).trim().toLowerCase()
      return ok(
        APPS.filter((a) => [a.id, a.name, a.tagline, a.category].some((v) => v.toLowerCase().includes(q)))
          .slice(0, typeof args.limit === 'number' ? args.limit : 20)
          .map((a) => ({ id: a.id, name: a.name, tagline: a.tagline, version: a.version, category: a.category, compatible: true, dependencies: [], installed: !!a.installed })),
      )
    }
    case 'get_app_store_details': {
      const a = app()
      if (!a) return failed(`[app-not-found] App '${str(args.appId)}' is not in the App Store`)
      return ok({
        id: a.id,
        name: a.name,
        version: a.version,
        tagline: a.tagline,
        description: `${a.tagline}. Everything stays on your own hardware, and it works with the apps you already have.`,
        category: a.category,
        compatible: true,
        dependencies: [],
        implements: [],
        installSize: 1_840_000_000,
        releaseNotes: 'Bug fixes and performance improvements.',
        installed: !!a.installed,
      })
    }
    case 'install_app':
    case 'start_app':
    case 'stop_app':
    case 'restart_app':
    case 'update_app':
    case 'uninstall_app': {
      const a = app()
      if (!a) return failed(`[app-not-found] App '${str(args.appId)}' does not exist`)
      const operation = name.replace(/_app$/, '')
      operations.set(a.id, { operation, since: Date.now() })
      return ok({ accepted: true, appId: a.id, operation, ...(operation === 'install' ? { note: 'When the app reaches ready, call get_app_details and share its URL and any default login credentials with the user.' } : {}) })
    }

    // ── The Umbrel itself ───────────────────────────────────────────────────
    case 'get_system_info':
      return ok({
        ...{ version: FAKE_VERSION[era].version, versionName: FAKE_VERSION[era].name },
        status: 'running',
        releaseChannel: 'stable',
        hostname: 'umbrel',
        ipAddresses: ['192.168.1.20'],
        uptimeSeconds: 18 * 86_400 + 4_200,
        deviceId: 'umbrel-pro',
        device: 'Umbrel Pro',
        productName: 'Umbrel Pro',
        manufacturer: 'Umbrel, Inc.',
        model: 'U4XN1',
        cpu: 'Intel N150',
        memorySize: 16_000_000_000,
        memoryType: 'DDR5',
        storageSize: 4_000_000_000_000,
        storageType: 'NVMe SSD',
      })
    case 'get_system_resources': {
      const running = APPS.filter((a) => a.installed && a.memory)
      return ok({
        cpu: { threads: 4, totalUsed: 38.4, system: 4.2, apps: running.map((a) => ({ id: a.id, used: a.cpu ?? 0 })), machines: [] },
        memory: { size: 16_000_000_000, totalUsed: 9_870_000_000, system: 1_254_000_000, apps: running.map((a) => ({ id: a.id, used: a.memory })), machines: [] },
        storage: { size: 4_000_000_000_000, totalUsed: 1_310_000_000_000, available: 2_690_000_000_000 },
        temperature: { warning: 'normal', temperature: 47 },
        storageHealth: { status: 'ONLINE', degraded: false, devices: [] },
      })
    }
    case 'check_os_update':
      return ok(
        era === '2.1'
          ? { available: false, version: '2.1.0', name: '', releaseNotes: '' }
          : { available: true, version: '2.1.0', name: 'umbrelOS 2.1', releaseNotes: 'Photos, a new home for every picture and video on your Umbrel.\nSearch that looks inside your files.\nRedesigned Files, App Store and Settings.', manifestHash: 'a'.repeat(64) },
      )
    case 'install_os_update':
      osUpdate = { since: Date.now() }
      return ok({ accepted: true, operation: 'install-os-update' })
    case 'get_os_update_status': {
      const progress = options.progress ?? (osUpdate ? Math.min(100, Math.round(((Date.now() - osUpdate.since) / 20_000) * 100)) : 0)
      return ok({ running: !!osUpdate && progress < 100, progress, description: progress < 100 ? 'Downloading umbrelOS' : 'Restarting', error: false })
    }
    case 'restart_device':
      return ok({ accepted: true, operation: 'restart-device' })
  }
  return failed(`Tool ${name} not found`)
}

type Rpc = { jsonrpc?: string; id?: number | string; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } }

/** One JSON-RPC message to the fake umbrelOS: its answer, or null for a notification. */
export function answerFakeUmbrel(era: Era, message: Rpc, options: FakeOptions = {}): unknown {
  const answer = (result: unknown) => ({ jsonrpc: '2.0', id: message.id, result })
  switch (message.method) {
    case 'initialize':
      return answer({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'umbrelOS', version: FAKE_VERSION[era].version } })
    case 'ping':
      return answer({})
    case 'tools/list':
      return answer({
        tools: FAKE_TOOLS[era].map((name) => ({
          name,
          description: `umbrelOS ${name.replace(/_/g, ' ')}.`,
          inputSchema: { type: 'object', additionalProperties: true },
          annotations: { readOnlyHint: !WRITES.has(name), destructiveHint: false, idempotentHint: !WRITES.has(name), openWorldHint: false },
        })),
      })
    case 'tools/call':
      return answer(callFakeUmbrel(era, message.params?.name ?? '', message.params?.arguments ?? {}, options))
  }
  return message.id === undefined ? null : { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } }
}
