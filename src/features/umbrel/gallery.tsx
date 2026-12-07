// Every card Murmur draws for what an agent does on its Umbrel, side by side:
// /umbrel.html in development. Each scene is a few tool calls, answered by a
// pretend umbrelOS (fake-umbrel.ts) in the shape that umbrelOS answers in, read
// the way the chat reads them.
//
//   ?era=2.1|2.0|preview   which umbrelOS answers (2.1 unless said)
//   ?only=search,apps      just these scenes
//   ?theme=dark|light      ?hue=278      ?umbrel=0 (Murmur somewhere that isn't an Umbrel)
//
// Pictures come from /murmur/umbrel/photo, which dev/fake-umbrel.ts answers too:
//   node dev/fake-umbrel.ts   and   MURMUR_SERVER=http://localhost:8765 npm run dev:web

import { useMemo } from 'react'
import { Finds } from './cards'
import { callFakeUmbrel, photoId, type Era, type FakeOptions } from './fake-umbrel'
import { foundIn, gather, pendingIn, type Found } from './finds'

type Call = { tool: string; args?: Record<string, unknown>; pending?: boolean; options?: FakeOptions }
type Scene = { id: string; title: string; calls: Call[]; live?: boolean; era?: Era }

const P = photoId

const SCENES: Scene[] = [
  { id: 'search', title: 'A search that found photos and files', calls: [{ tool: 'search_files', args: { query: 'dog on the beach' } }, { tool: 'search', args: { query: 'dog on the beach' } }] },
  {
    id: 'search-photos',
    title: 'Photos, with what it understood and the one it looked at',
    calls: [
      { tool: 'search_files', args: { query: 'maya in maui 2026', scope: 'photos' } },
      { tool: 'search', args: { query: 'maya in maui 2026', scope: 'photos' } },
      { tool: 'get_photo', args: { photoId: P(2), id: P(2) } },
    ],
  },
  { id: 'search-many', title: 'Many photos', calls: [{ tool: 'search_files', args: { query: 'sunset mountain city food', scope: 'photos' } }, { tool: 'search', args: { query: 'sunset mountain city food', scope: 'photos' } }] },
  { id: 'search-video', title: 'A video, at the moment that matched', calls: [{ tool: 'search_files', args: { query: 'birthday cake', scope: 'photos' } }, { tool: 'search', args: { query: 'birthday cake', scope: 'photos' } }] },
  { id: 'search-files', title: 'Files, by what’s in them', calls: [{ tool: 'search_files', args: { query: 'landlord deposit' } }, { tool: 'search', args: { query: 'landlord deposit' } }] },
  { id: 'search-reading', title: 'While umbrelOS is still reading the library', calls: [{ tool: 'search_files', args: { query: 'ikea receipt' }, options: { indexed: 62 } }] },
  { id: 'search-none', title: 'Nothing found', live: true, calls: [{ tool: 'search_files', args: { query: 'passport scan' } }, { tool: 'search', args: { query: 'passport scan' } }] },
  { id: 'search-pending', title: 'Looking', live: true, calls: [{ tool: 'search_files', args: { query: 'northern lights' }, pending: true }, { tool: 'search', args: { query: 'northern lights' }, pending: true }] },
  { id: 'photos', title: 'The library, listed', calls: [{ tool: 'list_photos', args: { favorite: true } }] },
  { id: 'look', title: 'One photo, opened', calls: [{ tool: 'get_photo', args: { photoId: P(14), id: P(14) } }] },
  { id: 'albums', title: 'Albums', calls: [{ tool: 'list_albums' }] },
  { id: 'album', title: 'One album, opened', calls: [{ tool: 'list_albums' }, { tool: 'list_photos', args: { albumId: 'japan' } }] },
  { id: 'people', title: 'People', calls: [{ tool: 'list_people' }] },
  { id: 'album-made', title: 'An album made', calls: [{ tool: 'create_album', args: { name: 'Best of 2026', photoIds: [P(2), P(10), P(16), P(14), P(5)] } }] },
  { id: 'favorites', title: 'Favorites', calls: [{ tool: 'set_photos_favorite', args: { photoIds: [P(12), P(13)], favorite: true } }] },
  { id: 'photos-trashed', title: 'Photos moved to Recently Deleted', calls: [{ tool: 'trash_photos', args: { photoIds: [P(9), P(6), P(7)] } }] },
  { id: 'folder', title: 'A folder', calls: [{ tool: 'list_directory', args: { path: '/Home/Documents' } }] },
  { id: 'folder-pending', title: 'Opening a folder', live: true, calls: [{ tool: 'list_directory', args: { path: '/Home/Downloads' }, pending: true }] },
  { id: 'moved', title: 'A file moved', calls: [{ tool: 'move', args: { path: '/Home/Downloads/Atlas of Birds.epub', toDirectory: '/Home/Documents' } }] },
  { id: 'renamed', title: 'Renamed', calls: [{ tool: 'rename', args: { path: '/Home/Documents/Notes.txt', name: 'Wi-Fi notes.txt' } }] },
  { id: 'trashed', title: 'Moved to Trash', calls: [{ tool: 'trash', args: { path: '/Home/Downloads/ubuntu-24.04.iso' } }] },
  {
    id: 'tidy',
    title: 'A few files put away',
    calls: [
      { tool: 'move', args: { path: '/Home/Downloads/Atlas of Birds.epub', toDirectory: '/Home/Documents' } },
      { tool: 'move', args: { path: '/Home/Downloads/Podcast - Home labs.mp3', toDirectory: '/Home/Documents' } },
      { tool: 'move', args: { path: '/Home/Downloads/Invoice 1042.pdf', toDirectory: '/Home/Documents' } },
    ],
  },
  { id: 'new-folder', title: 'A new folder', calls: [{ tool: 'create_directory', args: { path: '/Home/Documents/Warranty' } }] },
  { id: 'apps', title: 'Installed apps', calls: [{ tool: 'list_apps' }] },
  { id: 'store', title: 'The App Store', calls: [{ tool: 'search_app_store', args: { query: 'media' } }] },
  { id: 'store-app', title: 'An app in the store', calls: [{ tool: 'get_app_store_details', args: { appId: 'plex' } }] },
  { id: 'installing', title: 'Installing', live: true, calls: [{ tool: 'install_app', args: { appId: 'audiobookshelf' } }, { tool: 'get_app_status', args: { appId: 'audiobookshelf' }, options: { progress: 42 } }] },
  { id: 'starting', title: 'Starting', live: true, calls: [{ tool: 'start_app', args: { appId: 'pi-hole' } }] },
  { id: 'app', title: 'An app, running', calls: [{ tool: 'get_app_details', args: { appId: 'immich' } }] },
  { id: 'vitals', title: 'How the Umbrel is doing', calls: [{ tool: 'get_system_info' }, { tool: 'get_system_resources' }] },
  { id: 'vitals-pending', title: 'Checking', live: true, calls: [{ tool: 'get_system_resources', pending: true }] },
  { id: 'update', title: 'An update', era: '2.0', calls: [{ tool: 'check_os_update' }] },
  { id: 'update-none', title: 'Nothing to update', live: true, era: '2.1', calls: [{ tool: 'check_os_update' }] },
  { id: 'updating', title: 'Updating', live: true, calls: [{ tool: 'install_os_update' }, { tool: 'get_os_update_status', options: { progress: 37 } }] },
  { id: 'restart', title: 'Restarting', calls: [{ tool: 'restart_device' }] },
]

/** A tool's answer as Hermes hands it over: its text inside {"result": …}. */
const hermesResult = (result: ReturnType<typeof callFakeUmbrel>) => ({ result: (result.content[0] as { text?: string }).text ?? '' })

function found(scene: Scene, era: Era): Found[] {
  return scene.calls.flatMap((call) => {
    const name = `mcp__umbrel__${call.tool}`
    if (call.pending) return pendingIn(name, call.args ?? {}) ?? []
    const result = callFakeUmbrel(era, call.tool, call.args ?? {}, call.options)
    if (result.isError) return []
    return foundIn(name, call.args ?? {}, hermesResult(result)) ?? []
  })
}

export function Gallery() {
  const params = useMemo(() => new URLSearchParams(location.search), [])
  const era = (params.get('era') ?? '2.1') as Era
  const only = params.get('only')?.split(',')
  const theme = params.get('theme')
  if (theme) document.documentElement.dataset.theme = theme
  const scenes = useMemo(
    () =>
      SCENES.filter((s) => !only || only.includes(s.id)).flatMap((scene) => {
        const finds = gather(found(scene, scene.era ?? era), { live: scene.live })
        return finds.length ? [{ scene, finds }] : []
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [era],
  )
  return (
    <main className="hue-scope min-h-dvh bg-bg px-4 py-6 text-ink" style={{ ['--hue' as string]: params.get('hue') ?? 278 }}>
      <div className="mx-auto grid max-w-[1400px] items-start gap-x-8 gap-y-7" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 340px), 1fr))' }}>
        {scenes.map(({ scene, finds }) => (
          <section key={scene.id} data-scene={scene.id} className="flex min-w-0 flex-col gap-2">
            <h2 className="px-1 text-caption font-medium text-ink-3">{scene.title}</h2>
            <Finds finds={finds} agent="default" />
          </section>
        ))}
      </div>
    </main>
  )
}
