// What the Buddies wear from 25 December to 6 January, when homes take their
// tree down: a Santa hat, an elf's with a bell, a bobble hat and scarf, or
// antlers and a red nose. Each agent has its own, by the calendar of the device
// in your hand. Nothing turns it on, and nothing says so. Where the phones draw
// a Buddy themselves they draw the same (BuddyChristmas in ios/ and android/).
//
// Every piece is one picture, drawn round (0, 0), the middle of the top of the
// head, in the units of the Buddy's own 100 box, for a head that leans right.
// It's lit like the Buddy: warm from the upper left, a cool shadow under it.

import { useClock } from '@/lib/use-clock'

const isChristmas = () => {
  const now = new Date(), month = now.getMonth(), day = now.getDate()
  return month === 11 ? day >= 25 : month === 0 && day <= 6
}
/** Whether to dress up, as the day it is here says; it changes by itself at midnight. */
export const useChristmas = () => useClock(isChristmas)

type Tones = [light: string, own: string, deep: string]
const RED: Tones = ['oklch(.74 .16 27)', 'oklch(.6 .225 27)', 'oklch(.45 .175 22)']
const GREEN: Tones = ['oklch(.74 .14 150)', 'oklch(.55 .13 155)', 'oklch(.39 .09 160)']
const WOOL: Tones = ['#fff', 'oklch(.965 .016 85)', 'oklch(.86 .026 70)']
const FUR: Tones = ['#fff', 'oklch(.975 .006 80)', 'oklch(.85 .024 285)']
const GOLD: Tones = ['oklch(.96 .08 98)', 'oklch(.84 .15 86)', 'oklch(.63 .13 68)']
const HORN: Tones = ['oklch(.77 .085 70)', 'oklch(.63 .095 62)', 'oklch(.46 .08 50)']
const SHADOW = 'oklch(.28 .12 285)'

/** A colour to paint with: lit at (x, y), in shadow `r` away from there. */
const lit = (id: string, [light, own, deep]: Tones, x: number, y: number, r: number) =>
  `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${x}" cy="${y}" r="${r}"><stop stop-color="${light}"/><stop offset=".38" stop-color="${own}"/><stop offset="1" stop-color="${deep}"/></radialGradient>`
const line = (d: string, paint: string, width: number, more = '') =>
  `<path d="${d}" fill="none" stroke="${paint}" stroke-width="${width}" stroke-linecap="round" ${more}/>`
/** Light and shadow lying on something, without an edge. */
const SOFT =
  '<filter id="soft" x="-40" y="-30" width="80" height="110" filterUnits="userSpaceOnUse"><feGaussianBlur stdDeviation="1.3"/></filter>'
const soft = (opacity: number) => `opacity="${opacity}" filter="url(#soft)"`
/** A ball of fur: a round one with nine smaller ones round its edge (dots so close that they touch). */
const bobble = (x: number, y: number, r: number) =>
  `<circle cx="${x}" cy="${y}" r="${r * 0.7}" fill="url(#ball)" stroke="url(#ball)" stroke-width="${r * 0.64}" stroke-linecap="round" stroke-dasharray="0 ${((r * 1.4 * Math.PI) / 9).toFixed(3)}"/>`

/** The line a hat's edge lies on, round the head, and the shadow it throws on the forehead. */
const EDGE = 'M-26.7 12.6Q0-3.2 26.7 12.6'
const BROW = line('M-21 14.6Q0 4 21 14.6', SHADOW, 6.5, soft(0.34))

/** A pointed hat, up to where it folds over. */
const CONE = `<path d="M-24.4 11C-24.4-4-13-19.8 4-20C15.5-20 22-7 24.4 11Q0-3-24.4 11Z" fill="url(#cloth)"/>
<path d="M-3-10.6C6-11 15-9.5 22.6-2L24 10C19 7.4 16.6 4 13.4-.5C9.6-5.6 4-8.6-3-10.6Z" fill="${SHADOW}" ${soft(0.34)}/>
<ellipse cx="-9.6" cy="-6.6" rx="7.4" ry="2.9" transform="rotate(-52-9.6-6.6)" fill="#fff" ${soft(0.3)}/>`
/** What folds over: round where it meets the rest, so it can swing there and never show a seam. */
const FOLD = `<path d="M-4.2-13.6C-3-18.2 0-20 4-20C15-20.6 25.6-17.4 31.6-8.2L27.2-3.4C22.6-8 14-7.4 6-8.6C1-9.4-3-11-4.2-13.6Z" fill="url(#cloth)"/>
${line('M4-18C13-18.4 21-16 27-9.6', '#fff', 2, soft(0.26))}`

const KNITTED = 'M-25.8 11C-26.4-5-15-14.6 0-14.6C15-14.6 26.4-5 25.8 11Q0-3-25.8 11Z'

/** A hat, and the part of it that swings. */
type Hat = { hat: string; tip: string }

const SANTA: Hat = {
  hat: `<defs>${SOFT}${lit('cloth', RED, -7, -13, 40)}${lit('fur', FUR, -18, -4, 56)}</defs>${BROW}${CONE}
${line(EDGE, 'url(#fur)', 7)}${line(EDGE, 'url(#fur)', 9.8, 'stroke-dasharray="0 6.38"')}`,
  tip: `<defs>${SOFT}${lit('cloth', RED, -7, -13, 40)}${lit('ball', FUR, 29.4, -7.4, 9)}</defs>${FOLD}${bobble(31, -5, 5.7)}`,
}

const ELF: Hat = {
  hat: `<defs>${SOFT}${lit('cloth', GREEN, -7, -13, 40)}${lit('cuff', RED, -12, 0, 42)}</defs>${BROW}${CONE}
<path d="M-27.8 9.3Q0-7.2 27.8 9.3L28.4 15.2L26.6 13.6L21.3 17L16 8.6L10.7 13.3L5.35 5.9L0 12L-5.35 5.9L-10.7 13.3L-16 8.6L-21.3 17L-26.6 13.6L-28.4 15.2Z" fill="url(#cuff)" stroke="url(#cuff)" stroke-width="1.8" stroke-linejoin="round"/>`,
  tip: `<defs>${SOFT}${lit('cloth', GREEN, -7, -13, 40)}${lit('ball', GOLD, 29.2, -6.8, 7.4)}</defs>${FOLD}
<circle cx="31" cy="-5" r="4.8" fill="url(#ball)"/>${line('M27.7-4.3Q31-3.4 34.3-4.3M31-3.7V-1.4', 'oklch(.42 .09 55)', 1)}`,
}

const BOBBLE: Hat = {
  hat: `<defs>${SOFT}${lit('cloth', RED, -7, -13, 40)}${lit('cuff', WOOL, -12, 0, 46)}<clipPath id="knitted"><path d="${KNITTED}"/></clipPath></defs>${BROW}
<path d="${KNITTED}" fill="url(#cloth)"/>
${line('M-28 1.6L-22.4-3.8L-17-4L-11.6-9.6L-6-7.6L0-11.8L6-7.6L11.6-9.6L17-4L22.4-3.8L28 1.6', WOOL[1], 2.6, 'stroke-linejoin="round" clip-path="url(#knitted)"')}
<ellipse cx="-12" cy="-4.6" rx="7" ry="2.6" transform="rotate(-44-12-4.6)" fill="#fff" ${soft(0.26)}/>
${line(EDGE, 'url(#cuff)', 9.4)}<path d="${EDGE}" fill="none" stroke="oklch(.68 .04 60)" stroke-width="5.8" stroke-dasharray="1 4.1" stroke-dashoffset="-1.4" opacity=".4"/>`,
  tip: `<defs>${lit('ball', FUR, -1.8, -20.2, 10)}</defs>${bobble(0, -17.6, 6.2)}`,
}

const ANTLER = line('M9 5C9.6-4 13.4-9.4 20.5-14.4M12-5C10-9 9.4-12 9.8-16.4M16.6-11C20.6-9 23.6-7.8 27.4-8.2', 'url(#horn)', 5.4)
const ANTLERS = `<defs>${lit('horn', HORN, -14, -18, 44)}</defs>${ANTLER}<g transform="scale(-1 1)">${ANTLER}</g>`

/** A scarf: round the middle and tied, and the end of it that hangs. */
type Scarf = { round: string; end: string }

const scarf = (wool: Tones): Scarf => ({
  round: `<defs>${SOFT}${lit('wool', wool, -16, 42, 58)}${lit('knot', wool, 10, 48, 18)}</defs>
${line('M-30 53.6Q0 66 30 53.6', SHADOW, 4.4, soft(0.34))}
<path d="M-32.6 44.6C-16 50.6 16 50.6 32.6 44.6Q33.6 48 32.8 51.4C16 58.8-16 58.8-32.8 51.4Q-33.6 48-32.6 44.6Z" fill="url(#wool)" stroke="url(#wool)" stroke-width="3" stroke-linejoin="round"/>
${line('M-31.6 48.4C-16 54.6 16 54.6 31.6 48.4', SHADOW, 0.9, 'opacity=".3"')}${line('M-26 45.8Q-14 49.2-2 49.8', '#fff', 2, soft(0.28))}
${line('M9 57.6Q14 59.6 19 57', SHADOW, 4, soft(0.4))}<rect x="7.6" y="47.4" width="12.4" height="11.4" rx="5.2" transform="rotate(-7 13.8 53)" fill="url(#knot)"/>`,
  end: `<defs>${lit('hanging', wool, 4, 50, 40)}</defs>
${line('M11.6 72v3.6M14 71.6l.3 3.6M16.4 71l.5 3.6M18.8 70.4l.7 3.6M20.6 69.8l.9 3.5', wool[1], 1.5)}
<path d="M9 54L18.6 52.8L21 69.6L10.8 72Z" fill="url(#hanging)" stroke="url(#hanging)" stroke-width="2.6" stroke-linejoin="round"/>
<path d="M8.6 62.6L21.2 60.8M9.4 68L22 66.2" stroke="${WOOL[1]}" stroke-width="2.6"/>`,
})

/** Antlers come with a red nose, which the face draws itself: it goes where the eyes go. A scarf goes with some of them (`both`). */
type Outfit = { hat?: Hat; antlers?: string; scarf: Scarf; both?: boolean }
const OUTFITS: Outfit[] = [
  { antlers: ANTLERS, scarf: scarf(GREEN), both: true },
  { hat: SANTA, scarf: scarf(RED) },
  { hat: BOBBLE, scarf: scarf(RED), both: true },
  { hat: ELF, scarf: scarf(GREEN) },
]

/** An agent's own, by the last of the numbers its seed gives (`phase` in buddy.tsx, from 0 to 1). */
export const outfitFor = (phase: number) => OUTFITS[Math.floor(phase * OUTFITS.length)]

const pictures = new Map<string, string>()
/** A piece as an image, showing `box` of it. */
export function picture(piece: string, box: string) {
  let image = pictures.get(piece)
  if (!image) {
    image = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}">${piece}</svg>`)}`
    pictures.set(piece, image)
  }
  return image
}
