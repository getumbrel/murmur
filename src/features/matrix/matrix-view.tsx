import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ArrowUpRight } from 'lucide-react'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { Button } from '@/ui/button'
import { Buddy, type BuddyState } from '@/ui/buddy'
import { ConfirmCard } from '@/ui/confirm-card'
import { Label, SecretField, TextField } from '@/ui/field'
import { Skeleton } from '@/ui/skeleton'
import { ChatIcon, LockIcon, PersonIcon } from '@/ui/icons'
import { cn } from '@/lib/cn'
import { haptic } from '@/lib/haptics'
import type { Agent } from '@/state/agents'
import {
  clearMatrixSetup,
  connectMatrix,
  disconnectMatrix,
  forgetSignIn,
  lastOwner,
  looksLikeAddress,
  MatrixError,
  matrixKey,
  matrixLink,
  normalizeAddress,
  signInMatrix,
  useInvite,
  useMatrix,
  type MatrixAccount,
  type MatrixField,
  type MatrixStatus,
  type SignedIn,
} from '@/state/matrix'
import { GatewayOff } from '@/features/hermes-gateway/gateway-off'
import { lift, OutLink, Pair } from '@/features/apps/parts'
import { MatrixGlyph } from './matrix-glyph'

const ease = [0.16, 1, 0.3, 1] as const
const DANGER = 'ring-danger!'
/**
 * Where someone without a Matrix account for their agent makes one: matrix.org's
 * own sign-up, not a Matrix app's, so the account starts with nothing for the
 * agent to take over (an app would set up its own encryption on it first).
 */
const SIGN_UP = 'https://account.matrix.org/register'

type Failure = { field: MatrixField | null; message: string }
type Draft = { address: string; password: string; server: string; recoveryKey: string; owner: string; asks: Ask[] }
type Ask = 'server' | 'recoveryKey'
const blank = (): Draft => ({ address: '', password: '', server: '', recoveryKey: '', owner: lastOwner(), asks: [] })

/**
 * Where Matrix's page is: its two sign-in steps, the account the first one
 * signed in, and what's been typed so far (kept so a problem found while
 * saving comes back to its step with the words intact). Messaging holds it,
 * so the steps can take over its back button.
 */
export function useMatrixFlow(agent: Agent, showing: boolean) {
  const status = useMatrix(agent.id)
  const setup = useInvite(agent.id)
  const [step, setStep] = useState<'account' | 'owner' | null>(null)
  const [signedIn, setSignedIn] = useState<SignedIn | null>(null)
  const [draft, setDraft] = useState(blank)
  const [ownerFailure, setOwnerFailure] = useState<Failure | null>(null)

  // Leaving the page (back to Messaging, or closing it) lets go of an account that was
  // signed in but never saved, and puts a finished setup away.
  const held = useRef({ signedIn, setup, seen: false })
  held.current = { signedIn, setup, seen: held.current.seen || showing }
  useEffect(() => {
    if (showing || !held.current.seen) return
    const t = setTimeout(() => {
      const { signedIn, setup } = held.current
      if (signedIn && !setup) forgetSignIn(agent.id, signedIn.setup)
      if (setup && setup.phase !== 'saving') clearMatrixSetup(agent.id)
      held.current.seen = false
      setSignedIn(null)
      setStep(null)
      setDraft(blank())
      setOwnerFailure(null)
    }, 400)
    return () => clearTimeout(t)
  }, [showing, agent.id])

  const view: View = setup
    ? setup.phase === 'saving'
      ? 'saving'
      : setup.phase === 'failed'
        ? 'error'
        : 'invited'
    : step === 'owner' && signedIn
      ? 'owner'
      : step === 'account'
        ? 'account'
        : status.data && status.data.state !== 'off'
          ? 'connected'
          : status.isPending
            ? 'loading'
            : 'intro'

  /** The sign-in steps step back within Matrix; elsewhere, back is Messaging's. */
  const back =
    view === 'account'
      ? { label: 'Matrix', onBack: () => setStep(null) }
      : view === 'owner'
        ? { label: 'Matrix', onBack: () => setStep('account') }
        : undefined

  const again = (account?: MatrixAccount) => {
    clearMatrixSetup(agent.id)
    setDraft({
      ...blank(),
      address: account?.userId ?? draft.address,
      owner: account?.owner ?? (draft.owner || lastOwner()),
    })
    setStep('account')
  }

  return {
    view,
    back,
    status,
    setup,
    signedIn,
    draft,
    ownerFailure,
    again,
    start: () => setStep('account'),
    setDraft,
    setOwnerFailure,
    signIn: (s: SignedIn) => {
      if (signedIn && signedIn.setup !== s.setup) forgetSignIn(agent.id, signedIn.setup)
      setSignedIn(s)
      setOwnerFailure(null)
      setStep('owner')
    },
    saved: () => {
      setSignedIn(null)
      setStep(null)
    },
  }
}

export type MatrixFlow = ReturnType<typeof useMatrixFlow>

/** Set up, check on, or turn off texting an agent from Matrix: its page in Messaging. */
export function MatrixView({ agent, flow, onClose }: { agent: Agent; flow: MatrixFlow; onClose: () => void }) {
  const { view, status, setup, signedIn, draft } = flow
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        // Saving and the invite are one moment: the line between them draws solid in place.
        key={view === 'invited' ? 'saving' : view}
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -6, transition: { duration: 0.16 } }}
        transition={{ duration: 0.32, ease }}
      >
        {view === 'loading' && <Loading agent={agent} />}
        {view === 'intro' && <Intro agent={agent} onStart={flow.start} />}
        {view === 'account' && (
          <Account agent={agent} draft={draft} onDraft={flow.setDraft} onSignedIn={flow.signIn} />
        )}
        {view === 'owner' && signedIn && (
          <Owner
            agent={agent}
            signedIn={signedIn}
            owner={draft.owner}
            onOwner={(owner) => flow.setDraft((d) => ({ ...d, owner }))}
            failure={flow.ownerFailure}
            onFailure={flow.setOwnerFailure}
            onSaved={flow.saved}
          />
        )}
        {(view === 'saving' || view === 'invited') && (
          <Finish
            agent={agent}
            phase={setup?.phase === 'joined' ? 'joined' : view === 'invited' ? 'invited' : 'saving'}
            account={setup?.account}
            onClose={onClose}
          />
        )}
        {view === 'error' && <Failed agent={agent} message={setup?.message} onAgain={() => flow.again()} />}
        {view === 'connected' && status.data && (
          <Connected agent={agent} status={status.data} onSignInAgain={() => flow.again(status.data.account)} />
        )}
      </motion.div>
    </AnimatePresence>
  )
}

type View = 'loading' | 'intro' | 'account' | 'owner' | 'saving' | 'invited' | 'error' | 'connected'

// ── Pieces ──────────────────────────────────────────────────────────────────

function Hero({
  agent,
  state = 'idle',
  badge = true,
  size = 84,
}: {
  agent: Agent
  state?: BuddyState
  badge?: boolean
  size?: number
}) {
  return (
    <div className="relative mx-auto w-fit">
      <Buddy hue={agent.hue} size={size} seed={agent.id} state={state} />
      {badge && (
        <motion.span
          className="absolute -right-1.5 -bottom-1"
          initial={{ opacity: 0, scale: 0.6 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ type: 'spring', duration: 0.45, bounce: 0.3, delay: 0.12 }}
        >
          <MatrixGlyph size={Math.round(size * 0.38)} ring />
        </motion.span>
      )}
    </div>
  )
}

const glyph = <MatrixGlyph size={68} className={lift} />

function Heading({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="mt-5 text-center">
      <h2 className="text-title font-semibold tracking-[-0.02em] text-balance">{title}</h2>
      {children && <p className="mx-auto mt-1.5 max-w-80 text-subhead text-balance text-ink-2">{children}</p>}
    </div>
  )
}

/** While we check: the face, and the shape of what's coming. */
function Loading({ agent }: { agent: Agent }) {
  return (
    <div className="pt-4 pb-10" aria-busy aria-label="Loading">
      <Hero agent={agent} badge={false} />
      <div className="mt-6 flex flex-col items-center gap-2.5">
        <Skeleton className="h-4 w-52 rounded-full" />
        <Skeleton className="h-3 w-64 rounded-full" />
      </div>
    </div>
  )
}

/** A field's trouble, said under it; with no field, under the button. */
function Said({ id, failure, field }: { id: string; failure: Failure | null; field: MatrixField | null }) {
  if (!failure || failure.field !== field) return null
  return (
    <motion.p
      id={id}
      role="alert"
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24, ease }}
      className={cn('mt-2 px-4 text-footnote text-pretty text-danger', field === null && 'text-center')}
    >
      {failure.message}
    </motion.p>
  )
}

/** Grows in under the fields above it, when Matrix needs one more thing. */
function Reveal({ show, children }: { show: boolean; children: ReactNode }) {
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.div
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: 'auto' }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: 0.28, ease }}
          className="-mx-1 overflow-hidden px-1"
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  )
}

const domainOf = (address: string) => normalizeAddress(address).split(':').slice(1).join(':') || 'its server'

const addressProps = {
  type: 'text',
  inputMode: 'email',
  autoComplete: 'off',
  autoCapitalize: 'none',
  autoCorrect: 'off',
  spellCheck: false,
} as const

// ── Not set up ──────────────────────────────────────────────────────────────

function Intro({ agent, onStart }: { agent: Agent; onStart: () => void }) {
  const points: [ReactNode, string, string][] = [
    [
      <PersonIcon key="p" size={21} />,
      'An account of its own',
      `${agent.name} signs in to Matrix as itself, on any server.`,
    ],
    [<LockIcon key="l" size={21} />, 'Encrypted end to end', 'Not even your Matrix server can read what you say.'],
    [<ChatIcon key="m" size={21} />, `The same ${agent.name}`, 'Same memory, and your chats show up here.'],
  ]
  return (
    <div className="pt-4">
      <Hero agent={agent} />
      <Heading title={`Text ${agent.name} from Matrix`}>Message {agent.name} from Element, or any Matrix app.</Heading>
      <ul className="mt-7 space-y-4 px-1">
        {points.map(([icon, title, body], i) => (
          <motion.li
            key={title}
            className="flex gap-3.5"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.38, ease, delay: 0.08 + i * 0.05 }}
          >
            <span className="flex size-9 flex-none items-center justify-center rounded-full bg-accent-soft text-accent">
              {icon}
            </span>
            <span className="min-w-0 pt-px">
              <span className="block text-subhead font-medium text-ink">{title}</span>
              <span className="block text-footnote text-ink-2">{body}</span>
            </span>
          </motion.li>
        ))}
      </ul>
      <div className="mt-8">
        <Button variant="accent" size="lg" onClick={onStart}>
          Set up Matrix
        </Button>
        <p className="mt-3 text-center text-footnote text-balance text-ink-3">
          You’ll need a Matrix account for {agent.name}.
        </p>
      </div>
    </div>
  )
}

// ── Step 1: the agent's own account ─────────────────────────────────────────

function Account({
  agent,
  draft,
  onDraft,
  onSignedIn,
}: {
  agent: Agent
  draft: Draft
  onDraft: (d: Draft) => void
  onSignedIn: (s: SignedIn) => void
}) {
  const id = useId()
  const [checking, setChecking] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)
  const address = useRef<HTMLInputElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const server = useRef<HTMLInputElement>(null)
  const recoveryKey = useRef<HTMLInputElement>(null)
  const refs: Partial<Record<MatrixField, React.RefObject<HTMLInputElement | null>>> = {
    address,
    password,
    server,
    recoveryKey,
  }
  const focus = (field: MatrixField | null) => field && requestAnimationFrame(() => refs[field]?.current?.focus())

  const asks = (what: Ask) => draft.asks.includes(what)
  const marked = (field: MatrixField) => failure?.field === field
  const invalid = (field: MatrixField) =>
    marked(field) ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-${field}` } : {}
  const edit = (field: MatrixField, changes: Partial<Draft>) => {
    if (failure && (failure.field === field || failure.field === null)) setFailure(null)
    onDraft({ ...draft, ...changes })
  }
  const example = `@${agent.name.toLowerCase().replace(/[^a-z0-9._-]+/g, '') || 'agent'}:matrix.org`

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (checking) return
    const missing: Failure | null = !looksLikeAddress(draft.address)
      ? {
          field: 'address',
          message: draft.address.trim()
            ? `A Matrix address looks like ${example}.`
            : `Enter ${agent.name}’s Matrix address.`,
        }
      : !draft.password
        ? { field: 'password', message: 'Enter its password.' }
        : asks('server') && !draft.server.trim()
          ? { field: 'server', message: 'Enter the address of its Matrix server.' }
          : asks('recoveryKey') && !draft.recoveryKey.trim()
            ? { field: 'recoveryKey', message: 'Enter its recovery key.' }
            : null
    if (missing) {
      setFailure(missing)
      focus(missing.field)
      return
    }
    setChecking(true)
    setFailure(null)
    try {
      const signedIn = await signInMatrix(agent.id, {
        address: normalizeAddress(draft.address),
        password: draft.password,
        name: agent.name,
        ...(asks('server') && { server: draft.server.trim() }),
        ...(asks('recoveryKey') && { recoveryKey: draft.recoveryKey.trim() }),
      })
      haptic('success')
      onSignedIn(signedIn)
    } catch (error) {
      const err = error instanceof MatrixError ? error : new MatrixError((error as Error).message)
      haptic('warning')
      if (err.needs && !asks(err.needs)) {
        // One more thing to ask: the new field says why, so nothing's wrong yet.
        onDraft({ ...draft, asks: [...draft.asks, err.needs] })
        focus(err.needs)
      } else {
        setFailure({ field: err.field, message: err.message })
        focus(err.field)
      }
    } finally {
      setChecking(false)
    }
  }

  return (
    <form className="pb-1" onSubmit={submit} noValidate>
      <Pair agent={agent} icon={glyph} state="linking" buddy="listening" />
      <Heading title={`Sign ${agent.name} in to Matrix`}>Use an account made for {agent.name}, not your own.</Heading>

      <fieldset disabled={checking} className="contents">
        <div className="mt-7">
          <Label htmlFor={`${id}-a`}>{agent.name}’s Matrix address</Label>
          <TextField
            {...addressProps}
            id={`${id}-a`}
            ref={address}
            enterKeyHint="next"
            placeholder={example}
            value={draft.address}
            onChange={(e) => edit('address', { address: e.target.value })}
            className={cn(marked('address') && DANGER)}
            {...invalid('address')}
          />
          <Said id={`${id}-address`} failure={failure} field="address" />
        </div>
        <div className="mt-3">
          <SecretField
            ref={password}
            placeholder="Password"
            aria-label={`${agent.name}’s Matrix password`}
            autoComplete="off"
            enterKeyHint="go"
            value={draft.password}
            onChange={(e) => edit('password', { password: e.target.value })}
            className={cn(marked('password') && DANGER)}
            {...invalid('password')}
          />
          <Said id={`${id}-password`} failure={failure} field="password" />
        </div>

        <Reveal show={asks('server')}>
          <div className="pt-5">
            <Label htmlFor={`${id}-s`}>Its Matrix server</Label>
            <TextField
              {...addressProps}
              type="url"
              inputMode="url"
              id={`${id}-s`}
              ref={server}
              placeholder="https://matrix.example.org"
              value={draft.server}
              onChange={(e) => edit('server', { server: e.target.value })}
              className={cn(marked('server') && DANGER)}
              {...invalid('server')}
            />
            {marked('server') ? (
              <Said id={`${id}-server`} failure={failure} field="server" />
            ) : (
              <p className="mt-2 px-4 text-footnote text-pretty text-ink-3">
                Murmur couldn’t find {domainOf(draft.address)} on its own. Use the server you’d sign in to it with in a
                Matrix app.
              </p>
            )}
          </div>
        </Reveal>

        <Reveal show={asks('recoveryKey')}>
          <div className="pt-5">
            <Label htmlFor={`${id}-k`}>Its recovery key</Label>
            <SecretField
              id={`${id}-k`}
              ref={recoveryKey}
              autoComplete="off"
              placeholder="EsTj 3yST y93F SLpB …"
              value={draft.recoveryKey}
              onChange={(e) => edit('recoveryKey', { recoveryKey: e.target.value })}
              className={cn(marked('recoveryKey') && DANGER)}
              {...invalid('recoveryKey')}
            />
            {marked('recoveryKey') ? (
              <Said id={`${id}-recoveryKey`} failure={failure} field="recoveryKey" />
            ) : (
              <p className="mt-2 px-4 text-footnote text-pretty text-ink-3">
                This account was set up in a Matrix app, which gave it a recovery key. {agent.name} needs it so your
                Matrix apps trust it.
              </p>
            )}
          </div>
        </Reveal>
      </fieldset>

      <div className="mt-7">
        <Button variant="accent" size="lg" type="submit" loading={checking}>
          Continue
        </Button>
        <Said id={`${id}-form`} failure={failure} field={null} />
      </div>
      <p className="mt-4 text-center text-footnote text-ink-3">
        No account for {agent.name} yet?{' '}
        <OutLink href={SIGN_UP}>
          Make one at matrix.org
          <ArrowUpRight size={14} strokeWidth={2.25} aria-hidden />
        </OutLink>
      </p>
    </form>
  )
}

// ── Step 2: who it's for ────────────────────────────────────────────────────

function Owner({
  agent,
  signedIn,
  owner,
  onOwner,
  failure,
  onFailure,
  onSaved,
}: {
  agent: Agent
  signedIn: SignedIn
  owner: string
  onOwner: (owner: string) => void
  failure: Failure | null
  onFailure: (f: Failure | null) => void
  onSaved: () => void
}) {
  const id = useId()
  const ref = useRef<HTMLInputElement>(null)
  const server = signedIn.userId.split(':').slice(1).join(':') || 'matrix.org'
  useEffect(() => {
    if (failure) ref.current?.focus()
  }, [])

  async function submit(e: FormEvent) {
    e.preventDefault()
    const address = normalizeAddress(owner)
    const problem = !looksLikeAddress(owner)
      ? owner.trim()
        ? `A Matrix address looks like @you:${server}.`
        : 'Enter your own Matrix address.'
      : address === signedIn.userId
        ? `That’s ${agent.name}’s address. Enter your own.`
        : null
    if (problem) {
      onFailure({ field: 'owner', message: problem })
      ref.current?.focus()
      return
    }
    onFailure(null)
    try {
      await connectMatrix(agent.id, signedIn.setup, address, agent.name)
      haptic('success')
      onSaved()
    } catch (error) {
      // A problem with the address comes back here; anything else is shown as the setup failing.
      if (error instanceof MatrixError && error.field) {
        onFailure({ field: error.field, message: error.message })
        haptic('warning')
      } else onSaved()
    }
  }

  return (
    <form className="pb-1" onSubmit={submit} noValidate>
      <Pair agent={agent} icon={glyph} state="linking" buddy="listening" />
      <Heading title={`Where should ${agent.name} find you?`}>
        Your own Matrix address. {agent.name} will invite you to a chat that only you can use.
      </Heading>
      <div className="mt-7">
        <Label htmlFor={`${id}-o`}>Your Matrix address</Label>
        <TextField
          {...addressProps}
          id={`${id}-o`}
          ref={ref}
          enterKeyHint="go"
          placeholder={`@you:${server}`}
          value={owner}
          autoFocus={!owner}
          onChange={(e) => {
            if (failure) onFailure(null)
            onOwner(e.target.value)
          }}
          className={cn(failure?.field === 'owner' && DANGER)}
          {...(failure?.field === 'owner' && { 'aria-invalid': true, 'aria-describedby': `${id}-owner` })}
        />
        <Said id={`${id}-owner`} failure={failure} field="owner" />
      </div>
      <div className="mt-7">
        <Button variant="accent" size="lg" type="submit">
          Invite me
        </Button>
      </div>
      <p className="mt-4 text-center text-footnote text-balance text-ink-3">
        {agent.name} is signed in as <span className="font-medium text-ink-2">{signedIn.userId}</span>
      </p>
    </form>
  )
}

// ── Saving, the invite, joined ──────────────────────────────────────────────

/**
 * One moment from saving to talking: the dotted line between Matrix and the
 * agent draws solid as the invite goes out, and the agent beams when you join.
 */
function Finish({
  agent,
  phase,
  account,
  onClose,
}: {
  agent: Agent
  phase: 'saving' | 'invited' | 'joined'
  account?: MatrixAccount
  onClose: () => void
}) {
  const reduce = useReducedMotion()
  useEffect(() => {
    if (phase !== 'saving') navigator.vibrate?.(12)
  }, [phase])
  const rise = (delay: number) => ({
    initial: reduce ? { opacity: 0 } : { opacity: 0, y: 8 },
    animate: { opacity: 1, y: 0 },
    transition: reduce ? { duration: 0.15, delay } : { duration: 0.42, ease, delay },
  })
  const saving = phase === 'saving'
  return (
    <div className="flex flex-col items-center pt-4 pb-2 text-center">
      <Pair
        agent={agent}
        icon={glyph}
        state={saving ? 'linking' : 'linked'}
        buddy={saving ? 'working' : phase === 'joined' ? 'done' : 'waiting'}
      />
      <AnimatePresence mode="popLayout" initial={false}>
        {saving ? (
          <motion.div key="saving" exit={{ opacity: 0, transition: { duration: 0.12 } }}>
            <Heading title={<span className="text-shimmer">Connecting {agent.name} to Matrix</span>}>
              Signing in and setting up encryption. This takes a few seconds.
            </Heading>
          </motion.div>
        ) : phase === 'invited' ? (
          <motion.div key="invited" className="w-full" {...rise(0.12)}>
            <Heading title={`${agent.name} sent you an invite`}>Accept it in your Matrix app, then say hi.</Heading>
          </motion.div>
        ) : (
          <motion.div key="joined" className="w-full" {...rise(0.05)}>
            <Heading title={`${agent.name} is on Matrix`}>Say hi. Only you can message it there.</Heading>
          </motion.div>
        )}
      </AnimatePresence>
      {/* Held in place (unseen) while saving, so nothing shifts when it's done. */}
      <motion.div
        className={cn('mt-8 w-full space-y-2', saving && 'invisible')}
        aria-hidden={saving}
        initial={false}
        animate={saving ? rise(0).initial : rise(0.2).animate}
        transition={rise(0.2).transition}
      >
        <OpenInMatrix href={matrixLink(account?.room ?? account?.userId ?? '', account?.userId)} />
        {phase === 'joined' ? (
          <Button variant="secondary" size="lg" onClick={onClose}>
            Done
          </Button>
        ) : (
          <Waiting />
        )}
      </motion.div>
    </div>
  )
}

function OpenInMatrix({ href }: { href: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="pressable flex h-13 w-full items-center justify-center gap-2 rounded-full bg-accent text-body font-medium text-accent-ink hover:brightness-105"
    >
      Open in Matrix
    </a>
  )
}

/** Holds the Done button's place while the invite is out, listening for you to accept it. */
function Waiting() {
  return (
    <div className="flex h-13 items-center justify-center gap-2.5 text-footnote text-ink-2" aria-live="polite">
      <span className="relative flex size-2">
        <span className="absolute inset-0 animate-ping rounded-full bg-accent opacity-60 [animation-duration:1.6s]" />
        <span className="relative size-2 rounded-full bg-accent" />
      </span>
      Waiting for you to join
    </div>
  )
}

function Failed({ agent, message, onAgain }: { agent: Agent; message?: string; onAgain: () => void }) {
  return (
    <div className="flex flex-col items-center pt-6 text-center">
      <Hero agent={agent} state="error" badge={false} />
      <Heading title="Matrix didn’t connect">{message ?? 'Something went wrong.'}</Heading>
      <div className="mt-8 w-full space-y-2">
        <Button variant="accent" size="lg" onClick={onAgain}>
          Try again
        </Button>
        <Button variant="ghost" size="lg" onClick={() => clearMatrixSetup(agent.id)}>
          Back
        </Button>
      </div>
    </div>
  )
}

// ── Already set up ──────────────────────────────────────────────────────────

function Connected({
  agent,
  status,
  onSignInAgain,
}: {
  agent: Agent
  status: MatrixStatus
  onSignInAgain: () => void
}) {
  const qc = useQueryClient()
  const account = status.account
  const disconnect = async () => {
    try {
      await disconnectMatrix(agent.id)
      qc.setQueryData(matrixKey(agent.id), { state: 'off' } satisfies MatrixStatus)
      void qc.invalidateQueries({ queryKey: matrixKey(agent.id) })
      toast(`${agent.name} is off Matrix`)
    } catch (e) {
      toast.error('Couldn’t disconnect Matrix. Try again.')
      throw e
    }
  }
  const signedOut = status.state === 'problem' && status.signedOut
  const pill =
    status.state === 'connected'
      ? { dot: 'bg-success', text: account ? `Connected as ${account.userId}` : 'Connected' }
      : status.state === 'starting'
        ? { dot: 'bg-warning animate-pulse', text: 'Connecting…' }
        : { dot: 'bg-danger', text: status.problem ?? 'Not connected' }

  return (
    <div className="flex flex-col items-center pt-4 text-center">
      <Hero agent={agent} state={status.state === 'problem' ? 'offline' : 'idle'} />
      <p className="mt-5 text-title font-semibold tracking-[-0.02em]">{agent.name} on Matrix</p>
      <motion.div
        key={pill.text}
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, ease }}
        className="mt-2 inline-flex max-w-full items-center gap-2 rounded-full bg-fill-1 px-3.5 py-1.5 text-footnote text-ink-2"
      >
        <span className={cn('size-2 flex-none rounded-full', pill.dot)} />
        <span className="truncate">{pill.text}</span>
      </motion.div>

      <GatewayOff agentId={agent.id} title={`${agent.name} can’t answer on Matrix`} className="mt-6 w-full" />

      <div className="mt-8 w-full">
        {signedOut ? (
          <Button variant="accent" size="lg" onClick={onSignInAgain}>
            Sign in again
          </Button>
        ) : (
          account && <OpenInMatrix href={matrixLink(account.room ?? account.userId, account.userId)} />
        )}
        <p className="mt-3 px-4 text-footnote text-balance text-ink-3 first:mt-0">
          {signedOut ? (
            <>Matrix signed {agent.name} out, maybe after its password changed. Sign in again to bring it back.</>
          ) : account?.owner ? (
            <>
              Only you, <span className="font-medium text-ink-2">{account.owner}</span>, can message {agent.name} there.
            </>
          ) : (
            <>Only you can message {agent.name} there.</>
          )}
          {!signedOut && ' Your Matrix chats show up here too.'}
        </p>
      </div>

      <ConfirmCard
        className="mt-8 w-full"
        label="Disconnect Matrix"
        title="Disconnect Matrix?"
        body={`${agent.name} will stop answering there and sign out of its Matrix account. You can set it up again any time.`}
        confirm="Disconnect"
        onConfirm={disconnect}
      />
    </div>
  )
}
