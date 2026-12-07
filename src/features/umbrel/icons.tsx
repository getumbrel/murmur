// umbrelOS's own icons, so what an agent found looks like where it lives: a
// file by its kind, a folder (in the agent's colour, as umbrelOS tints its
// own), the app a card comes from, the Umbrel itself. The pictures are
// umbrelOS's (assets/, from umbrel: packages/ui/public/figma-exports and
// features/files/assets); the folder is drawn (folder-shapes.ts).

import { useId, useState, type CSSProperties } from 'react'
import { LayoutGrid, Search } from 'lucide-react'
import { cn } from '@/lib/cn'
import { appName } from './finds'
import { FOLDER, FOLDER_MARKS } from './folder-shapes'
import ai from './assets/files/ai.webp'
import audio from './assets/files/audio.webp'
import csv from './assets/files/csv.webp'
import dmg from './assets/files/dmg.webp'
import docx from './assets/files/docx.webp'
import ebook from './assets/files/ebook.webp'
import exe from './assets/files/exe.webp'
import image from './assets/files/image.webp'
import iso from './assets/files/iso.webp'
import pdf from './assets/files/pdf.webp'
import ppt from './assets/files/ppt.webp'
import psd from './assets/files/psd.webp'
import txt from './assets/files/txt.webp'
import unknown from './assets/files/unknown.webp'
import video from './assets/files/video.webp'
import zip from './assets/files/zip.webp'
import appStore from './assets/apps/app-store.webp'
import files from './assets/apps/files.webp'
import photos from './assets/apps/photos.webp'
import settings from './assets/apps/settings.webp'
import generic from './assets/devices/generic.svg'
import pi from './assets/devices/pi.svg'
import umbrelHome from './assets/devices/umbrel-home.webp'
import umbrelPro from './assets/devices/umbrel-pro.webp'

// ── Files ───────────────────────────────────────────────────────────────────

/** A file's picture by the type umbrelOS gives it (umbrel: features/files/constants.ts FILE_TYPE_MAP). */
const BY_TYPE: Record<string, string> = {
  'application/pdf': pdf,
  'application/zip': zip,
  'application/vnd.rar': zip,
  'application/gzip': zip,
  'application/epub+zip': ebook,
  'application/x-mobipocket-ebook': ebook,
  'application/x-iso9660-image': iso,
  'application/x-apple-diskimage': dmg,
  'application/x-msdownload': exe,
  'application/x-executable': exe,
  'application/illustrator': ai,
  'image/vnd.adobe.photoshop': psd,
  'application/msword': docx,
  'application/vnd.apple.pages': docx,
  'application/vnd.ms-excel': csv,
  'application/vnd.apple.numbers': csv,
  'text/csv': csv,
  'text/tab-separated-values': csv,
  'application/vnd.ms-powerpoint': ppt,
  'application/vnd.apple.keynote': ppt,
  'application/json': txt,
  'application/xml': txt,
  'application/toml': txt,
  'application/javascript': txt,
}

/** And by how its name ends, where the type doesn't say (or there's only a name to go on). */
const BY_END: Record<string, string> = {
  pdf,
  zip,
  rar: zip,
  '7z': zip,
  tar: zip,
  gz: zip,
  tgz: zip,
  bz2: zip,
  xz: zip,
  epub: ebook,
  mobi: ebook,
  iso,
  dmg,
  exe,
  ai,
  psd,
  doc: docx,
  docx,
  pages: docx,
  rtf: docx,
  odt: docx,
  xls: csv,
  xlsx: csv,
  numbers: csv,
  csv,
  tsv: csv,
  ppt,
  pptx: ppt,
  key: ppt,
  txt,
  md: txt,
  json: txt,
  yaml: txt,
  yml: txt,
  html: txt,
  log: txt,
  jpg: image,
  jpeg: image,
  png: image,
  gif: image,
  webp: image,
  heic: image,
  heif: image,
  avif: image,
  svg: image,
  tiff: image,
  dng: image,
  mp4: video,
  mov: video,
  mkv: video,
  webm: video,
  avi: video,
  m4v: video,
  mp3: audio,
  m4a: audio,
  wav: audio,
  flac: audio,
  ogg: audio,
  aac: audio,
}

function pictureOf(type: string | undefined, name: string) {
  const t = type?.toLowerCase() ?? ''
  if (BY_TYPE[t]) return BY_TYPE[t]
  if (t.startsWith('image/')) return image
  if (t.startsWith('video/')) return video
  if (t.startsWith('audio/')) return audio
  if (/wordprocessingml|ms-word/.test(t)) return docx
  if (/spreadsheetml|ms-excel/.test(t)) return csv
  if (/presentationml|ms-powerpoint/.test(t)) return ppt
  if (/^application\/x-(7z|tar|gzip|bzip2|xz|lz|compress)/.test(t)) return zip
  const end = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? ''
  if (BY_END[end]) return BY_END[end]
  return t.startsWith('text/') ? txt : unknown
}

/** A name with nothing after a dot is most likely a folder (a change to one names only its path). */
export const looksLikeFolder = (name: string) => !/\.[a-z0-9]{1,8}$/i.test(name)

/** A file as Files shows it; a folder as its folder, marked if it's one of Home's own. */
export function FileIcon({ name, type, folder, path, size = 40 }: { name: string; type?: string; folder?: boolean; path?: string; size?: number }) {
  if (folder) return <FolderIcon size={size} mark={path ? /^\/Home\/(Documents|Downloads|Photos|Videos)$/.exec(path)?.[1] : undefined} />
  const picture = pictureOf(type, name)
  return (
    // (The archive's picture is the one that fills its square already.)
    <span aria-hidden className="umb-file-icon" data-full={picture === zip || undefined} style={{ width: size, height: size }}>
      <img src={picture} alt="" draggable={false} />
    </span>
  )
}

/** umbrelOS's folder, in the agent's colour. */
export function FolderIcon({ size = 40, mark, className }: { size?: number; mark?: string; className?: string }) {
  const id = useId()
  const glyph = mark ? FOLDER_MARKS[mark] : undefined
  return (
    <span aria-hidden className={cn('umb-folder', className)} style={{ width: size, height: size }}>
      <svg viewBox="0 0 57 50" fill="none">
        <g clipPath={`url(#${id}c)`}>
          <path d={FOLDER.back} fill="#fff" opacity="0.6" />
          <path d={FOLDER.front} fill="#fff" />
          <g filter={`url(#${id}f)`}>
            <path d={FOLDER.body} className="umb-folder-body" />
            <path d={FOLDER.body} fill={`url(#${id}p)`} />
          </g>
        </g>
        <defs>
          {/* The light along its top edge and the shade along its bottom. */}
          <filter id={`${id}f`} x="-0.3" y="-1" width="57.5" height="51.5" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
            <feFlood floodOpacity="0" result="back" />
            <feBlend in="SourceGraphic" in2="back" result="shape" />
            <feColorMatrix in="SourceAlpha" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" result="alpha" />
            <feOffset dx="1" dy="1" />
            <feGaussianBlur stdDeviation="0.25" />
            <feComposite in2="alpha" operator="arithmetic" k2="-1" k3="1" />
            <feColorMatrix values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 0.25 0" />
            <feBlend in2="shape" result="lit" />
            <feColorMatrix in="SourceAlpha" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" result="alpha" />
            <feOffset dx="-1" dy="-1" />
            <feGaussianBlur stdDeviation="0.5" />
            <feComposite in2="alpha" operator="arithmetic" k2="-1" k3="1" />
            <feColorMatrix values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.25 0" />
            <feBlend in2="lit" />
          </filter>
          <linearGradient id={`${id}p`} x1="28.7" y1="0" x2="28.7" y2="50" gradientUnits="userSpaceOnUse">
            <stop offset="0.315" stopOpacity="0" />
            <stop offset="0.965" stopOpacity="0.4" />
          </linearGradient>
          <clipPath id={`${id}c`}>
            <rect x="0.83" width="56" height="50" rx="10" fill="#fff" />
          </clipPath>
        </defs>
      </svg>
      {glyph && (
        <svg viewBox={glyph.box} className="umb-folder-mark">
          <path d={glyph.d} fill="currentColor" />
        </svg>
      )}
    </span>
  )
}

// ── Where a card comes from ─────────────────────────────────────────────────

const APPS = { photos, files, 'app-store': appStore, settings }
const DRAWN = { search: Search, apps: LayoutGrid }

export type GlyphName = keyof typeof APPS | keyof typeof DRAWN

/** The umbrelOS app a card comes from, as its icon; a search across them, or the home screen, drawn to sit beside those. */
export function Glyph({ name, size = 30 }: { name: GlyphName; size?: number }) {
  const style = { width: size, height: size } as CSSProperties
  if (name in APPS)
    return (
      <span aria-hidden className="umb-glyph" style={style}>
        <img src={APPS[name as keyof typeof APPS]} alt="" draggable={false} />
      </span>
    )
  const Icon = DRAWN[name as keyof typeof DRAWN]
  return (
    <span aria-hidden className="umb-glyph umb-glyph-drawn" style={{ ...style, borderRadius: size * 0.2237 }}>
      <Icon size={size * 0.52} strokeWidth={2.2} />
    </span>
  )
}

/** An Umbrel app's icon, from the App Store's gallery; its initial if that doesn't load. */
export function AppIcon({ id, name, size = 52, dim }: { id: string; name?: string; size?: number; dim?: boolean }) {
  const [failed, setFailed] = useState(false)
  const style = { width: size, height: size, borderRadius: size * 0.2237 } as CSSProperties
  return (
    <span aria-hidden className="umb-app-icon" style={style} data-dim={dim || undefined}>
      {failed ? (
        <span className="font-semibold" style={{ fontSize: size * 0.42 }}>
          {(name ?? appName(id)).charAt(0)}
        </span>
      ) : (
        <img src={`https://getumbrel.github.io/umbrel-apps-gallery/${encodeURIComponent(id)}/icon.svg`} alt="" draggable={false} onError={() => setFailed(true)} />
      )}
    </span>
  )
}

// ── The Umbrel itself ───────────────────────────────────────────────────────

/** Which picture stands for a device: an Umbrel by its model, a Raspberry Pi, or any other computer running umbrelOS. */
function deviceOf(model?: string, device?: string) {
  const said = `${model ?? ''} ${device ?? ''}`.toLowerCase()
  if (/umbrel[- ]?pro/.test(said)) return { src: umbrelPro, wide: true }
  if (/umbrel[- ]?home/.test(said)) return { src: umbrelHome }
  if (/raspberry|\bpi\b/.test(said)) return { src: pi }
  return { src: generic }
}

export function DevicePicture({ model, device, size = 44 }: { model?: string; device?: string; size?: number }) {
  const { src, wide } = deviceOf(model, device)
  return (
    <span aria-hidden className="umb-device" data-wide={wide || undefined} style={{ width: wide ? size * 1.5 : size, height: size }}>
      <img src={src} alt="" draggable={false} />
    </span>
  )
}
