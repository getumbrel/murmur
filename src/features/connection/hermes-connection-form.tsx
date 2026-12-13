import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { toast } from 'sonner'
import { Check, ChevronDown } from 'lucide-react'
import { Button } from '@/ui/button'
import { Label } from '@/ui/field'
import { ListGroup, ListRow } from '@/ui/list'
import { ByUmbrel } from '@/ui/brand'
import { Spinner } from '@/ui/spinner'
import { cn } from '@/lib/cn'
import { ask } from '@/features/settings/ask'
import { useQuery } from '@tanstack/react-query'
import { useHermesConnection, type ConnectionRequest, type HermesConnection } from '@/state/connection'
import { looksFinished, useSsoSignIn } from '@/state/sign-in'
import { fetchSetup, setupKey } from '@/state/setup'
import { isBuiltinHermes, isUmbrelHermes, tokenError, toneOf, updateInstructions } from './describe'
import { BackPill, STEP_COLUMN, StepHeader } from '@/features/onboarding/step'
import { useKeyboardInset } from '@/features/chat/use-keyboard-inset'
import { BrandHeader } from './brand-header'
import { Field, Note, PasswordField, StatusDot } from './fields'
import { NearbyList, placeOf, useNearbyHermes, type NearbyHermes } from './nearby'
import { SsoSteps } from './sso-steps'
import { haptic } from '@/lib/haptics'

// "Connect to Hermes": where a standalone Murmur learns which Hermes to use.
// Type an address, Murmur checks it as you leave the field (and opens the
// password fields if that Hermes has one), then Connect tests and saves.
// A Hermes behind single sign-on turns Connect into "Continue with SSO": the
// sign-in opens in a tab (the browser, on desktop) and either comes back by
// itself or ends on a page whose address is pasted here (state/sign-in.ts).
// A Hermes set by the environment, or built into Murmur, shows a read-only
// card instead. In onboarding (`step`) it wears the steps' chrome, and what
// Murmur's server found on its own is offered first.

const HUE = 278

type Phase = 'idle' | 'connecting' | 'connected'

export type HermesConnectionFormProps = {
  /** What Murmur is connected to now: prefills the form and shows its status. */
  current?: HermesConnection
  onTest: (req: ConnectionRequest) => Promise<HermesConnection>
  onSave: (req: ConnectionRequest) => Promise<HermesConnection>
  /** Offered when the address was saved from here ("Forget this server"). Asks first; throw (after saying why) to stay. */
  onReset?: () => unknown
  /** Called a beat after a successful connect, once the success state has shown. */
  onConnected?: (connection: HermesConnection) => void
  /** Inside Settings: no hero, and the button sits in the flow instead of pinned to the bottom. */
  embedded?: boolean
  /** Look for Hermes on this computer and the network, and offer what answers above the address. */
  suggest?: boolean
  /** Addresses not to offer: the Hermes already added. */
  added?: string[]
  /** An onboarding step: the steps' header (Murmur's mark has just been shown), not the lockup. */
  step?: boolean
  /** With `step`: a Back pill top-left, and Escape goes back too. */
  onBack?: () => void
  /** With `step`: under the button, e.g. "Don't have Hermes yet?". */
  below?: ReactNode
  /** What Murmur's server found on its own, listed before what this page finds. */
  found?: NearbyHermes[]
  /** Use one of `found` by its id (never by its address, which may be a container's name). */
  onChooseFound?: (id: string) => Promise<HermesConnection>
  /** Look around again (after "Don't have Hermes yet?" closes). */
  round?: number
  /** Playground only: start from a given result. */
  initial?: { url?: string; username?: string; password?: string; showAuth?: boolean; result?: HermesConnection; phase?: Phase }
}

/** Wired to the Murmur server. Shows the managed card when the address is set by the environment. */
export function HermesConnectionForm(props: Pick<HermesConnectionFormProps, 'onConnected' | 'embedded'>) {
  const { connection, isLoading, test, save, reset } = useHermesConnection()
  if (isLoading || !connection) {
    return (
      <div className="grid min-h-40 place-items-center text-ink-3">
        <Spinner />
      </div>
    )
  }
  if (connection.managed) return <ManagedHermes connection={connection} />
  return (
    <HermesConnectionFormView
      {...props}
      current={connection}
      // Never set up: offer the Hermes that are likely already there.
      suggest={connection.source === 'default'}
      onTest={test.mutateAsync}
      onSave={save.mutateAsync}
      onReset={
        connection.source === 'saved'
          ? async () => {
              try {
                await reset.mutateAsync()
              } catch (e) {
                toast.error(e instanceof Error && e.message ? e.message : 'Couldn’t forget this server. Try again.')
                throw e
              }
            }
          : undefined
      }
    />
  )
}

export function HermesConnectionFormView({
  current,
  onTest,
  onSave,
  onReset,
  onConnected,
  embedded,
  suggest,
  added,
  step,
  onBack,
  below,
  found: serverFound = [],
  onChooseFound,
  round,
  initial,
}: HermesConnectionFormProps) {
  useKeyboardInset()
  const known = current && current.source !== 'default' ? current : undefined
  const [url, setUrl] = useState(initial?.url ?? known?.url ?? '')
  const [username, setUsername] = useState(initial?.username ?? known?.username ?? '')
  const [password, setPassword] = useState(initial?.password ?? '')
  const [showAuth, setShowAuth] = useState(initial?.showAuth ?? (known?.mode === 'password' || !!known?.username))
  const [phase, setPhase] = useState<Phase>(initial?.phase ?? 'idle')
  // The answer for the address as typed: from leaving the field, or from Connect.
  const [result, setResult] = useState<HermesConnection | undefined>(initial?.result)
  const [probing, setProbing] = useState(false)
  const probed = useRef<string | undefined>(initial?.result?.url)
  const usernameRef = useRef<HTMLInputElement>(null)
  const passwordRef = useRef<HTMLInputElement>(null)
  const looked = useNearbyHermes(!!suggest, added, round)
  // The server's finds first; a Hermes it found isn't listed twice.
  const nearby = [...serverFound, ...looked.filter((n) => !serverFound.some((f) => placeOf(f.url) === placeOf(n.url)))]
  // The one picked from that list, while it connects.
  const [picked, setPicked] = useState<string>()
  // Signing in with single sign-on: once it worked, connect with it as with a password.
  const sso = useSsoSignIn((signIn) => void connect({ url: url.trim(), signIn }))
  const [pasted, setPasted] = useState('')
  const signingIn = sso.phase.step !== 'idle'

  // Has the person changed anything since the last answer?
  const unchanged = !!known && !known.outdated && known.status === 'connected' && sameUrl(url, known.url) && username === (known.username ?? '') && !password
  const status = result?.outdated ? 'outdated' : result?.status
  const savedPassword = !!known?.username && sameUrl(url, known.url) && username === known.username
  // How this address's Hermes lets people in: the last answer for it, else what's known of the saved one.
  const facts = result ?? (known && sameUrl(url, known.url) ? known : undefined)
  const offersSso = !facts?.outdated && (!!facts?.signIns?.includes('sso') || facts?.mode === 'sso')
  const offersPassword = !facts?.signIns || facts.signIns.includes('password')
  // Single sign-on leads; a username typed into the password fields takes over.
  const viaSso = offersSso && !(offersPassword && showAuth && username.trim())

  const reveal = (focus: 'username' | 'password') => {
    setShowAuth(true)
    // After the disclosure has opened.
    setTimeout(() => (focus === 'username' ? usernameRef : passwordRef).current?.focus(), 320)
  }

  const probe = async () => {
    const address = url.trim()
    if (!address || probed.current === address || phase !== 'idle') return
    probed.current = address
    setProbing(true)
    try {
      const answer = await onTest({ url: address })
      if (probed.current !== address) return
      // Leaving the field only opens doors; problems wait until Connect.
      if (answer.outdated) {
        setResult({ ...answer, error: undefined })
      } else if (answer.status === 'needs-login') {
        setResult(answer)
        if (!showAuth && wantsPassword(answer)) reveal('username')
      } else setResult(answer.status === 'connected' ? answer : undefined)
    } catch {
      // Quiet: Connect will say what's wrong.
    } finally {
      setProbing(false)
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!url.trim() || phase !== 'idle') return
    setPicked(undefined)
    if (sso.phase.step === 'waiting') return void (sso.phase.returns === 'paste' && pasted.trim() && sso.paste(pasted))
    if (signingIn) return
    if (viaSso) {
      setPasted('')
      return void sso.start({ url: url.trim() })
    }
    void connect({ url: url.trim(), ...(!tokenError(facts) && showAuth && username.trim() ? { username: username.trim(), password } : {}) })
  }

  /** The address the sign-in ended on: it goes as soon as it looks like one. */
  const onPaste = (text: string) => {
    setPasted(text)
    if (looksFinished(text)) void sso.paste(text)
  }

  /** Something found nearby: straight in, or to the sign-in fields when it has a password. */
  const pick = (n: NearbyHermes) => {
    if (n.outdated || phase !== 'idle') return
    if (n.foundId && onChooseFound && n.connection.status === 'connected') {
      // Chosen by id: its address (perhaps a container's name) never lands in the field.
      setPicked(n.url)
      void connect({ url: n.url }, () => onChooseFound(n.foundId!))
      return
    }
    setUrl(n.url)
    probed.current = n.url
    if (n.connection.status === 'connected') {
      setPicked(n.url)
      void connect({ url: n.url })
      return
    }
    setPicked(undefined)
    setResult(n.connection)
    if (wantsPassword(n.connection)) reveal('username')
  }

  const connect = async (req: ConnectionRequest, via?: () => Promise<HermesConnection>) => {
    setPhase('connecting')
    probed.current = req.url
    let answer: HermesConnection
    try {
      answer = await (via ? via() : onSave(req))
    } catch (error) {
      answer = { url: req.url, managed: false, source: 'saved', mode: 'unknown', status: 'unreachable', error: (error as Error).message }
    }
    // A Hermes chosen by id keeps its address out of the field, whatever the answer.
    if (via) answer = { ...answer, url: url }
    // A sign-in that worked but didn't connect: say why where the sign-in starts again.
    const connected = answer.status === 'connected' && !answer.outdated
    if (req.signIn && !connected) {
      setPhase('idle')
      return sso.report(answer.error)
    }
    setResult(answer)
    if (connected) {
      haptic('success')
      setPhase('connected')
      setPassword('')
      if (!via) setUrl(answer.url)
      setTimeout(() => onConnected?.(answer), 900)
      setTimeout(() => setPhase('idle'), 2400)
      return
    }
    setPhase('idle')
    setPicked(undefined)
    if (answer.outdated) return haptic('warning')
    // Opened only on the way to a password: one the Hermes asks for, or one being typed.
    if (answer.status === 'needs-login' && !tokenError(answer) && (wantsPassword(answer) || !!req.username))
      reveal(req.username ? 'password' : 'username')
    if (answer.status === 'bad-login') passwordRef.current?.select()
    // Refused, or nothing there: felt. (Asking for a password is the way on, not a failure.)
    if (answer.status === 'bad-login' || answer.status === 'unreachable') haptic('warning')
  }

  // Escape is Back, as the pill is (not while connecting).
  useEffect(() => {
    if (!onBack || phase !== 'idle') return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('[data-sheet]')) onBack()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onBack, phase])

  const edit = (set: (v: string) => void, field: 'url' | 'auth') => (v: string) => {
    set(v)
    if (field === 'url') probed.current = undefined
    // A sign-in under way is for the address as it was.
    if (field === 'url' && signingIn) sso.cancel()
    // A fresh edit clears the complaint about the old value.
    if (result && result.status !== 'connected' && (field === 'url' ? result.status === 'unreachable' : result.status === 'bad-login')) {
      setResult(undefined)
    }
    if (field === 'url' && (result?.outdated || result?.status === 'connected' || tokenError(result))) setResult(undefined)
  }

  const urlError = status === 'outdated' || status === 'unreachable' ? result?.error : tokenError(facts)
  const authError = status === 'bad-login' ? result?.error : undefined
  // needs-login normally just opens the fields; anything else it says is worth showing.
  const unsupported = status === 'needs-login' && result?.mode === 'password' && result.error && !/username and password\.$/.test(result.error) ? result.error : undefined
  // Under the address, for a Hermes behind single sign-on: why the last sign-in didn't work, else what it is.
  const ssoNote: { tone: 'quiet' | 'danger'; text: string } | undefined =
    sso.phase.step === 'idle' && sso.phase.error
      ? { tone: 'danger', text: sso.phase.error }
      : !signingIn && offersSso && !offersPassword && facts?.status === 'needs-login'
        ? // Picked from what Murmur found, there's no answer yet to say it.
          { tone: 'quiet', text: facts.error ?? 'This Hermes signs in with single sign-on.' }
        : undefined

  // Baseline-aligned, so the words (not the dot's box) sit on the label's baseline.
  const hint = probing ? (
    <span className="inline-flex items-baseline gap-1.5">
      <Spinner size={11} className="self-center" />
      Checking…
    </span>
  ) : result?.hermesVersion && status !== 'unreachable' ? (
    <span className="inline-flex items-baseline gap-1.5 text-ink-2 tabular-nums">
      <span className="flex self-center">
        <StatusDot tone={status === 'connected' ? 'success' : 'warning'} />
      </span>
      Hermes {result.hermesVersion}
    </span>
  ) : undefined

  const waiting = sso.phase.step === 'waiting' ? sso.phase : undefined
  const label =
    phase === 'connected'
      ? 'Connected'
      : waiting?.returns === 'paste'
        ? 'Finish signing in'
        : viaSso || signingIn
          ? 'Continue with SSO'
          : 'Connect'
  const button = (
    <Button
      type="submit"
      size="lg"
      variant="accent"
      loading={phase === 'connecting' || sso.phase.step === 'opening' || waiting?.returns === 'here' || !!waiting?.checking}
      disabled={!url.trim() || (unchanged && phase === 'idle' && !signingIn) || (waiting?.returns === 'paste' && !pasted.trim())}
      className={cn(phase === 'connected' && 'bg-success! text-accent-ink! opacity-100!')}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={label}
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.9 }}
          transition={{ duration: 0.2 }}
          className="inline-flex items-center gap-2"
        >
          {phase === 'connected' ? (
            <>
              <Check size={18} strokeWidth={2.5} /> Connected
            </>
          ) : (
            label
          )}
        </motion.span>
      </AnimatePresence>
    </Button>
  )

  const fields = (
    <>
      {(suggest || serverFound.length > 0) && <NearbyList found={nearby} picked={picked} phase={phase} onPick={pick} />}
      <div>
        <Label hint={hint}>Address</Label>
        <Field
          value={url}
          onChange={(e) => edit(setUrl, 'url')(e.target.value)}
          onBlur={probe}
          placeholder="http://192.168.1.20:9119"
          inputMode="url"
          type="url"
          autoComplete="url"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-label="Hermes address"
          invalid={!!urlError}
        />
        <Note tone={ssoNote?.tone ?? 'danger'}>{urlError ?? ssoNote?.text}</Note>
      </div>

      <AnimatePresence initial={false} mode="popLayout">
        {sso.phase.step !== 'idle' && <SsoSteps key="sso" phase={sso.phase} pasted={pasted} onPaste={onPaste} onCancel={sso.cancel} />}
      </AnimatePresence>

      {!signingIn && !tokenError(facts) && (offersPassword || !offersSso) && (
        <div className="mt-5">
          <button
            type="button"
            onClick={() => (showAuth ? setShowAuth(false) : reveal('username'))}
            aria-expanded={showAuth}
            // px-4: the words start on the Label line above, like every label.
            className="pressable flex min-h-11 items-center gap-1.5 rounded-md px-4 text-subhead text-ink-2 select-none hover:text-ink active:text-ink"
          >
            {offersSso ? 'Use a password instead' : 'This Hermes needs a password'}
            <ChevronDown size={16} className={cn('transition-transform duration-300 ease-[var(--ease-out)]', showAuth && 'rotate-180')} />
          </button>
          <AnimatePresence initial={false}>
            {showAuth && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0, transition: { duration: 0.26, ease: [0.32, 0.72, 0, 1] } }}
                transition={{ duration: 0.34, ease: [0.32, 0.72, 0, 1] }}
                className="-mx-1 overflow-hidden px-1"
              >
                <div className="space-y-3 pt-2 pb-1">
                  <Field
                    ref={usernameRef}
                    value={username}
                    onChange={(e) => edit(setUsername, 'auth')(e.target.value)}
                    placeholder="Username"
                    aria-label="Username"
                    autoComplete="username"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    invalid={!!authError}
                  />
                  <PasswordField
                    ref={passwordRef}
                    value={password}
                    onChange={(e) => edit(setPassword, 'auth')(e.target.value)}
                    placeholder={savedPassword ? 'Saved' : 'Password'}
                    aria-label="Password"
                    autoComplete="current-password"
                    invalid={!!authError}
                  />
                </div>
                <Note tone={authError || unsupported ? 'danger' : 'quiet'}>{authError ?? unsupported ?? 'Murmur keeps this password on its server, never in your browser.'}</Note>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}
    </>
  )

  if (embedded) {
    return (
      <form onSubmit={submit} noValidate>
        {known && <CurrentStatus connection={known} onForget={onReset} />}
        <div className={cn(known && 'mt-6')}>{fields}</div>
        <AnimatePresence initial={false}>
          {(!unchanged || phase !== 'idle') && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0, transition: { duration: 0.24, ease: [0.32, 0.72, 0, 1] } }}
              transition={{ duration: 0.3, ease: [0.32, 0.72, 0, 1] }}
              className="overflow-hidden"
            >
              <div className="pt-6">{button}</div>
            </motion.div>
          )}
        </AnimatePresence>
      </form>
    )
  }

  if (step) {
    return (
      <div className="safe-x">
        <form
          onSubmit={submit}
          noValidate
          className={`relative flex min-h-dvh flex-col safe-top md:justify-center md:py-12 keyboard:h-[calc(100dvh-var(--keyboard))] keyboard:min-h-0 keyboard:pb-0 ${STEP_COLUMN}`}
          style={{ '--hue': HUE } as React.CSSProperties}
        >
          <div data-keyboard-fields className="contents keyboard:block keyboard:min-h-0 keyboard:flex-1 keyboard:overflow-y-auto keyboard:-mx-5 keyboard:px-5">
            <StepHeader
              animate
              focus
              title="Connect to Hermes"
              body="Pick a server Murmur found, or enter its address."
              before={onBack && <BackPill onClick={onBack} disabled={phase !== 'idle'} />}
              className="pb-8 md:pt-0 keyboard:pb-4"
            />
            <div className="flex-1 animate-rise [animation-delay:120ms] md:flex-none">{fields}</div>
          </div>
          {/* Phones: pinned under the thumb. Wide: right under the fields. */}
          <div className="sticky bottom-0 -mx-5 bg-bg px-5 pt-3 pb-[max(24px,env(safe-area-inset-bottom))] md:static md:pt-9 md:pb-0 keyboard:static keyboard:flex-none keyboard:py-3">
            {button}
            {below && <div className="mt-3 flex justify-center keyboard:hidden">{below}</div>}
            <div className={cn('flex justify-center md:mt-8 keyboard:hidden', below ? 'mt-2' : 'mt-5')}>
              <ByUmbrel />
            </div>
          </div>
        </form>
      </div>
    )
  }

  return (
    <form onSubmit={submit} noValidate className="flex min-h-dvh flex-col bg-bg safe-top safe-x-centred-5 md:justify-center md:py-12 keyboard:h-[calc(100dvh-var(--keyboard))] keyboard:min-h-0 keyboard:pb-0" style={{ '--hue': HUE } as React.CSSProperties}>
      {/* The pre-app column: the app's 20px gutter, as wide as the onboarding steps that follow. */}
      <div data-keyboard-fields className="mx-auto w-full max-w-[30rem] flex-1 px-5 pt-14 md:flex-none md:pt-0 keyboard:min-h-0 keyboard:overflow-y-auto keyboard:pt-3">
        {/* Connected: the two of them hop, then the app takes over. */}
        <BrandHeader
          hop={phase === 'connected'}
          title="Connect to Hermes"
          body="Pick a server Murmur found, or enter its address."
        />
        <div className="mt-9">{fields}</div>
      </div>
      {/* Phones: pinned under the thumb. Wide: right under the fields, not a screen away. Signed like Welcome, in the same spot. */}
      <div className="sticky bottom-0 mx-auto w-full max-w-[30rem] bg-bg px-5 pt-3 pb-[max(24px,env(safe-area-inset-bottom))] md:static md:pt-9 md:pb-0 keyboard:static keyboard:flex-none keyboard:py-3">
        {button}
        <div className="mt-5 flex justify-center md:mt-8 keyboard:hidden">
          <ByUmbrel />
        </div>
      </div>
    </form>
  )
}

/**
 * How Murmur is doing with a Hermes, one list row: a dot, a word, then where
 * and which version. Every Hermes card says it the same way, saved or set by
 * the environment. With `onForget`, the way out sits in the same group, as
 * iOS puts "Forget This Network": well away from any button that goes on.
 */
export function CurrentStatus({
  connection: c,
  onForget,
  forgetAsk,
  footer,
  starting,
}: {
  connection: HermesConnection
  onForget?: () => unknown
  /** What "Forget this server" asks first, when this one deserves its own words. */
  forgetAsk?: { title: string; body: string }
  footer?: string
  /** The built-in, on its first start. */
  starting?: boolean
}) {
  const [forgetting, setForgetting] = useState(false)
  const umbrel = isUmbrelHermes(c)
  const builtin = isBuiltinHermes(c)
  const ok = c.status === 'connected' && !c.outdated
  const tone = toneOf(c, starting)
  const title = ok
    ? 'Connected'
    : builtin && starting
      ? 'Starting up'
      : c.status === 'unreachable'
        ? builtin
          ? 'Not responding'
          : 'Can’t reach Hermes'
        : tokenError(c) ? 'Needs access' : 'Needs signing in'
  const where = builtin ? 'Comes with Murmur' : umbrel ? 'On this Umbrel' : hostOf(c.url)
  const subtitle =
    builtin && !ok && !starting
      ? 'Try restarting Murmur.'
      : umbrel && c.status === 'unreachable'
        ? 'Check that the Hermes Agent app is running.'
        : [where, ok && c.hermesVersion && `Hermes\u00a0${c.hermesVersion}`].filter(Boolean).join(' · ')

  const update = builtin ? 'Update Murmur to get a newer Hermes.' : updateInstructions(umbrel, c.fromImage)

  const forget = async () => {
    if (!onForget || forgetting) return
    const yes = await ask({
      title: forgetAsk?.title ?? 'Forget this server?',
      body: forgetAsk?.body ?? 'Murmur will stop using this address. Your agents and chats stay in Hermes.',
      action: 'Forget',
      destructive: true,
    })
    if (!yes) return
    setForgetting(true)
    try {
      await onForget()
    } catch {
      // The caller has said what went wrong.
    } finally {
      setForgetting(false)
    }
  }

  return (
    <ListGroup footer={c.outdated ? update : tokenError(c) ?? footer}>
      <ListRow icon={<StatusDot tone={tone} />} title={c.outdated ? 'Needs an update' : title} subtitle={c.outdated ? where : subtitle} />
      {onForget && (
        <ListRow
          title="Forget this server"
          destructive
          onClick={forgetting ? undefined : () => void forget()}
          trailing={forgetting ? <Spinner size={16} className="flex-none text-ink-3" /> : undefined}
        />
      )}
    </ListGroup>
  )
}

export { isBuiltinHermes, isUmbrelHermes }

/**
 * Whether this Murmur runs on umbrelOS, for copy that names it ("Use a model
 * on this Umbrel"). The Hermes Agent app says so by its address; with the
 * built-in in use, Murmur's server says so.
 */
export function useOnUmbrel() {
  return useHermesOnThisUmbrel(useHermesConnection().connection)
}

/** Whether a Hermes runs on the Umbrel this Murmur runs on: the Hermes Agent app there, or the built-in. */
export function useHermesOnThisUmbrel(c: Partial<HermesConnection> | undefined) {
  const viaServer = !!c && !isUmbrelHermes(c) && isBuiltinHermes(c)
  const setup = useQuery({ queryKey: setupKey, queryFn: fetchSetup, enabled: viaServer, staleTime: 5 * 60_000, retry: false })
  return isUmbrelHermes(c) || (viaServer && !!setup.data?.umbrel)
}

/** Read-only: the built-in, or an address from Murmur's environment. */
export function ManagedHermes({ connection: c, starting }: { connection: HermesConnection; starting?: boolean }) {
  return (
    <CurrentStatus
      connection={c}
      starting={starting}
      footer={
        isBuiltinHermes(c)
          ? 'Comes with Murmur, and only Murmur can reach it. Its agents and chats are kept with Murmur’s data.'
          : isUmbrelHermes(c)
            ? 'Your Umbrel connects Murmur to Hermes for you.'
            : 'This address is set in Murmur’s server configuration.'
      }
    />
  )
}

/** Whether a Hermes's answer leads to its password fields: it takes a password, and not single sign-on too. */
function wantsPassword(c: HermesConnection) {
  return !tokenError(c) && (!c.signIns || (c.signIns.includes('password') && !c.signIns.includes('sso')))
}

function hostOf(url: string) {
  try {
    const u = new URL(url)
    return u.host + u.pathname.replace(/\/$/, '')
  } catch {
    return url
  }
}

function sameUrl(a: string, b: string) {
  const clean = (s: string) => s.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase()
  return clean(a) === clean(b)
}

