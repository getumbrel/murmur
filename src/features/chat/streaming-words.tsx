import { memo, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import type { Element, ElementContent, Root } from 'hast'

// A 2px lift and a fade. Keep even a whole paragraph arriving at once
// within the same short stagger as words arriving one by one.
export const animation = {
  animation: 'murmur',
  duration: 140,
  easing: 'cubic-bezier(.16,1,.3,1)',
  sep: 'word',
  stagger: 16,
  maxBacklogMs: 160,
} as const

type Entrance = { at: number; delay: number }
type Run = { text: string; fresh: Entrance[] }
type WordNode = Element & { run: Run }

// Streamdown gives even the words already on screen a span, with a
// duration of zero. Join neighbouring words before they reach React.
// Leave links, emphasis, line breaks and other inline elements in place.
export function gatherWords() {
  function walk(node: Root | Element) {
    const children: ElementContent[] = []
    let run: Run | undefined
    for (const child of node.children) {
      if (
        child.type === 'element' && child.tagName === 'span' && child.properties['data-sd-animate'] &&
        typeof child.properties.style === 'object' && child.properties.style !== null &&
        child.children.length === 1 && child.children[0].type === 'text'
      ) {
        if (!run) {
          run = { text: '', fresh: [] }
          children.push({ type: 'element', tagName: 'words', properties: {}, children: [], run } as WordNode)
        }
        const style = child.properties.style as unknown as Record<string, string>
        if (style['--sd-duration'] !== '0ms') {
          const delay = Math.min(animation.maxBacklogMs, parseFloat(style['--sd-delay']) || 0)
          run.fresh.push({ at: run.text.length, delay })
        }
        run.text += child.children[0].value
      } else {
        run = undefined
        if (child.type === 'element') walk(child)
        children.push(child as ElementContent)
      }
    }
    node.children = children
  }
  return walk
}

type Entering = Entrance & { until: number }

// A word keeps its place and its clock until it has landed, even if
// another piece of that word arrived in the meantime.
export const Words = memo(function Words({ run }: { run: Run }) {
  const previous = useRef<Entering[]>([])
  const [settled, setSettled] = useState<Run>()
  const { text, fresh } = run
  const now = performance.now()
  const entering = settled === run ? [] : [
    ...previous.current.filter((e) => e.until > now && e.at < (fresh[0]?.at ?? text.length)),
    ...fresh.map((e) => ({ ...e, until: now + e.delay + animation.duration })),
  ]
  useLayoutEffect(() => {
    previous.current = entering
    const last = entering.at(-1)
    if (!last) return
    const timer = setTimeout(() => setSettled(run), last.until - now)
    return () => clearTimeout(timer)
  }, [run, settled])

  if (!entering.length) return text
  return (
    <>
      {text.slice(0, entering[0].at)}
      {entering.map(({ at, delay }, i) => (
        <span key={at} data-sd-animate="" style={{ '--sd-delay': delay + 'ms' } as CSSProperties}>
          {text.slice(at, entering[i + 1]?.at)}
        </span>
      ))}
    </>
  )
}, (a, b) => !b.run.fresh.length && a.run.text === b.run.text)

export function wordRun(node: unknown) {
  const run = (node as WordNode).run
  return run && <Words run={run} />
}
