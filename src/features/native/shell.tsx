import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/ui/button'
import { ConnectButton } from '@/ui/connect-button'
import type { BuddyState } from '@/ui/buddy'
import { haptic, type Haptic } from '@/lib/haptics'
import { native, NATIVE_PAGE, type MurmurNative } from '@/lib/native'
import { usePrefersReducedMotion } from '@/lib/use-media'
import { Note } from '@/features/connection/fields'
import { QuietLink } from '@/features/onboarding/step'
import { Welcome } from '@/features/onboarding/welcome'
import { Agreement } from './agreement'
import { CodeField } from './code'
import { codeHeld, doneFrom, framed, fromScan, scanFrom, screenOf, sendCode, startOf, type Screen, type View } from './flow'
import { Frame } from './frame'
import { carryMark, markMet, metBefore } from './meet'
import { problemOf, relay, type Murmur, type Problem, type RelayState } from './relay'
import { HOLD_MS, Scanner, useCamera, useCanScan } from './scanner'
import { ThisDevice } from './this-device'
import { WhereTheCodeIs } from './where'
import { addAnotherWords, anotherWords, openProblem, removedWords, scanWords, screenWords, standingWords, thisDeviceTitle, updateWords, welcomeWords } from './words'

// The app's own page (iPhone or Android): what the relay inside the app shows when there's
// no Murmur to show. A Murmur comes to be this device's one way: by the code
// it shows in its own Settings, scanned or pasted. So the very first time it's
// Meet Murmur (the murmuration, then Connect my Murmur), and then one screen
// that shows where the code is, with the camera a tap away. It also stands in
// for a Murmur that isn't answering, or that this app is too old or too new
// for, says so when a Murmur has removed this device (the relay has let it go
// by then), and it's where Murmur's Settings sends someone who wants this
// device to open a different one.
//
// It's bundled into the app (npm run ios:shell, android:shell) and talks only to the relay
// (relay.ts). /native.html shows every screen in a browser, against answers
// made up in mock.ts.

/** Resolves once the page is in front (at once if it is). */
const inFront = () =>
  new Promise<void>((resolve) => {
    if (!document.hidden) return resolve()
    const onShow = () => {
      if (document.hidden) return
      document.removeEventListener('visibilitychange', onShow)
      resolve()
    }
    document.addEventListener('visibilitychange', onShow)
  })

/** How long the camera's screen takes to fade out (shell.css, scan-out). */
const SCAN_OUT_MS = 230
/** How long the camera's screen waits for the camera before it comes up anyway. */
const CAMERA_WAIT_MS = 350
/** The lockup's hop, landed: then the app opens the Murmur. */
const HOP_MS = 600
/** How long a code's Murmur can take to answer before the screen says it's still connecting. A quick one never sees it. */
const STILL_MS = 8_000

export type ShellProps = {
  /** The app's bridge. The playground passes a stand-in. */
  bridge?: MurmurNative
  /** Playground only: start on a given screen. `met`: whether this device has met Murmur, in place of what it remembers. */
  initial?: { view?: View; code?: string; problem?: Problem | 'unknown'; opened?: boolean; met?: boolean }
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
  'cant-reach': 'offline',
  // Nothing's wrong and nothing's waiting on anyone: the Buddy is simply there while it's said what happened.
  removed: 'idle',
  // They need the person: only they can update the app, or Murmur.
  'update-app': 'waiting',
  'update-murmur': 'waiting',
  // So does a code for a Murmur this device doesn't know: only they know whether they asked for it.
  another: 'waiting',
  // And the camera, when the device won't let Murmur use it: only they can allow it.
  'camera-denied': 'waiting',
  'camera-unavailable': 'idle',
}

function Flow({ state, bridge, initial }: { state: RelayState | null; bridge?: MurmurNative; initial?: ShellProps['initial'] }) {
  const reduced = usePrefersReducedMotion()
  const device = state?.app.device
  // The Murmurs this device knows, and the one it opens. Forgetting the last leaves none.
  const [murmurs, setMurmurs] = useState(state?.murmurs ?? [])
  const [murmur, setMurmur] = useState(state?.murmur ?? null)
  // Where the person is, and how they got there: Back goes down the stack.
  // A code scanned with the Camera, or opened from a link, arrives in the address (AppModel.take): it's sent as if pasted,
  // or asked about first when it's for a Murmur this device doesn't know and it has one already (codeLands).
  const [linked] = useState(() => new URLSearchParams(location.search).get('code') ?? undefined)
  const [stack, setStack] = useState<View[]>(() => startOf(state, { linked, met: initial?.met ?? metBefore(), first: initial?.view }))
  const view = stack[stack.length - 1]
  const [step, setStep] = useState(0)
  const go = (next: View[] | ((stack: View[]) => View[])) => {
    setStack(next)
    setStep((n) => n + 1)
  }
  // A device that has had a Murmur has met Murmur, whatever happens to it next (Forget, say).
  useEffect(() => {
    if (state?.murmur) markMet()
  }, [state])

  // ── Meeting Murmur ──

  // Connect my Murmur pressed: where the code is, under it, and Meet Murmur is leaving, its mark on its way up into the lockup.
  const [leaving, setLeaving] = useState(false)
  const welcome = useRef<HTMLDivElement>(null)
  const welcomeMark = useRef<HTMLDivElement>(null)
  const page = useRef<HTMLDivElement>(null)
  const begin = () => {
    markMet()
    setLeaving(true)
    go(['connect'])
  }
  useLayoutEffect(() => {
    if (!leaving || !welcome.current || !page.current) return
    return carryMark({ welcome: welcome.current, mark: welcomeMark.current, page: page.current, reduced, landed: () => setLeaving(false) })
  }, [leaving])

  // ── Opening ──

  // A Murmur is being asked to let this device in, another it knows is being opened, or one is being forgotten.
  const [opening, setOpening] = useState(!!initial?.opened)
  const [opened, setOpened] = useState(!!initial?.opened)
  const [forgetting, setForgetting] = useState(false)
  const [removedFailed, setRemovedFailed] = useState(false)
  const busy = opening || forgetting

  /** Plays a haptic through the injected bridge when present (so mocks work too), else falls back to lib/haptics. */
  const tap = (kind: Haptic) => {
    if (bridge) {
      if (document.visibilityState === 'hidden') return
      try {
        bridge.haptic(kind)
      } catch {
        // An app build that doesn't know this kind: carry on.
      }
    } else {
      haptic(kind)
    }
  }

  /** It's this device's Murmur now: the two in the lockup hop, and once they've landed the app opens it. */
  const arrive = () => {
    setOpened(true)
    tap('success')
    setTimeout(() => location.replace('/'), reduced ? 0 : HOP_MS)
  }

  // ── A code ──

  const field = useRef<HTMLInputElement>(null)
  const [code, setCode] = useState(linked ?? initial?.code ?? '')
  const [problem, setProblem] = useState<Problem | 'unknown' | undefined>(initial?.problem)

  // Clear stale error feedback once the person leaves the screen it belonged to.
  useEffect(() => {
    if (view !== 'code') setProblem(undefined)
    if (view !== 'removed') setRemovedFailed(false)
  }, [view])

  const connect = async () => {
    const typed = code.trim()
    if (!typed || busy) return
    setOpening(true)
    setProblem(undefined)
    try {
      await relay.pair(typed)
      arrive()
    } catch (e) {
      setOpening(false)
      tap('warning')
      setProblem(problemOf(e) ?? 'unknown')
      // Back where the fix is typed, once the field takes typing again.
      requestAnimationFrame(() => field.current?.select())
    }
  }

  // (Once: a page opened again from the same link mustn't show a used code a second time, or ask about it again.)
  const spend = () => history.replaceState(null, '', location.pathname)
  const sent = useRef(false)
  // Until Open the other one, or the person's own Connect, when it's held (codeHeld).
  const [held, setHeld] = useState(() => !!linked && codeHeld(state, linked))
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
  const update = bridge?.update ? () => bridge.update?.() : undefined
  const reload = () => location.reload()
  const [reloading, setReloading] = useState(false)
  const tryAgain = () => {
    setReloading(true)
    reload()
  }
  // Back from wherever the app is updated: the moment to see whether it's enough now.
  const awayToUpdate = useRef(false)
  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState === 'visible' && awayToUpdate.current) reload()
    }
    document.addEventListener('visibilitychange', onReturn)
    return () => document.removeEventListener('visibilitychange', onReturn)
  }, [])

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
    if (stack[stack.length - 2] === 'code') requestAnimationFrame(() => field.current?.focus({ preventScroll: true }))
  }
  /** Typed instead (Enter the code): where a code is typed, as for a pasted one. */
  const typeInstead = () => go(fromScan)
  /**
   * Murmur's code, caught: it's used right there, over the held picture, never shown as text. In, and the window says
   * so for a beat before Murmur takes over; anything else, and it's where a code is typed, with the code in the field
   * and what went wrong under it, as for a pasted one (to try again, or paste another).
   */
  const onCode = (seen: string) => {
    setCaught(seen)
    setOpening(true)
    // (However quick the answer, the corners have closed and the picture has held still first.)
    const beat = new Promise((r) => setTimeout(r, HOLD_MS))
    void (async () => {
      try {
        await relay.pair(seen.trim())
        await beat
        // Put away meanwhile: the window says it worked when the person's back to see it, then Murmur.
        await inFront()
        setOpened(true)
        tap('success')
        setTimeout(() => location.replace('/'), reduced ? 0 : HOP_MS)
      } catch (e) {
        await beat
        tap('warning')
        setOpening(false)
        setCaught(undefined)
        setCode(seen)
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
  const [openings, setOpenings] = useState(0)
  const wasOverlaid = useRef(false)
  useLayoutEffect(() => {
    if (overlaid) {
      if (!wasOverlaid.current) setOpenings((n) => n + 1)
      wasOverlaid.current = true
      setScannerKept(true)
      return
    }
    wasOverlaid.current = false
    const t = window.setTimeout(() => setScannerKept(false), SCAN_OUT_MS)
    return () => window.clearTimeout(t)
  }, [overlaid])

  const screen = screenOf(under, camera)

  // A code its Murmur hasn't answered yet, from where it's typed or over the held picture. After a while that's said, and
  // that it can take up to a minute (as long as the app waits), so the wait isn't given up on. It goes with the wait: an
  // answer, a problem, or leaving the screen.
  const asking = opening && !opened && (screen === 'code' || !!caught)
  const [asked, setAsked] = useState(false)
  useEffect(() => {
    setAsked(false)
    if (!asking) return
    const t = window.setTimeout(() => setAsked(true), STILL_MS)
    return () => window.clearTimeout(t)
  }, [asking])
  const slow = asking && asked

  // ── The Murmurs this device knows ──

  /** Opens another of them: it's this device's Murmur from now on, and the rest are kept. */
  const openOther = async (other: Murmur) => {
    if (busy) return
    setOpening(true)
    setRemovedFailed(false)
    try {
      await relay.open(other.id)
      setMurmur(other)
      arrive()
    } catch (e) {
      setOpening(false)
      tap('warning')
      throw e
    }
  }
  /** Forgets the one it opens. Another it knows takes its place; with none left, it's back to where a code goes. */
  const forget = async () => {
    if (busy) return
    setForgetting(true)
    try {
      await relay.forget()
      const now = await relay.state().catch(() => null)
      if (!now) {
        // Relay forgot it, but couldn't report the updated list: derive what's left locally instead of wiping it.
        const rest = murmurs.filter((m) => m.id !== murmur?.id)
        const next = rest[0] ?? null
        setMurmurs(rest)
        setMurmur(next)
        go(next ? ['this-device'] : ['connect'])
        return
      }
      setMurmurs(now.murmurs)
      setMurmur(now.murmur)
      // Replace the stack so Back can never land on a stale stand-in screen (like cant-reach) for the forgotten Murmur.
      go(now.murmur ? ['this-device'] : ['connect'])
    } catch (e) {
      tap('warning')
      throw e
    } finally {
      setForgetting(false)
    }
  }
  const another = () => go([...stack, 'connect'])
  // Still the Murmur the page was opened for (not another opened, or one left after a Forget): what the relay said of it holds.
  const same = !!murmur && murmur.id === state?.murmur?.id
  /** Done: back to the screen it was opened over, when that's about this Murmur (it isn't answering, say); else open Murmur. */
  const done = () => {
    const back = doneFrom(stack, same)
    if (back) go(back)
    else location.replace('/')
  }

  // ── The screen ──

  const words = screenWords(screen, { device, murmur, known: murmurs.length, removed: state?.removed })
  // Removed, with another Murmur on this device: that one's already the one it opens, and loading underneath.
  const carryOn = screen === 'removed' && murmur ? murmur : null
  const addAgain = () => go([...stack, 'connect'])
  const typeCode = (
    <QuietLink onClick={scanning ? typeInstead : () => go([...stack, 'code'])} hidden={busy}>
      {scanWords.type}
    </QuietLink>
  )
  const addAnother = (
    <QuietLink onClick={another} hidden={busy || reloading}>
      {addAnotherWords}
    </QuietLink>
  )
  const theseMurmurs = (
    <QuietLink onClick={() => go([...stack, 'this-device'])} hidden={busy || reloading}>
      {thisDeviceTitle(device, murmurs.length)}
    </QuietLink>
  )
  // Then it's as a code is on a first run: shown to its Murmur, from where one is typed.
  const openTheOther = (
    <QuietLink
      onClick={() => {
        setHeld(false)
        go(sendCode(state))
      }}
    >
      {anotherWords.other}
    </QuietLink>
  )

  return (
    <>
      {view !== 'welcome' && (
        // (Inert under the camera, which has the screen.)
        <div ref={page} inert={overlaid} aria-hidden={overlaid || undefined}>
          <Frame
            screen={screen}
            {...words}
            hero={HEROES[screen]}
            centred={screen === 'connect'}
            arriving={leaving}
            // (At any other address the page stands in for Murmur, with nothing under it. The iPhone app leaves out the last slash.)
            brought={step === 0 && !!state?.murmur && (location.pathname + '/').startsWith(NATIVE_PAGE)}
            hop={opened}
            step={step}
            busy={busy || reloading}
            onBack={stack.length > 1 ? (scanning ? unscan : () => go(stack.slice(0, -1))) : undefined}
            onSubmit={
              screen === 'code'
                ? () => {
                    // A held code, sent by the person's own tap: spent from the address as one sent by itself is.
                    if (linked) spend()
                    void connect()
                  }
                : undefined
            }
            actions={
              screen === 'connect' ? (
                // The camera is the way in, where there is one; without it, the code is typed.
                canScan ? (
                  <Button size="lg" variant="accent" onClick={scan}>
                    {scanWords.offer}
                  </Button>
                ) : (
                  <Button size="lg" variant="accent" onClick={() => go([...stack, 'code'])}>
                    {scanWords.type}
                  </Button>
                )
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
              ) : screen === 'removed' ? (
                carryOn ? (
                  <Button
                    size="lg"
                    variant="accent"
                    loading={busy}
                    onClick={() => {
                      openOther(carryOn).catch(() => setRemovedFailed(true))
                    }}
                  >
                    {removedWords.carryOn(carryOn)}
                  </Button>
                ) : (
                  <Button size="lg" variant="accent" onClick={addAgain}>
                    {removedWords.again(device)}
                  </Button>
                )
              ) : screen === 'cant-reach' || screen === 'update-murmur' ? (
                <Button size="lg" variant="accent" loading={reloading} onClick={tryAgain}>
                  Try again
                </Button>
              ) : screen === 'update-app' ? (
                <>
                  {update && (
                    <Button
                      size="lg"
                      variant="accent"
                      onClick={() => {
                        awayToUpdate.current = true
                        update()
                      }}
                    >
                      {updateWords(device)}
                    </Button>
                  )}
                  {/* With no way to the update from here (the app doesn't know one), trying again is the one thing to do. */}
                  <Button size="lg" variant={update ? 'secondary' : 'accent'} loading={reloading} onClick={tryAgain}>
                    Try again
                  </Button>
                </>
              ) : screen === 'code' ? (
                <ConnectButton className="flex-none" busy={busy} done={opened} disabled={!code.trim()} />
              ) : screen === 'this-device' ? (
                <Button size="lg" variant="accent" disabled={busy} onClick={done}>
                  Done
                </Button>
              ) : screen === 'another' ? (
                <Button size="lg" variant="accent" onClick={keep}>
                  {anotherWords.keep}
                </Button>
              ) : undefined
            }
            link={
              screen === 'code'
                ? undefined
                : screen === 'connect'
                  ? // (Where there's no camera, typing is the button above.)
                    canScan
                    ? typeCode
                    : undefined
                  : screen === 'camera-denied' || screen === 'camera-unavailable'
                    ? typeCode
                    : screen === 'removed'
                      ? // With another Murmur to carry on to, adding this device back is the quiet way.
                        carryOn && (
                          <QuietLink onClick={addAgain} hidden={busy}>
                            {removedWords.again(device)}
                          </QuietLink>
                        )
                    : screen === 'another'
                      ? openTheOther
                      : screen === 'this-device'
                        ? addAnother
                        : // Not answering, or grown apart: the way to another of this device's Murmurs, or to let go of this one.
                          theseMurmurs
            }
          >
            {screen === 'connect' ? (
              <WhereTheCodeIs />
            ) : screen === 'code' ? (
              <CodeField
                field={field}
                value={code}
                onChange={(value) => {
                  setCode(value)
                  // A fresh edit clears the complaint about the old code.
                  setProblem(undefined)
                }}
                busy={busy}
                problem={problem}
                slow={slow && !caught}
                device={device}
                onScan={canScan ? scan : undefined}
                arriving={!!linked && !held && !sent.current}
              />
            ) : screen === 'this-device' && murmur ? (
              <ThisDevice
                murmurs={murmurs}
                current={murmur}
                device={device}
                standing={same ? standingWords(state?.reach ?? null) : undefined}
                onOpen={openOther}
                onForget={forget}
              />
            ) : screen === 'removed' && removedFailed ? (
              <div className="text-center">
                <Note tone="danger">{openProblem}</Note>
              </div>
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
            onContinue={begin}
            onAwake={() => tap('tick')}
            leaving={leaving}
            markRef={welcomeMark}
            fine={<Agreement />}
          />
        </div>
      )}
      {(overlaid || scannerKept) && (
        <Scanner
          key={openings}
          stream={stream}
          bridge={bridge}
          onBack={unscan}
          onCode={onCode}
          onTypeInstead={typeInstead}
          connecting={!!caught}
          slow={slow && !!caught}
          joined={!!caught && opened}
          leaving={!overlaid}
        />
      )}
    </>
  )
}
