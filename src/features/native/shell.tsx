import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/ui/button'
import type { BuddyState } from '@/ui/buddy'
import { haptic } from '@/lib/haptics'
import { native, type MurmurNative } from '@/lib/native'
import { usePrefersReducedMotion } from '@/lib/use-media'
import { useShape } from '@/lib/shape'
import { Welcome } from '@/features/onboarding/welcome'
import { AddressField } from './address'
import { codeHeld, framed, fromScan, looked, looksNow, scanFrom, screenOf, sendCode, startOf, tidyAddress, type Screen, type Search, type View } from './flow'
import { FoundCards, OpenButton } from './found'
import { Frame, QuietLink } from './frame'
import { carryMark, markMet, metBefore } from './meet'
import { Note } from '@/features/connection/fields'
import { problemOf, relay, type Found, type Problem, type RelayState } from './relay'
import { HOLD_MS, Scanner, useCamera, useCanScan } from './scanner'
import { ThisDevice } from './this-device'
import { openProblem, scanWords, screenWords, switchWords, welcomeWords } from './words'

// The app's own page (iPhone or Android): what the relay inside the app shows when there's
// no Murmur to show. The very first time, it's Meet Murmur (the murmuration,
// then Find my Murmur), and nothing is looked for until that's pressed, so the
// device's question about the network comes because the person asked for
// something. Every other time it looks at once, with nothing to press: on most
// networks the next thing on screen is "On your Umbrel" and a button. It also
// stands in for a Murmur that isn't answering, and it's where Murmur's
// Settings sends someone who wants this device to open a different one.
//
// It's bundled into the app (npm run ios:shell, android:shell) and talks only to the relay
// (relay.ts). /native.html shows every screen in a browser, against answers
// made up in mock.ts.

/** Resolves once the page is in front (at once if it is). */
const seen = () =>
  new Promise<void>((resolve) => {
    if (!document.hidden) return resolve()
    const onShow = () => {
      if (document.hidden) return
      document.removeEventListener('visibilitychange', onShow)
      resolve()
    }
    document.addEventListener('visibilitychange', onShow)
  })

/** Looking stays up at least this long, so a quick answer doesn't flash a screen past. */
const LOOK_MS = 800
/** Found: the Buddy is glad this long before it makes way for the card (which is at rest well inside a second). */
const GLAD_MS = 420
/** How long the camera's screen takes to fade out (shell.css, scan-out). */
const SCAN_OUT_MS = 230
/** How long the camera's screen waits for the camera before it comes up anyway. */
const CAMERA_WAIT_MS = 350
/** The lockup's hop, landed: then the app opens the Murmur. */
const HOP_MS = 600

export type ShellProps = {
  /** The app's bridge. The playground passes a stand-in. */
  bridge?: MurmurNative
  /** Playground only: start on a given screen. `met`: whether this device has met Murmur, in place of what it remembers. */
  initial?: { view?: View; address?: string; problem?: Problem | 'unknown'; opened?: string; met?: boolean }
}

export function Shell({ bridge = native, initial }: ShellProps) {
  // Undefined until the relay has said where things stand; null if it couldn't.
  const [state, setState] = useState<RelayState | null>()
  useEffect(() => {
    let live = true
    relay.state().then(
      (answer) => live && setState(answer),
      () => live && setState(null),
    )
    return () => {
      live = false
    }
  }, [])
  // It answers from this device, at once: nothing worth drawing in between.
  if (state === undefined) return <div className="min-h-dvh bg-bg" />
  return <Flow state={state} bridge={bridge} initial={initial} />
}

/** How each screen's Buddy is doing. The screens without one have something of their own to show. */
const HEROES: Partial<Record<Screen, BuddyState>> = {
  looking: 'working',
  nothing: 'idle',
  'not-allowed': 'waiting',
  'cant-reach': 'offline',
  // It needs the person: only they know whether the Umbrel was reset.
  changed: 'waiting',
  // So does a code for another Murmur: only they know whether it's theirs.
  switch: 'waiting',
  // And the camera, when the device won't let Murmur use it: only they can allow it.
  'camera-denied': 'waiting',
  'camera-unavailable': 'idle',
}

function Flow({ state, bridge, initial }: { state: RelayState | null; bridge?: MurmurNative; initial?: ShellProps['initial'] }) {
  const reduced = usePrefersReducedMotion()
  const device = state?.app.device
  // The Murmur this device opens. Forgetting it leaves none.
  const [server, setServer] = useState(state?.server ?? null)
  // Where the person is, and how they got there: Back goes down the stack.
  // A code scanned with the Camera, or opened from a link, arrives in the address (AppModel.take): it's entered as if pasted,
  // or asked about first when this device already has a Murmur (codeLands).
  const [linked] = useState(() => new URLSearchParams(location.search).get('code') ?? undefined)
  const [stack, setStack] = useState<View[]>(() =>
    startOf(state, { linked: !!linked, met: initial?.met ?? metBefore(), first: initial?.view }),
  )
  const view = stack[stack.length - 1]
  const [step, setStep] = useState(0)
  const go = (next: View[] | ((stack: View[]) => View[])) => {
    setStack(next)
    setStep((n) => n + 1)
  }
  // A device that has had a Murmur has met Murmur, whatever happens to it next (Forget, say).
  useEffect(() => {
    if (state?.server) markMet()
  }, [state])

  // ── Meeting Murmur ──

  // Find my Murmur pressed: the search is under it, and Meet Murmur is leaving, its mark on its way up into the lockup.
  const [leaving, setLeaving] = useState(false)
  const welcome = useRef<HTMLDivElement>(null)
  const welcomeMark = useRef<HTMLDivElement>(null)
  const page = useRef<HTMLDivElement>(null)
  // Looking waits for the mark to land: the system's question about the network comes then, over a Buddy already
  // looking, not over the glide.
  const [landing, setLanding] = useState(false)
  const findMine = () => {
    markMet()
    setLeaving(true)
    setLanding(true)
    go(['search'])
  }
  useLayoutEffect(() => {
    if (!leaving || !welcome.current || !page.current) return
    return carryMark({
      welcome: welcome.current,
      mark: welcomeMark.current,
      page: page.current,
      reduced,
      landed: () => {
        setLeaving(false)
        setLanding(false)
      },
    })
  }, [leaving])

  // ── Opening ──

  // The Murmur being connected to, by its origin (or the address as typed), and whether it has been.
  const [opening, setOpening] = useState(initial?.opened)
  const [opened, setOpened] = useState(!!initial?.opened)
  const [note, setNote] = useState<{ origin: string; words: string }>()
  const busy = !!opening

  /** It's this device's Murmur now: the two in the lockup hop, and once they've landed the app opens it. */
  const arrive = () => {
    setOpened(true)
    haptic('success')
    setTimeout(() => location.replace('/'), reduced ? 0 : HOP_MS)
  }

  const open = async (found: Found) => {
    if (busy) return
    setOpening(found.origin)
    setNote(undefined)
    try {
      await relay.connect(found.origin)
      arrive()
    } catch (e) {
      setOpening(undefined)
      haptic('warning')
      setNote({ origin: found.origin, words: openProblem(problemOf(e), found, device) })
    }
  }

  // ── Looking ──

  const [search, setSearch] = useState<Search>({ is: 'looking' })
  const round = useRef(0)
  // Found while the Buddy was on screen looking: it's glad for a beat, then makes way for the card.
  const [glad, setGlad] = useState(false)
  const showing = useRef(view)
  showing.current = view
  const gladFor = useRef(0)
  const look = useCallback(async () => {
    const mine = ++round.current
    setSearch({ is: 'looking' })
    setGlad(false)
    setNote(undefined)
    const [answer] = await Promise.all([relay.find().catch(() => undefined), new Promise((r) => setTimeout(r, LOOK_MS))])
    // Asked again since: that answer is the one to show.
    if (round.current !== mine) return
    const now = looked(answer)
    setSearch(now)
    if (now.is === 'found' && showing.current === 'search') {
      haptic('tick')
      setGlad(true)
      window.clearTimeout(gladFor.current)
      gladFor.current = window.setTimeout(() => setGlad(false), GLAD_MS)
    }
  }, [])
  useEffect(() => () => window.clearTimeout(gladFor.current), [])
  // Nothing to press (looksNow says when).
  const searching = looksNow(stack, { linked: !!linked, landing })
  useEffect(() => {
    if (searching && round.current === 0) void look()
  }, [searching, look])
  /** Asked for by hand: the screen it leads to starts at its title, like any other. */
  const lookAgain = () => {
    setStep((n) => n + 1)
    void look()
  }

  // ── An address ──

  const field = useRef<HTMLInputElement>(null)
  const [address, setAddress] = useState(linked ?? initial?.address ?? '')
  const [problem, setProblem] = useState<Problem | 'unknown' | undefined>(initial?.problem)

  /** `given`: a code the camera saw, sent as if pasted. */
  const connect = async (given?: string) => {
    const typed = tidyAddress(given ?? address)
    if (!typed || busy) return
    setOpening(typed)
    setProblem(undefined)
    try {
      const found = await relay.probe(typed)
      await relay.connect(found.origin)
      arrive()
    } catch (e) {
      setOpening(undefined)
      haptic('warning')
      setProblem(problemOf(e) ?? 'unknown')
      // Back where the fix is typed, once the field takes typing again.
      requestAnimationFrame(() => field.current?.select())
    }
  }

  // (Once: a page opened again from the same link mustn't show a used code a second time, or ask about it again.)
  const spend = () => history.replaceState(null, '', location.pathname)
  const sent = useRef(false)
  // Until Switch, or the person's own Connect, when it's held (codeHeld).
  const [held, setHeld] = useState(() => codeHeld(state))
  useEffect(() => {
    if (!linked || sent.current || held) return
    sent.current = true
    spend()
    void connect()
  })
  /** The code's not wanted: back to the Murmur that's there, as Done goes. */
  const keep = () => {
    spend()
    location.replace('/')
  }

  // ── The other ways through ──

  const settings = bridge?.openSettings ? () => bridge.openSettings?.() : undefined
  // Gone to Settings from a Murmur the device wouldn't let the app reach: coming back is the moment to try it again.
  const awayToAllow = useRef(false)
  const reload = () => location.reload()
  const [reloading, setReloading] = useState(false)
  const tryAgain = () => {
    setReloading(true)
    reload()
  }

  // ── Scanning a code ──

  // A camera that turned out not to be there isn't offered again.
  const [noCamera, setNoCamera] = useState(false)
  const canScan = useCanScan(bridge, noCamera)
  // The code the camera saw, held still for a beat before it goes on: the camera's off by then.
  const [caught, setCaught] = useState<string>()
  const scanning = view === 'scan'
  const { stream, camera, again } = useCamera(scanning && !caught)
  const scan = () => {
    // (The keyboard goes down with the field it was for, if there was one: the camera's the thing now.)
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    go(scanFrom)
  }
  const unscan = () => {
    go((s) => s.slice(0, -1))
    if (stack[stack.length - 2] === 'address') requestAnimationFrame(() => field.current?.focus({ preventScroll: true }))
  }
  /** Typed instead (Enter the code): the address, as for a pasted code. */
  const typeInstead = () => go(fromScan)
  /**
   * Murmur's code, caught: it's used right there, over the held picture, never shown as text. In, and the window says
   * so for a beat before Murmur takes over; anything else, and it's the address, with the code in the field and what
   * went wrong under it, as for a pasted code (to try again, or paste another).
   */
  const onCode = (code: string) => {
    setCaught(code)
    setOpening(code)
    setNote(undefined)
    // (However quick the answer, the corners have closed and the picture has held still first.)
    const beat = new Promise((r) => setTimeout(r, HOLD_MS))
    void (async () => {
      try {
        const found = await relay.probe(tidyAddress(code))
        await relay.connect(found.origin)
        await beat
        // Put away meanwhile: the window says it worked when the person's back to see it, then Murmur.
        await seen()
        arrive()
      } catch (e) {
        await beat
        haptic('warning')
        setOpening(undefined)
        setCaught(undefined)
        setAddress(code)
        setProblem(problemOf(e) ?? 'unknown')
        go(fromScan)
        requestAnimationFrame(() => field.current?.select())
      }
    })()
  }
  // No camera after all: back where it was offered, and it isn't any more.
  useEffect(() => {
    if (!scanning || camera !== 'none') return
    setNoCamera(true)
    go((s) => s.slice(0, -1))
  }, [scanning, camera])
  // While the camera's up, the frame shows the screen it opened over, there for when it goes.
  const under = framed(stack, camera)
  // The camera's screen comes up once the camera is on, or the device is taking its time (asking, say): a camera that
  // was refused before answers at once, and then there's no dark screen in between, only the words about it.
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    setWaited(false)
    if (!scanning) return
    const t = window.setTimeout(() => setWaited(true), CAMERA_WAIT_MS)
    return () => window.clearTimeout(t)
  }, [scanning])
  const overlaid = scanning && under !== 'scan' && (camera === 'on' || waited || !!caught)
  // Gone from the story, the camera's screen stays the moment it takes to fade out over the screen it opened from.
  const [scannerKept, setScannerKept] = useState(false)
  // (Each opening is a screen of its own, even one opened again while the last is still fading.)
  const openings = useRef(0)
  const wasOverlaid = useRef(false)
  if (overlaid && !wasOverlaid.current) openings.current += 1
  wasOverlaid.current = overlaid
  useEffect(() => {
    if (overlaid) return setScannerKept(true)
    const t = window.setTimeout(() => setScannerKept(false), SCAN_OUT_MS)
    return () => window.clearTimeout(t)
  }, [overlaid])

  const screen = screenOf(under, search, camera)
  // Back from Settings, where the app is let onto the network: look again (or try the Murmur again) without being asked.
  useEffect(() => {
    if (screen !== 'not-allowed') return
    const onReturn = () => {
      if (document.visibilityState !== 'visible') return
      if (view === 'search') void look()
      else if (awayToAllow.current) reload()
    }
    document.addEventListener('visibilitychange', onReturn)
    return () => document.removeEventListener('visibilitychange', onReturn)
  }, [screen, view, look])

  const different = () => {
    go([...stack, 'search'])
    void look()
  }
  const forget = async () => {
    await relay.forget()
    setServer(null)
    go(['search'])
    void look()
  }

  // ── The screen ──

  const words = screenWords(screen, {
    device,
    found: search.is === 'found' ? search.found : [],
    server: under === 'search' ? null : server,
  })
  const enterAddress = (
    <QuietLink onClick={() => go([...stack, 'address'])} hidden={busy}>
      Enter an address
    </QuietLink>
  )
  const connectDifferent = (
    <QuietLink onClick={different} hidden={busy || reloading}>
      Connect to a different Murmur
    </QuietLink>
  )
  // Then it's as a code is on a first run: shown to its Murmur, from the address.
  const switchOther = (
    <QuietLink
      onClick={() => {
        setHeld(false)
        go(sendCode(state))
      }}
    >
      {switchWords.other}
    </QuietLink>
  )
  const openSettings = settings && (
    <Button
      size="lg"
      variant="accent"
      onClick={() => {
        awayToAllow.current = true
        settings()
      }}
    >
      Open Settings
    </Button>
  )

  const typeCode = <QuietLink onClick={typeInstead}>{scanWords.type}</QuietLink>
  // Stood like a laptop, the one Murmur found is its card on the half that stands and its Open on the half that lies flat.
  const laptop = useShape().fold === 'horizontal'
  const only = search.is === 'found' && search.found.length === 1 ? search.found[0] : undefined
  const gladNow = screen === 'found' && glad
  // Whether this found screen began with the Buddy's glad beat (so the card comes up through its place, straight away).
  const wasGlad = useRef(false)
  if (gladNow) wasGlad.current = true
  else if (screen !== 'found') wasGlad.current = false
  const cameGlad = wasGlad.current

  return (
    <>
      {view !== 'welcome' && (
        // (Inert under the camera, which has the screen.)
        <div ref={page} inert={overlaid} aria-hidden={overlaid || undefined}>
          <Frame
            screen={screen}
            {...words}
            shimmer={screen === 'looking'}
            hero={gladNow ? 'done' : HEROES[screen]}
            rings={screen === 'looking'}
            centred={screen === 'found'}
            arriving={leaving}
            hop={opened}
            step={step}
            busy={busy || reloading}
            onBack={stack.length > 1 ? (scanning ? unscan : () => go(stack.slice(0, -1))) : undefined}
            onSubmit={
              screen === 'address'
                ? () => {
                    // A held code, sent by the person's own tap: spent from the address as one sent by itself is.
                    if (linked) spend()
                    void connect()
                  }
                : undefined
            }
            actions={
              screen === 'found' && laptop && only && !gladNow ? (
                <>
                  <OpenButton
                    size="lg"
                    label="Open Murmur"
                    busy={opening === only.origin && !opened}
                    done={opening === only.origin && opened}
                    onClick={() => void open(only)}
                  />
                </>
              ) : screen === 'nothing' ? (
                <>
                  <Button size="lg" variant="accent" onClick={lookAgain}>
                    Look again
                  </Button>
                  {canScan && (
                    <Button size="lg" variant="secondary" onClick={scan}>
                      {scanWords.offer}
                    </Button>
                  )}
                </>
              ) : screen === 'not-allowed' ? (
                <>
                  {openSettings}
                  {/* With no way into Settings from here (an older build of the app), trying again is the one thing to do. */}
                  {under === 'search' ? (
                    <Button size="lg" variant={settings ? 'secondary' : 'accent'} onClick={lookAgain}>
                      Look again
                    </Button>
                  ) : (
                    <Button size="lg" variant={settings ? 'secondary' : 'accent'} loading={reloading} onClick={tryAgain}>
                      Try again
                    </Button>
                  )}
                </>
              ) : screen === 'camera-denied' ? (
                // Coming back from Settings tries the camera again by itself (useCamera); without a way there, a tap does.
                settings ? (
                  <Button size="lg" variant="accent" onClick={settings}>
                    Open Settings
                  </Button>
                ) : (
                  <Button size="lg" variant="accent" onClick={again}>
                    Try again
                  </Button>
                )
              ) : screen === 'camera-unavailable' ? (
                <Button size="lg" variant="accent" onClick={again}>
                  Try again
                </Button>
              ) : screen === 'cant-reach' ? (
                <Button size="lg" variant="accent" loading={reloading} onClick={tryAgain}>
                  Try again
                </Button>
              ) : screen === 'changed' && server ? (
                <>
                  {/* Choosing it again is how someone says the new certificate is theirs: the app takes the Umbrel at its word afresh. */}
                  <OpenButton
                    size="lg"
                    label="Connect again"
                    busy={busy}
                    done={opened}
                    onClick={() => void open({ ...server, signIn: false })}
                  />
                  <Button size="lg" variant="secondary" loading={reloading} disabled={busy} onClick={tryAgain}>
                    Try again
                  </Button>
                  <Note tone="danger">{note?.words}</Note>
                </>
              ) : screen === 'address' ? (
                <OpenButton type="submit" size="lg" label="Connect" busy={busy} done={opened} disabled={!tidyAddress(address)} />
              ) : screen === 'this-device' ? (
                <Button size="lg" variant="accent" onClick={() => location.replace('/')}>
                  Done
                </Button>
              ) : screen === 'switch' ? (
                <Button size="lg" variant="accent" onClick={keep}>
                  {switchWords.keep}
                </Button>
              ) : undefined
            }
            link={
              screen === 'address'
                ? undefined
                : screen === 'camera-denied' || screen === 'camera-unavailable'
                  ? typeCode
                  : screen === 'switch'
                    ? switchOther
                    : screen === 'cant-reach' || screen === 'changed' || screen === 'this-device'
                      ? connectDifferent
                      : enterAddress
            }
          >
            {screen === 'found' && search.is === 'found' && !gladNow ? (
              <FoundCards
                found={search.found}
                device={device}
                current={server?.origin}
                opening={opening}
                opened={opened}
                note={note}
                onOpen={(found) => void open(found)}
                // Straight after the Buddy's glad beat it rises as the Buddy fades, through the same place.
                after={cameGlad ? 0.05 : undefined}
                apart={laptop}
              />
            ) : screen === 'address' ? (
              <AddressField
                field={field}
                value={address}
                onChange={(value) => {
                  setAddress(value)
                  // A fresh edit clears the complaint about the old address.
                  setProblem(undefined)
                }}
                busy={busy}
                problem={problem}
                device={device}
                onSettings={settings}
                onScan={canScan ? scan : undefined}
              />
            ) : screen === 'this-device' && server ? (
              <ThisDevice server={server} device={device} onForget={forget} />
            ) : undefined}
          </Frame>
        </div>
      )}
      {(view === 'welcome' || leaving) && (
        // Leaving, it lies over the page now under it while its mark is carried up into the lockup.
        <div ref={welcome} className={leaving ? 'fixed inset-0 z-30' : undefined}>
          <Welcome
            line={welcomeWords.line}
            action={welcomeWords.action}
            onContinue={findMine}
            onAwake={() => haptic('tick')}
            leaving={leaving}
            markRef={welcomeMark}
          />
        </div>
      )}
      {(overlaid || scannerKept) && (
        <Scanner key={openings.current} stream={stream} onBack={unscan} onCode={onCode} connecting={!!caught} joined={!!caught && opened} leaving={!overlaid} />
      )}
    </>
  )
}
