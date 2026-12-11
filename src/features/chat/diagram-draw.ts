import { detectType, forgetTextWidths, parse, register, registered, render, supports } from 'pele/core'
import type { Diagram, DiagramType, RenderOptions } from 'pele/core'
import DOMPurify from 'dompurify'
import latin from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url'
import latinExt from '@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2?url'
import cyrillic from '@fontsource-variable/inter/files/inter-cyrillic-wght-normal.woff2?url'
import cyrillicExt from '@fontsource-variable/inter/files/inter-cyrillic-ext-wght-normal.woff2?url'
import greek from '@fontsource-variable/inter/files/inter-greek-wght-normal.woff2?url'
import greekExt from '@fontsource-variable/inter/files/inter-greek-ext-wght-normal.woff2?url'
import vietnamese from '@fontsource-variable/inter/files/inter-vietnamese-wght-normal.woff2?url'

// Mermaid diagrams, drawn by Pele (https://pele.run): small, synchronous, and
// coloured by CSS variables (markdown.css), so a change of theme or of agent
// recolours a drawing without drawing it again. This module, Pele, and each
// kind of diagram load only once a diagram turns up in a reply.

// ── Kinds ────────────────────────────────────────────────────────────────────

// (Each kind has a model of its own; register takes any.)
type Kind = () => Promise<{ default: Diagram<any> }>

/**
 * Every kind Pele draws, each loaded the first time one turns up. The ones
 * agents use most are kept with the app for when it's offline (OFFLINE in
 * vite.config.ts); the rest come from the server when they're first met.
 */
const KINDS: Record<DiagramType, Kind> = {
  flowchart: () => import('pele/diagrams/flowchart'),
  sequence: () => import('pele/diagrams/sequence'),
  class: () => import('pele/diagrams/class'),
  state: () => import('pele/diagrams/state'),
  er: () => import('pele/diagrams/er'),
  pie: () => import('pele/diagrams/pie'),
  gantt: () => import('pele/diagrams/gantt'),
  gitGraph: () => import('pele/diagrams/gitGraph'),
  mindmap: () => import('pele/diagrams/mindmap'),
  timeline: () => import('pele/diagrams/timeline'),
  journey: () => import('pele/diagrams/journey'),
  xychart: () => import('pele/diagrams/xychart'),
  quadrantChart: () => import('pele/diagrams/quadrantChart'),
  requirement: () => import('pele/diagrams/requirement'),
  c4: () => import('pele/diagrams/c4'),
  sankey: () => import('pele/diagrams/sankey'),
  block: () => import('pele/diagrams/block'),
  packet: () => import('pele/diagrams/packet'),
  kanban: () => import('pele/diagrams/kanban'),
  architecture: () => import('pele/diagrams/architecture'),
  radar: () => import('pele/diagrams/radar'),
  treemap: () => import('pele/diagrams/treemap'),
  info: () => import('pele/diagrams/info'),
  agentflow: () => import('pele/diagrams/agentflow'),
  usecase: () => import('pele/diagrams/usecase'),
  railroad: () => import('pele/diagrams/railroad'),
  treeView: () => import('pele/diagrams/treeView'),
  venn: () => import('pele/diagrams/venn'),
  cynefin: () => import('pele/diagrams/cynefin'),
  wardley: () => import('pele/diagrams/wardley'),
  swimlane: () => import('pele/diagrams/swimlane'),
  ishikawa: () => import('pele/diagrams/ishikawa'),
  eventmodeling: () => import('pele/diagrams/eventmodeling'),
}

const loading = new Map<DiagramType, Promise<boolean>>()

function kindOf(code: string) {
  try {
    return detectType(code)
  } catch {
    return null
  }
}

/** True when this diagram can be drawn right now, without waiting for anything. */
export const ready = (code: string) => supports(code)

/** Loads what drawing this diagram takes. False when it isn't one Pele knows. */
export function prepare(code: string): Promise<boolean> {
  const kind = kindOf(code)
  if (!kind || !KINDS[kind]) return Promise.resolve(false)
  if (registered(kind)) return Promise.resolve(true)
  let loaded = loading.get(kind)
  if (!loaded) {
    loaded = KINDS[kind]().then(
      (m) => {
        register(m.default)
        return true
      },
      (error) => {
        loading.delete(kind)
        throw error
      },
    )
    loading.set(kind, loaded)
  }
  return loaded
}

/**
 * Settles once the page's fonts have: Pele measures each label in the reply's
 * font, and remembers what it measured, so what it measured in a stand-in
 * font while Inter was still coming is forgotten.
 */
export async function fontsSettled() {
  if (!document.fonts || document.fonts.status === 'loaded') return
  await document.fonts.ready
  forgetTextWidths()
}

// ── Drawing ──────────────────────────────────────────────────────────────────

/** A diagram read once, to be laid out again for each width it's given. */
export type Model = ReturnType<typeof parse>

/** Reads a diagram. Throws when the text isn't one Pele can draw. */
export const read = (code: string): Model => parse(code)

export type Fonts = { sans: string; mono: string; size: number }

/**
 * What an agent writes is untrusted: a reply can carry text from any page it
 * read. So no links and no images (an image is a request as soon as it's
 * drawn), no icons or maths (their markup isn't Pele's to filter), and what
 * Pele draws is sanitized again before it reaches the page (CLEAN).
 */
const SAFE = { links: false, images: false } as const satisfies RenderOptions

/** Smaller than this, a diagram's words are too small to read, and one that runs across is turned to run down instead. */
const LEGIBLE = 0.75

/** A flow written to run across, made to run down (while it's written on a phone, the way it most likely ends). */
export const runningDown = (code: string) => code.replace(/^(\s*(?:flowchart|graph)[ \t]+)(?:LR|RL)\b/m, '$1TD')

/** Pele's drawing as markup, laid out for `width`, and whether it was turned to run down. Throws when it can't be drawn. */
export function draw(diagram: string | Model, width: number, fonts: Fonts, ids = 'pele', down = false) {
  const options = {
    ...SAFE,
    maxWidth: width,
    // Fits the frame whatever the diagram's own settings say.
    responsive: true,
    // Its own names for what it refers to inside itself, apart from any other diagram's on the page.
    idPrefix: ids,
    fontFamily: fonts.sans,
    fontFamilyMono: fonts.mono,
    fontSize: fonts.size,
    // As written (Pele would turn a flow on its own below 640 wide, even one that reads fine across).
    autoDirection: false,
  } satisfies RenderOptions
  const turned = { ...options, autoDirection: true, directionBreakpoint: Infinity }
  // (Already running down, while it's written: it stays that way rather than turn back and forth.)
  if (down) return { svg: render(diagram, turned).svg, down: true }
  const across = render(diagram, options)
  if (across.width * LEGIBLE <= width) return { svg: across.svg, down: false }
  // Too wide to read once it's shrunk to fit (a long flow, or any flow on a phone): run down the screen, if that's better.
  const below = render(diagram, turned)
  return below.width < across.width ? { svg: below.svg, down: true } : { svg: across.svg, down: false }
}

export const markup = (diagram: string | Model, width: number, fonts: Fonts, ids = 'pele') => draw(diagram, width, fonts, ids).svg

/**
 * Only what Pele draws with: shapes, text and gradients. Nothing that links,
 * fetches, styles the page, runs or moves, whatever Pele might let through.
 * Nor its roles: the drawing is inside a button named for it. (A test checks
 * every kind Pele draws keeps all the rest.)
 */
export const CLEAN = {
  ALLOWED_TAGS: ['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'title', 'desc', 'defs', 'lineargradient', 'stop'],
  ALLOWED_ATTR: [
    'baseline-shift', 'class', 'cx', 'cy', 'd', 'data-icon', 'data-id', 'dominant-baseline', 'dx', 'dy', 'fill', 'fill-opacity',
    'font-family', 'font-size', 'font-style', 'font-weight', 'gradientunits', 'height', 'id', 'offset', 'opacity', 'points', 'r', 'rx', 'ry',
    'stop-color', 'stop-opacity', 'stroke', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'stroke-opacity', 'stroke-width',
    'style', 'text-anchor', 'text-decoration', 'transform', 'viewbox', 'width', 'x', 'x1', 'x2', 'xml:space', 'y', 'y1', 'y2',
  ],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
}

/** Markup, sanitized, ready to put on the page. Null when nothing's left that's a drawing. */
export function clean(svg: string) {
  const fragment = DOMPurify.sanitize(svg, { ...CLEAN, RETURN_DOM_FRAGMENT: true })
  const drawn = fragment?.firstElementChild
  return drawn instanceof SVGSVGElement ? drawn : null
}

// ── As a picture ─────────────────────────────────────────────────────────────

/** Every colour Pele reads, resolved where the diagram is, so the picture looks exactly like it. */
const COLOURS = [
  '--pele-bg',
  '--pele-fg',
  '--pele-muted',
  '--pele-line',
  '--pele-surface',
  '--pele-surface-alt',
  '--pele-border',
  '--pele-accent',
  '--pele-error',
  '--pele-critical',
  '--pele-fg-on-light',
  '--pele-fg-on-dark',
  ...Array.from({ length: 8 }, (_, i) => `--pele-series-${i + 1}`),
]

/** Inter's alphabets as the page has them (@fontsource-variable/inter), and the letters each is needed for. */
const ALPHABETS: [url: string, letters: RegExp][] = [
  [latin, /[\u0000-\u00ff]/u],
  // (Less what Vietnamese has, so a Vietnamese diagram carries only that.)
  [latinExt, /[\u0100\u0101\u0104-\u010f\u0112-\u0127\u012a-\u0167\u016a-\u019f\u01a2-\u01ae\u01b1-\u024f\u1e00-\u1e9f\u1ef2-\u1eff\u2c60-\u2c7f\ua720-\ua7ff]/u],
  [cyrillic, /[\u0400-\u045f\u0490-\u0491\u04b0-\u04b1]/u],
  [cyrillicExt, /[\u0460-\u052f\u1c80-\u1c8a\u2de0-\u2dff\ua640-\ua69f]/u],
  [greek, /[\u0370-\u03ff]/u],
  [greekExt, /[\u1f00-\u1fff]/u],
  [vietnamese, /[\u0102\u0103\u0110\u0111\u0128\u0129\u0168\u0169\u01a0\u01a1\u01af\u01b0\u1ea0-\u1ef9]/u],
]

const fonts = new Map<string, Promise<string>>()
/** One of Inter's alphabets as a data URL, or '' when it can't be had (it's asked for again next time). */
const fontData = (url: string) => {
  let data = fonts.get(url)
  if (!data) {
    data = fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`${r.status}`)
        return r.blob()
      })
      .then(
        (b) =>
          new Promise<string>((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = () => resolve(String(reader.result))
            reader.onerror = () => reject(reader.error)
            reader.readAsDataURL(b)
          }),
      )
      .catch(() => {
        fonts.delete(url)
        return ''
      })
    fonts.set(url, data)
  }
  return data
}

/**
 * Inter, carried inside the picture (a picture can't reach the page's fonts):
 * the alphabets its words are written in, each a family of its own, listed
 * in turn. (One family split by unicode-range loads each part only once it's
 * needed, after the picture has been taken, so its words would be missing.)
 * A word whose font is late is drawn in the device's own rather than left
 * out (swap).
 */
async function faces(words: string) {
  const wanted = ALPHABETS.map(([url], n) => ({ url, n })).filter(
    ({ n }) => n === 0 || ALPHABETS[n][1].test(words),
  )
  const data = await Promise.all(wanted.map(({ url }) => fontData(url)))
  const rules: string[] = []
  const families: string[] = []
  wanted.forEach(({ n }, i) => {
    if (!data[i]) return
    const family = `'Murmur Inter ${n}'`
    rules.push(`@font-face{font-family:${family};font-weight:100 900;font-display:swap;src:url(${data[i]}) format('woff2')}`)
    families.push(family)
  })
  return { css: rules.join(''), families }
}

/** Within what any phone will draw on a canvas, in all and along each side. */
const MAX_PIXELS = 16_000_000
const MAX_SIDE = 8192

export type Picture = { blob: Blob; size: { w: number; h: number } }

/**
 * The diagram as a PNG, the way it looks in its frame: its ground, its
 * padding, the theme and the agent's colour it has now. Drawn a few times
 * over, so it stays sharp when it's opened full screen and zoomed, and a
 * PNG so it can be saved to Photos or sent anywhere.
 */
export async function picture(svg: SVGSVGElement, frame: HTMLElement, pad: number): Promise<Picture> {
  const box = svg.viewBox.baseVal
  const w = box?.width || svg.clientWidth
  const h = box?.height || svg.clientHeight
  const size = { w: w + pad * 2, h: h + pad * 2 }
  const want = Math.max(3, Math.ceil(window.devicePixelRatio || 1) * 2)
  const scale = Math.min(want, Math.sqrt(MAX_PIXELS / (size.w * size.h)), MAX_SIDE / size.w, MAX_SIDE / size.h)

  const style = getComputedStyle(frame)
  // Colours, read through an element so every var() and color-mix() comes out as one plain colour.
  const probe = document.createElement('span')
  probe.style.display = 'none'
  frame.append(probe)
  const colour = (name: string) => {
    probe.style.color = `var(${name})`
    return getComputedStyle(probe).color
  }
  const vars = COLOURS.map((name) => `${name}:${colour(name)}`)
  const ground = style.backgroundColor
  probe.remove()
  vars.push(`--pele-radius:${style.getPropertyValue('--pele-radius').trim() || '8px'}`)
  const { css, families } = await faces(svg.textContent ?? '')
  vars.push(`--pele-font:${[...families, style.getPropertyValue('--pele-font').trim() || 'sans-serif'].join(',')}`)
  vars.push(`--pele-font-mono:${style.getPropertyValue('--pele-font-mono').trim() || 'monospace'}`)

  const copy = svg.cloneNode(true) as SVGSVGElement
  copy.setAttribute('width', String(w * scale))
  copy.setAttribute('height', String(h * scale))
  copy.setAttribute('style', `${vars.join(';')};${copy.getAttribute('style') ?? ''};max-width:none;width:${w * scale}px;height:${h * scale}px`)
  if (css) {
    // Each family used once, unseen, as a text's first: Chrome loads a text's
    // first family before it takes the picture, and the others only after,
    // too late (a diagram in two alphabets came out with no words at all).
    for (const family of families) {
      const primer = document.createElementNS('http://www.w3.org/2000/svg', 'text')
      primer.setAttribute('fill-opacity', '0')
      primer.setAttribute('style', `font-family:${family}`)
      primer.textContent = '.'
      copy.prepend(primer)
    }
    const face = document.createElementNS('http://www.w3.org/2000/svg', 'style')
    face.textContent = css
    copy.prepend(face)
  }

  const source = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(copy)], { type: 'image/svg+xml' }))
  try {
    const image = new Image()
    image.src = source
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(size.w * scale)
    canvas.height = Math.round(size.h * scale)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('No canvas')
    ctx.fillStyle = ground
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(image, pad * scale, pad * scale, w * scale, h * scale)
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('No picture'))), 'image/png'),
    )
    return { blob, size }
  } finally {
    URL.revokeObjectURL(source)
  }
}
