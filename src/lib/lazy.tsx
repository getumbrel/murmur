import { lazy, Suspense, type ComponentProps, type JSXElementConstructor, type ReactNode } from 'react'
import { served } from './anew'
import { Contained } from './contained'

/**
 * Asks for what's needed on screen until it comes: a connection that dropped is soon back. Only Murmur itself saying no,
 * twice, ends it: the page is from before an update, and its parts have gone from the server.
 */
async function insist<T>(ask: () => Promise<T>) {
  for (let refused = 0, wait = 500; ; wait = Math.min(wait * 2, 8000)) {
    try {
      return await ask()
    } catch (error) {
      if (!(await served())) await new Promise((done) => setTimeout(done, wait))
      else if (refused++) throw error
    }
  }
}

/**
 * A component split out of the main bundle, so the first open of the app only
 * downloads and runs what the first screen needs. `preload()` fetches it ahead
 * of need; once it has arrived it renders straight away without suspending, so
 * a view transition never captures a loading state. Until then, and when it
 * can't be drawn, it shows `fallback`. Without one it's up to the nearest
 * <Suspense> and <Contained>.
 */
export function lazyComponent<C extends JSXElementConstructor<any>>(
  load: () => Promise<C>,
  fallback?: (props: ComponentProps<C>) => ReactNode,
) {
  let loaded: C | undefined
  let pending: Promise<C> | undefined
  const preload = () =>
    (pending ??= load().then(
      (component) => (loaded = component),
      (err) => {
        pending = undefined // a dropped connection shouldn't stick
        throw err
      },
    ))
  const Lazy = lazy(() => insist(preload).then((component) => ({ default: component })))
  function Component(props: ComponentProps<C>) {
    const Ready = (loaded ?? Lazy) as JSXElementConstructor<ComponentProps<C>>
    if (!fallback) return <Ready {...props} />
    return (
      <Contained fallback={fallback(props)} of={props}>
        <Suspense fallback={fallback(props)}>
          <Ready {...props} />
        </Suspense>
      </Contained>
    )
  }
  return Object.assign(Component, { preload, ready: () => !!loaded })
}

/** Preloads components once the page has settled after starting. */
export function preloadWhenIdle(...components: { preload: () => Promise<unknown> }[]) {
  const go = () => components.forEach((c) => void c.preload().catch(() => {}))
  setTimeout(() => ('requestIdleCallback' in window ? requestIdleCallback(go, { timeout: 2000 }) : go()), 1500)
}
