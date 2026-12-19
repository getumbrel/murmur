import { afterEach, expect, it, vi } from 'vitest'

vi.mock('./restore', () => ({ restorePlace() {}, leavePlace() {}, markPlace() {}, pageTop: () => 0 }))

afterEach(() => vi.unstubAllGlobals())

// Observe the move requested of the browser, including real history traversal.
async function open(path: string, media = '') {
  vi.resetModules()
  const moves: string[] = []
  const entries = [{ path, state: { murmur: 0 } }]
  let at = 0
  let pop: (event: { state: { murmur: number } }) => void
  vi.stubGlobal('location', { pathname: path })
  vi.stubGlobal('scrollY', 0)
  vi.stubGlobal('scrollTo', vi.fn())
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === media }))
  vi.stubGlobal('addEventListener', (name: string, fn: typeof pop) => {
    if (name === 'popstate') pop = fn
  })
  const history = {
    get state() { return entries[at].state },
    replaceState(state: { murmur: number }, _: string, path: string) {
      entries[at] = { path, state }
      location.pathname = path.split('?')[0]
    },
    pushState(state: { murmur: number }, _: string, path: string) {
      entries.length = ++at
      this.replaceState(state, _, path)
    },
    back() { this.go(-1) },
    go(delta: number) {
      at += delta
      location.pathname = entries[at].path.split('?')[0]
      pop({ state: this.state })
    },
  }
  vi.stubGlobal('history', history)
  vi.stubGlobal('document', {
    documentElement: { dataset: {} },
    startViewTransition(update: () => void) {
      moves.push(document.documentElement.dataset.nav!)
      update()
      return { ready: Promise.resolve(), finished: Promise.resolve() }
    },
  })
  return { ...(await import('./transitions')), moves }
}

const chat = '/chat/scout/picnic'
const agent = '/agent/scout'

it.each([chat, '/chat/scout/new', '/group/weekend'])('pushes %s again after coming straight into it and going Home', async (path) => {
  const { navigate, moves, previous } = await open(path)
  navigate('/', { state: 'back' })
  expect(previous()).toBeUndefined()
  navigate(path)
  expect(previous()).toBe('/')
  navigate('/', { state: 'back' })
  history.go(1)
  expect(moves).toEqual(['pop', 'push', 'pop', 'push'])
})

it('distinguishes tapping the same chat in its agent’s list from Back to that chat', async () => {
  const { navigate, moves, upFrom } = await open(chat)
  navigate(agent)
  navigate(chat)
  expect(upFrom(chat)).toBe(agent)
  navigate(agent, { state: 'back' })
  navigate(chat, { state: 'back' })
  expect(moves).toEqual(['push', 'push', 'pop', 'pop'])
})

it('finishes a swipe once, keeping the chosen agent and the next push', async () => {
  const { navigate, moves, backInstantly } = await open('/')
  navigate('/?agent=scout', { state: { homePick: true } })
  navigate(chat)
  backInstantly()
  expect(history.state.state.homePick).toBe(true)
  navigate(chat)
  expect(moves).toEqual(['push', 'push'])
})

it.each([['(prefers-reduced-motion: reduce)', 'fade'], ['(min-width: 840px)', 'pane']])('keeps %s free of slides', async (media, kind) => {
  const { navigate, moves } = await open('/', media)
  navigate(chat)
  history.back()
  expect(moves).toEqual([kind, kind])
})

it('offers the call only once, even on the same chat, and never on a link or a return visit', async () => {
  const fresh = '/chat/default/new'
  const { navigate, takeCallShortcut } = await open(fresh)
  navigate(fresh, { replace: true, call: true })
  expect(location.pathname).toBe(fresh)
  expect(history.state.state).toBeNull()
  expect(takeCallShortcut(1)).toBe(true)
  expect(takeCallShortcut(1)).toBe(false)

  navigate(fresh + '?call=1', { replace: true })
  expect(takeCallShortcut(2)).toBe(false)
  navigate(fresh, { replace: true, call: true })
  history.go(0)
  expect(takeCallShortcut(3)).toBe(false)
  expect(takeCallShortcut(4)).toBe(false)
})
