
// Meet Murmur, in the app: a first run opens on the web app's own welcome (the
// murmuration, then "Meet Murmur" and Connect my Murmur), and that's remembered
// here, in the page's own storage, so it's once per device. Then the way in:
// the mark is carried up into the lockup at the top of the page while
// "murmur" fades in beside it, the words change and where the code is rises
// where the mark was. One mark the whole way: the welcome's own, until the
// moment it lands on the lockup's and gives way to it. With reduced motion, a fade.

const MET = 'murmur:met'

/** This device has met Murmur: it's been through Meet Murmur, or has had a Murmur of its own. */
export function metBefore() {
  try {
    return localStorage.getItem(MET) === '1'
  } catch {
    // Storage that can't be read: nothing to say it's been met, so it's met now, as for the first time.
    return false
  }
}

export function markMet() {
  try {
    localStorage.setItem(MET, '1')
  } catch {
    // Kept nowhere: the next first launch is a first run again, which is no harm.
  }
}

/**
 * The glide: a spring with no bounce (it settles into the lockup rather than overshooting it), about 0.8s to all but
 * there. Its clock is its own and counts frames as they're drawn, never more than a frame's worth at a time: a frame the
 * device is slow to draw slows the mark for that moment, and it never jumps ahead to catch up.
 */
/** The reduced-motion way in: a crossfade, as short as reduced motion asks for. */
const CROSSFADE_MS = 150

/** A plain ease-in-out from 0 to 1 over `ms`, on its own rAF clock, for the crossfade. */
function tween(ms: number, step: (p: number) => void) {
  let raf = 0
  let start = 0
  let done: () => void = () => {}
  const finished = new Promise<void>((resolve) => (done = resolve))
  const frame = (now: number) => {
    start ||= now
    const x = Math.min(1, (now - start) / ms)
    step(x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2)
    if (x >= 1) return done()
    raf = requestAnimationFrame(frame)
  }
  raf = requestAnimationFrame(frame)
  return { finished, stop: () => cancelAnimationFrame(raf) }
}

const STIFF = 9.5
const SETTLED = 0.95
const LONGEST_STEP = 1 / 40

function glideOn(step: (p: number) => void) {
  let raf = 0
  let last = 0
  let t = 0
  let done: () => void = () => {}
  const finished = new Promise<void>((resolve) => (done = resolve))
  const frame = (now: number) => {
    if (last) t += Math.min((now - last) / 1000, LONGEST_STEP)
    last = now
    const over = t >= SETTLED
    step(over ? 1 : 1 - (1 + STIFF * t) * Math.exp(-STIFF * t))
    if (over) return done()
    raf = requestAnimationFrame(frame)
  }
  raf = requestAnimationFrame(frame)
  return { finished, stop: () => cancelAnimationFrame(raf) }
}

/**
 * Carries Meet Murmur's mark (`mark`, inside `welcome`) up into the lockup on
 * the page now under it (`page`), and brings in the rest of the lockup and the
 * page's foot. Call it once both are laid out and before they're painted
 * (a layout effect), so nothing shows for a frame in the wrong place. Calls
 * `landed` when the welcome can go; returns a way to stop.
 */
export function carryMark({
  welcome,
  mark,
  page,
  reduced,
  landed,
}: {
  welcome: HTMLElement
  mark: HTMLElement | null
  page: HTMLElement
  reduced: boolean
  landed: () => void
}) {
  const lockup = page.querySelector<SVGElement>('.murmur-wordmark-mark')
  const word = page.querySelector<HTMLElement>('.murmur-wordmark-word')
  const link = page.querySelector<HTMLElement>('[data-frame-link]')
  const foot = page.querySelector<HTMLElement>('[data-frame-sign]')
  const running: { stop(): void }[] = []
  let frame = 0
  /**
   * Starts once the page under it has been drawn: the frame that lays it out is the slow one, and a move begun before it
   * would lose its first steps to it and jump.
   */
  const soon = (start: () => void) => {
    frame = requestAnimationFrame(() => (frame = requestAnimationFrame(start)))
  }
  let over = false
  // The title and the line, held at the start of their rise (frame.tsx): let go once, and they rise from there.
  let spoken = false
  const speak = () => {
    if (spoken) return
    spoken = true
    for (const words of page.querySelectorAll<HTMLElement>('[data-arrive-words]')) words.style.animationPlayState = 'running'
  }
  const land = () => {
    if (over) return
    over = true
    speak()
    landed()
  }

  // Reduced motion, or nothing to carry: one crossfade. Meet Murmur fades out as the page under it fades in, on the
  // same clock and curve, written straight to both every frame and left at its end (so nothing can spring back for a
  // frame when it's over), and Meet Murmur is hidden in the same frame it reaches nothing.
  if (reduced || !mark || !lockup) {
    speak()
    page.style.opacity = '0'
    soon(() => {
      const fade = tween(CROSSFADE_MS, (p) => {
        welcome.style.opacity = String(1 - p)
        page.style.opacity = String(p)
      })
      running.push(fade)
      void fade.finished.then(() => {
        welcome.style.visibility = 'hidden'
        page.style.opacity = ''
        land()
      })
    })
    return () => {
      cancelAnimationFrame(frame)
      running.forEach((a) => a.stop())
      page.style.opacity = ''
    }
  }

  // Where the mark sits (the middle of its own box, which it's carried out of) and where it's going, read afresh every
  // frame of the way: if anything settles under either while it travels (a font, a bar), it still lands exactly.
  const home = mark.parentElement ?? mark
  const middle = (r: DOMRect) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 })
  const size = mark.offsetHeight
  // The lockup's own mark waits for this one; the word, the quiet link and the signature come in as it travels.
  lockup.style.opacity = '0'
  if (word) word.style.opacity = '0'
  if (link) link.style.opacity = '0'
  // Where Meet Murmur's signature sits exactly where the page's does (a phone), it simply stays: the page's is the same
  // words in the same place, so the welcome's steps aside unseen. Elsewhere one fades out as the other fades in.
  const theirs = welcome.querySelector<HTMLElement>('.by-umbrel')
  const ours = foot?.querySelector<HTMLElement>('.by-umbrel')
  const a = theirs?.getBoundingClientRect()
  const b = ours?.getBoundingClientRect()
  const same = !!a && !!b && Math.abs(a.left - b.left) < 1 && Math.abs(a.top - b.top) < 1
  if (same && theirs) theirs.style.visibility = 'hidden'
  else if (foot) foot.style.opacity = '0'

  mark.style.transformOrigin = '50% 50%'
  let worded = false
  soon(() => {
    // The rest of the page's foot comes in as the mark sets off, on stylesheet keyframes (shell.css), each the one
    // owner of its fade from its first frame.
    if (link) fadeIn(link, 300)
    if (!same && foot) fadeIn(foot, 200)
    const glide = glideOn((p) => {
      const from = middle(home.getBoundingClientRect())
      const box = lockup.getBoundingClientRect()
      const to = middle(box)
      const scale = 1 + (box.height / size - 1) * p
      mark.style.transform = `translate(${((to.x - from.x) * p).toFixed(2)}px, ${((to.y - from.y) * p).toFixed(2)}px) scale(${scale.toFixed(4)})`
      // Where the mark really is now, not where the clock says it should be: the words wait for it to be past them.
      const now = mark.getBoundingClientRect()
      if (!spoken) {
        const first = page.querySelector<HTMLElement>('[data-arrive-words]')
        // (Held 8px down at the start of their rise: their resting top is 8px higher.)
        if (!first || now.bottom < first.getBoundingClientRect().top - 8 - 6) speak()
      }
      // "murmur" comes in beside the mark once it's all but there, so it never slides in under it.
      if (!worded && word && p > 0.9) {
        worded = true
        word.style.opacity = ''
        word.style.animation = 'lockup-word 400ms cubic-bezier(0.16, 1, 0.3, 1) both'
      }
    })
    running.push(glide)
    void glide.finished.then(() => {
      // Landed: in one frame, the lockup's mark is there and the welcome's isn't.
      lockup.style.opacity = ''
      mark.style.visibility = 'hidden'
      if (word && !worded) word.style.opacity = ''
      land()
    }, land)
  })

  return () => {
    cancelAnimationFrame(frame)
    running.forEach((r) => r.stop())
    // (Landed, everything is already as it rests. Stopped on the way, nothing is left hidden.)
    if (over) return
    speak()
    lockup.style.opacity = ''
    if (word) word.style.opacity = ''
    if (link) link.style.opacity = ''
    if (foot) foot.style.opacity = ''
  }
}

/** Fades an element in on a stylesheet keyframe (shell.css, shell-fade), from its first frame, after `delay` ms. */
function fadeIn(el: HTMLElement, delay: number) {
  el.style.opacity = ''
  el.style.animation = `shell-fade 400ms cubic-bezier(0.16, 1, 0.3, 1) ${delay}ms both`
}
