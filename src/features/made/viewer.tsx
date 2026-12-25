// Opening something an agent made: a picture full screen, swiping on through
// the others, the way Photos does; anything else in a sheet, as itself (the
// page live, the file's words). Both name when it was made and carry the words
// that asked for it, and those words go to the reply that handed it over.

import { Suspense, useMemo, useState, type RefObject } from 'react'
import { useLocation } from 'wouter'
import { ChevronRight, Download, Share } from 'lucide-react'
import { Sheet } from '@/ui/sheet'
import { IconButton } from '@/ui/button'
import { Spinner } from '@/ui/spinner'
import { Lightbox, type AlbumPhoto } from '@/features/media/lightbox'
import { MediaProvider } from '@/features/media/context'
import { TextPreview, kindName } from '@/features/media/blocks'
import { PreviewFrame } from '@/features/media/preview-frame'
import {
  canShareFiles,
  download,
  formatSize,
  savesByShare,
  shareFile,
  useFileSize,
  useSave,
  type FileRef,
} from '@/features/media/files'
import { clock, dayName } from '@/features/chat/times'
import { seekHanded } from '@/state/seek'
import type { Thing } from '@/state/made'
import { Face, thingUrl } from './face'
import { TILE_RADIUS, keyOf } from './tile'
import { isTextFile } from '@/lib/text-file'

/** "Today, 16:05", "Yesterday, 9:12 AM", "Mon, 12 Oct, 09:12". */
const madeWhen = (at: number) => `${dayName(at)}, ${clock(at)}`

const refOf = (thing: Thing): FileRef => ({ path: thing.path, profile: thing.agentId })

/** The reply that handed it over, opened with the thing lit. */
function useGoToReply() {
  const [, navigate] = useLocation()
  return (thing: Thing) => {
    seekHanded(thing.chat, { path: thing.path, at: thing.at })
    navigate(`/chat/${encodeURIComponent(thing.agentId)}/${encodeURIComponent(thing.chat)}`)
  }
}

/**
 * Opening `things` from where they're shown (`root` holds their tiles, for a
 * picture to grow out of and shrink back into). `show` opens one; `view` is
 * what to render.
 */
export function useThingViewer(things: readonly Thing[], root: RefObject<HTMLElement | null>) {
  // The pictures as they were when one was opened: one arriving meanwhile doesn't move you off it.
  const [photo, setPhoto] = useState<{ thing: Thing; origin: HTMLElement; pictures: Thing[] }>()
  // The sheet keeps what it shows while it closes, so it doesn't empty as it goes.
  const [paper, setPaper] = useState<Thing>()
  const [sheet, setSheet] = useState(false)
  const goToReply = useGoToReply()
  const pictures = useMemo(() => things.filter((t) => t.face === 'picture'), [things])

  const show = (thing: Thing, origin: HTMLElement) => {
    if (thing.face === 'picture') return setPhoto({ thing, origin, pictures })
    setPaper(thing)
    setSheet(true)
  }
  // Put away on the way, or it would stay over the chat where its screen does (the sidebar's search).
  const goTo = (thing: Thing) => {
    setPhoto(undefined)
    setSheet(false)
    goToReply(thing)
  }

  const faceOf = (thing: Thing | undefined) =>
    (thing && root.current?.querySelector<HTMLElement>(`[data-thing="${CSS.escape(keyOf(thing))}"] [data-face]`)) ??
    undefined

  let lightbox = null
  if (photo) {
    const shown = photo.pictures.includes(photo.thing) ? photo.pictures : [photo.thing]
    const start = shown.indexOf(photo.thing)
    const album: AlbumPhoto[] = shown.map((t) => ({
      src: thingUrl(t),
      name: t.label,
      when: madeWhen(t.at),
      from: { words: t.words || 'Go to the chat', quoted: t.quoted, onOpen: () => goTo(t) },
      onShare: canShareFiles() ? () => void shareFile(refOf(t)) : undefined,
      onDownload: savesByShare() ? undefined : () => download(refOf(t)),
    }))
    lightbox = (
      <Lightbox
        src={album[start].src}
        alt={photo.thing.label}
        name={photo.thing.label}
        origin={photo.origin}
        radius={TILE_RADIUS}
        album={album}
        start={start}
        thumbnail={(i) => faceOf(shown[i])}
        onClose={() => setPhoto(undefined)}
      />
    )
  }

  const view = (
    <>
      {lightbox}
      {paper && <ThingSheet thing={paper} open={sheet} onOpenChange={setSheet} onGo={() => goTo(paper)} />}
    </>
  )
  return { show, view }
}

// ── Anything but a picture ──────────────────────────────────────────────────

function ThingSheet({
  thing,
  open,
  onOpenChange,
  onGo,
}: {
  thing: Thing
  open: boolean
  onOpenChange: (open: boolean) => void
  onGo: () => void
}) {
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={thing.label}
      description={madeWhen(thing.at)}
      width={thing.face === 'page' ? 680 : 560}
      footer={
        <div className="flex items-center gap-2">
          {/* Where it came from: what you asked for it, and a way to that reply. */}
          <button
            type="button"
            onClick={onGo}
            title="Go to the chat"
            className="pressable flex h-11 min-w-0 flex-1 items-center gap-1 rounded-full bg-fill-1 pr-2.5 pl-4 text-left text-subhead hover:bg-fill-2 active:bg-fill-2"
          >
            <span className="min-w-0 flex-1 truncate">
              {thing.quoted ? `“${thing.words}”` : thing.words || 'Go to the chat'}
            </span>
            <ChevronRight size={18} strokeWidth={2.2} aria-hidden className="flex-none text-ink-3" />
          </button>
          <SaveButton thing={thing} />
        </div>
      }
    >
      {/* Read from its agent's disk; a page here can't talk back (it would in its chat). */}
      <MediaProvider value={{ profile: thing.agentId }}>
        <Body thing={thing} />
      </MediaProvider>
    </Sheet>
  )
}

function Body({ thing }: { thing: Thing }) {
  switch (thing.face) {
    case 'page':
      return (
        <Suspense fallback={<Loading />}>
          <PreviewFrame file={thing.path} />
        </Suspense>
      )
    case 'video':
      return (
        <video
          src={thingUrl(thing)}
          controls
          playsInline
          preload="metadata"
          className="block max-h-[62vh] w-full rounded-lg bg-black ring-[0.5px] ring-line"
        />
      )
    case 'audio':
      return (
        <div className="flex flex-col items-center gap-5 pt-2 pb-1">
          <Still thing={thing} />
          <audio src={thingUrl(thing)} controls preload="metadata" className="media-audio w-full" />
        </div>
      )
    default:
      return isTextFile(thing.path) ? (
        <div className="overflow-hidden rounded-xl bg-fill-1 ring-[0.5px] ring-line">
          <TextPreview path={thing.path} full />
        </div>
      ) : (
        <Unopened thing={thing} />
      )
  }
}

/** Its face, larger: what a file that can't be shown here is shown as. */
function Still({ thing }: { thing: Thing }) {
  return (
    <div
      className="relative aspect-square w-36 overflow-hidden bg-fill-1 ring-[0.5px] ring-line"
      style={{ borderRadius: 22 }}
    >
      <Face thing={thing} />
    </div>
  )
}

/** A file only another app opens (a PDF, a document): what it is and how big, and Save. */
function Unopened({ thing }: { thing: Thing }) {
  const size = useFileSize(refOf(thing))
  return (
    <div className="flex flex-col items-center pt-2 pb-1 text-center">
      <Still thing={thing} />
      <p className="mt-4 max-w-full truncate text-subhead font-medium">{thing.name}</p>
      <p className="mt-0.5 text-footnote text-ink-3">
        {[kindName(thing.path), size != null ? formatSize(size) : null].filter(Boolean).join(' · ')}
      </p>
    </div>
  )
}

function SaveButton({ thing }: { thing: Thing }) {
  const { saving, save } = useSave(refOf(thing))
  // Where saving is the share sheet, the button says so.
  const share = savesByShare()
  const Icon = share ? Share : Download
  return (
    <IconButton
      size="lg"
      variant="filled"
      label={share ? 'Share' : 'Save'}
      onClick={save}
      aria-busy={saving || undefined}
    >
      {saving ? <Spinner size={18} /> : <Icon size={19} strokeWidth={1.9} />}
    </IconButton>
  )
}

function Loading() {
  return (
    <div className="flex h-40 items-center justify-center text-ink-3">
      <Spinner />
    </div>
  )
}
