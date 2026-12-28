// What's asked of the app's page. Each of these is sent there as its own source (`page` in device.ts), so it can use
// nothing from outside itself.

/** Something on the page, by its middle, in the page's own pixels from the top left of what's on screen. */
export type Box = { x: number; y: number; width: number; height: number }

/**
 * What says `words`, where a person would press it: a button or a field by its name (or how that begins), or any text.
 * The best match wins, exact words before a part of some, and what can be pressed before what can't. What's hidden or
 * covered doesn't count. With `reach`, what's scrolled out of sight is brought into view, and found the next time.
 */
export function whereIs(words: string, reach: boolean): Box | undefined {
  const tidy = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').replace(/’/g, "'").trim().toLowerCase()
  const wanted = tidy(words)
  const how = (text: string) => (text === wanted ? 3 : text.startsWith(wanted) ? 2 : text.includes(wanted) ? 1 : 0)
  const pressed = 'a, button, input, textarea, select, summary, label, [role], [contenteditable], [tabindex]'
  const found: { el: Element; rank: number }[] = []
  for (const el of document.body.querySelectorAll('*')) {
    const text = how(tidy(el.textContent))
    // Nobody sees a name, so what's somewhere inside one isn't what's meant.
    const name = Math.max(...['aria-label', 'placeholder', 'title', 'alt'].map((given) => how(tidy(el.getAttribute(given)))).map((much) => (much > 1 ? much : 0)))
    // Its parents have the same words: the one closest to them is meant.
    const inside = text > name && [...el.children].some((child) => how(tidy(child.textContent)) >= text)
    const best = Math.max(text, name)
    if (best && !inside) found.push({ el, rank: best * 2 + (el.closest(pressed) ? 1 : 0) })
  }
  // What's left of the window above a phone's keyboard.
  const { offsetLeft, offsetTop, width: across, height: down } = visualViewport!
  let away: { el: Element; rank: number } | undefined
  for (const { el, rank } of found.sort((a, b) => b.rank - a.rank)) {
    // A better match that's scrolled out of sight is the one that's meant.
    if (reach && away && rank < away.rank) break
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
    const { left, top, width, height } = el.getBoundingClientRect()
    if (!width || !height) continue
    const [x, y] = [left + width / 2 - offsetLeft, top + height / 2 - offsetTop]
    if (x < 0 || y < 0 || x >= across || y >= down) {
      away ??= { el, rank }
      continue
    }
    const there = document.elementFromPoint(left + width / 2, top + height / 2)
    // While one page gives way to another, everything is under a picture of the two, and nothing can be pressed.
    if (there && there !== document.documentElement && (el.contains(there) || there.contains(el))) return { x, y, width, height }
  }
  if (reach) away?.el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
}

/**
 * All that can be read on it, once it's on the screen, nothing is on its way to where it's going, and what's in sight
 * has its pictures and no placeholders any more. What goes on for ever, like a Buddy breathing, doesn't count.
 */
export function atRest() {
  // The first time a machine opens it, it can be there for seconds before any of it is drawn.
  const drawn = performance.getEntriesByName('first-contentful-paint').length > 0
  const moving = document.getAnimations().some((one) => one.playState === 'running' && one.effect?.getComputedTiming().endTime !== Infinity)
  const coming = [...document.querySelectorAll('img, .skeleton')].some((one) => {
    const { top, bottom, left, right, width } = one.getBoundingClientRect()
    return !(one as HTMLImageElement).complete && width && top < innerHeight && bottom > 0 && left < innerWidth && right > 0
  })
  // Murmur's opening has its words all along, and shows them once its flock has landed.
  const words: string[] = []
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  while (texts.nextNode()) {
    const { nodeValue, parentElement } = texts.currentNode
    if (nodeValue!.trim() && parentElement!.checkVisibility({ opacityProperty: true, visibilityProperty: true })) words.push(nodeValue!)
  }
  return drawn && !moving && !coming && words.join('\n')
}

/** Everything it says, and where. */
export function read() {
  return `${location.pathname}\n\n${document.body.innerText}`
}

/** There's a field being written in. */
export function writing() {
  return Boolean(document.activeElement?.matches('input, textarea, [contenteditable=""], [contenteditable="true"]'))
}

/** Types into it. */
export function write(text: string) {
  document.execCommand('insertText', false, text)
}
