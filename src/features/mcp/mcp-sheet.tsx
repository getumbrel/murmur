import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'wouter'
import { toast } from 'sonner'
import { Check, LockKeyhole, Plus } from 'lucide-react'
import { Sheet } from '@/ui/sheet'
import { Pages } from '@/ui/pages'
import { Button } from '@/ui/button'
import { ConfirmCard } from '@/ui/confirm-card'
import { Toggle } from '@/ui/toggle'
import { ListGroup, ListRow } from '@/ui/list'
import { SecretField, TextField } from '@/ui/field'
import { IconChip, PlugIcon } from '@/ui/icons'
import { Skeleton } from '@/ui/skeleton'
import { cn } from '@/lib/cn'
import { haptic } from '@/lib/haptics'
import type { Agent } from '@/state/agents'
import {
  cancelConnect,
  clearConnection,
  forgetFinished,
  isBusy,
  leaveSignIn,
  openSignIn,
  openSignInTab,
  removeApp,
  useConnection,
  useConnections,
  type AppServer,
} from '@/state/apps'
import { CATALOG_NAMES } from '@/state/apps-catalog'
import {
  addServer,
  normalizeAddress,
  placeOf,
  rekeyServer,
  setServerEnabled,
  signInToServer,
  toolLine,
  useOwnServers,
  useReach,
  useServerReach,
  type Problem,
  type Reach,
  type Tool,
} from '@/state/mcp-servers'
import { originOf } from '@/state/vault'
import { OverKeys } from '@/features/chat/use-keyboard-inset'
import { queueOpeningLine } from '@/features/chat-screen/opening-line'
import { AppIcon } from '@/features/apps/app-icon'
import { Connecting } from '@/features/apps/connecting'
import { appName } from '@/features/apps/marks'
import { Heading, lift, Pair, RowStatus, SIGN_IN_OPENS } from '@/features/apps/parts'
import { WebsiteArt } from '@/features/apps/other'

// An agent's MCP servers: ones it connects to straight, by their address,
// for anything that offers one (Home Assistant, n8n, a server of your own).
// A list of what it has, each with how it's doing, and a way to add one:
// paste the address, and Murmur has Hermes say hello to it. What comes back
// decides the next step: connected (here's what it can do), a sign-in or a
// key, it's a website (a login in Passwords instead), or it can't be reached.
// Apps from the catalog live in Apps; these are the rest.

type Props = {
  agent: Agent
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Hands off to Passwords, on a new login for a website pasted as a server. */
  onAddLogin: (site?: string) => void
  /** Opened from a chat: a question to try is asked there, not in a new chat. */
  onAsk?: (question: string) => void
}

/** `resume`: a server that's being signed in to, from before the sheet was left. */
type Route = { to: 'list' } | { to: 'add'; resume?: AppServer } | { to: 'server'; name: string }

const ease = [0.16, 1, 0.3, 1] as const

export function McpSheet({ agent, open, onOpenChange, onAddLogin, onAsk }: Props) {
  const servers = useOwnServers(agent.id, open)
  const [route, setRoute] = useState<Route>({ to: 'list' })
  const [dir, setDir] = useState(1)
  // Bumped to start a new add, so the form opens empty.
  const [attempt, setAttempt] = useState(0)

  const go = (next: Route) => {
    setDir(next.to === 'list' ? -1 : 1)
    if (next.to === 'add') setAttempt((n) => n + 1)
    setRoute(next)
  }

  useEffect(() => {
    if (open) return
    const t = setTimeout(() => setRoute({ to: 'list' }), 400)
    return () => clearTimeout(t)
  }, [open])

  const server = route.to === 'server' ? servers.data?.find((s) => s.name === route.name) : undefined
  const close = () => onOpenChange(false)

  const title = route.to === 'list' ? 'MCP servers' : route.to === 'add' ? 'MCP server' : appName(route.name)

  const view = () => {
    switch (route.to) {
      case 'list':
        return (
          <List
            agent={agent}
            open={open}
            servers={servers.data}
            failed={servers.isError}
            onOpen={(name) => {
              // How it went is in the list by now.
              forgetFinished(agent.id)
              go({ to: 'server', name })
            }}
            onResume={(resume) => go({ to: 'add', resume })}
            onAdd={() => go({ to: 'add' })}
          />
        )
      case 'add':
        return (
          <Add
            key={attempt}
            agent={agent}
            servers={servers.data}
            resume={route.resume}
            onAddLogin={(site) => {
              close()
              onAddLogin(site)
            }}
            onAsk={onAsk}
            onClose={close}
            onDone={() => go({ to: 'list' })}
          />
        )
      case 'server':
        return server ? <ServerView agent={agent} server={server} onRemoved={() => go({ to: 'list' })} /> : null
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      back={route.to === 'list' ? undefined : { label: 'MCP servers', onBack: () => go({ to: 'list' }) }}
      width={520}
      className="hue-scope over-keys"
      style={{ '--hue': agent.hue } as CSSProperties}
    >
      <OverKeys />
      <Pages page={route.to === 'server' ? `server:${route.name}` : route.to} dir={dir}>
        {view()}
      </Pages>
    </Sheet>
  )
}

/** A server, as the plug on the agent's colour: before it has a name of its own. */
const plugArt = <IconChip icon={PlugIcon} size={68} radius={15} className={lift} />

// ── The list ────────────────────────────────────────────────────────────────

function List({
  agent,
  open,
  servers,
  failed,
  onOpen,
  onResume,
  onAdd,
}: {
  agent: Agent
  open: boolean
  servers: AppServer[] | undefined
  failed: boolean
  onOpen: (name: string) => void
  onResume: (server: AppServer) => void
  onAdd: () => void
}) {
  const reach = useReach(agent.id, servers, open)
  const connections = useConnections()
  if (failed && !servers)
    return (
      <div className="py-10 text-center">
        <p className="text-subhead text-ink-2">Couldn’t reach Hermes. Check that it’s running, then try again.</p>
      </div>
    )
  return (
    <div className="pb-1">
      <p className="px-4 pt-1 pb-4 text-subhead text-pretty text-ink-2">
        Servers {agent.name} connects to directly, by their address. Many apps offer one now.
      </p>
      {!servers ? (
        <div className="list-group overflow-hidden rounded-xl bg-fill-1" aria-busy aria-label="Loading">
          <div className="flex h-15 items-center gap-3 px-4">
            <Skeleton className="size-[29px] rounded-[7px]" />
            <span className="flex-1 space-y-2">
              <Skeleton className="block h-3 w-28 rounded-full" />
              <Skeleton className="block h-2.5 w-40 rounded-full" />
            </span>
          </div>
        </div>
      ) : (
        servers.length > 0 && (
          <ListGroup>
            {servers.map((s) => {
              const connection = connections[`${agent.id}\n${s.name}`]
              const busy = isBusy(connection?.phase)
              return (
                <ListRow
                  key={s.name}
                  icon={<AppIcon name={s.name} size={29} className={cn(!s.enabled && 'opacity-45')} />}
                  title={appName(s.name)}
                  subtitle={
                    <RowStatus id={busy ? 'busy' : statusId(s, reach[s.name])}>
                      {busy ? 'Signing in…' : status(s, reach[s.name])}
                    </RowStatus>
                  }
                  chevron
                  onClick={() => (busy && connection.added ? onResume(s) : onOpen(s.name))}
                />
              )
            })}
          </ListGroup>
        )
      )}
      <div className={servers?.length ? 'mt-6' : 'mt-2'}>
        <Button variant="accent" size="lg" onClick={onAdd}>
          <Plus size={18} strokeWidth={2.25} aria-hidden />
          Add an MCP server
        </Button>
      </div>
    </div>
  )
}

const statusId = (s: AppServer, reach: Reach | undefined) => (!s.enabled ? 'off' : (reach?.state ?? 'checking'))

/** A row's second line: where it is and what it offers, or what's wrong. */
function status(s: AppServer, reach: Reach | undefined): ReactNode {
  const place = placeOf(s.url) || s.command || ''
  if (!s.enabled) return 'Off'
  if (reach?.state === 'signin') return <span className="text-accent">Sign in again</span>
  if (reach?.state === 'key')
    return <span className="text-accent">{s.auth === 'header' ? 'Wants a key' : 'Wants a sign-in or a key'}</span>
  if (reach?.state === 'down') return 'Can’t reach it right now'
  return (
    <span className="flex items-center gap-1.5">
      <span
        aria-hidden
        className={cn('size-1.5 flex-none rounded-full transition-colors', reach ? 'bg-success' : 'bg-fill-3')}
      />
      <span className="truncate">
        {place}
        {reach?.state === 'ok' && ` · ${tools(reach.tools.length)}`}
      </span>
    </span>
  )
}

const tools = (n: number) => (n === 1 ? '1 tool' : `${n} tools`)

// ── Adding one ──────────────────────────────────────────────────────────────

type Phase =
  | { at: 'form' }
  | { at: 'checking'; keyed: boolean }
  | { at: 'problem'; problem: Problem | 'address' }
  /** It has a sign-in: how that's going is in useConnection. */
  | { at: 'sign-in'; name: string }
  | { at: 'connected'; name: string; tools: Tool[] }

function Add({
  agent,
  servers,
  resume,
  onAddLogin,
  onAsk,
  onClose,
  onDone,
}: {
  agent: Agent
  servers: AppServer[] | undefined
  resume?: AppServer
  onAddLogin: (site?: string) => void
  onAsk?: (question: string) => void
  onClose: () => void
  onDone: () => void
}) {
  const qc = useQueryClient()
  const [, navigate] = useLocation()
  const [address, setAddress] = useState(resume?.url ?? '')
  const [key, setKey] = useState('')
  const [phase, setPhase] = useState<Phase>(resume ? { at: 'sign-in', name: resume.name } : { at: 'form' })
  // Why it's a key: the server wants one, its sign-in can't be used here, or the person would rather.
  const [why, setWhy] = useState<'key' | 'insecure' | 'chosen'>('key')
  // The name it had while it waited to be signed in to, for as long as it's the same server.
  const named = useRef(resume?.name)
  // Still showing when Hermes answers (it can take a while): only then does the answer change what's shown.
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  const signingIn = phase.at === 'sign-in' ? phase.name : undefined
  const connection = useConnection(agent.id, signingIn)
  useEffect(() => {
    if (signingIn) return () => leaveSignIn(qc, agent.id, signingIn)
  }, [qc, agent.id, signingIn])
  const signedIn = connection?.phase === 'done'
  useEffect(() => {
    if (signedIn) haptic('success')
  }, [signedIn])

  // Asked for a key: what's tried next goes with one.
  const wantsKey =
    (phase.at === 'problem' && (phase.problem === 'key' || phase.problem === 'wrong-key' || phase.problem === 'insecure')) ||
    (phase.at === 'checking' && phase.keyed)

  // Lets go of the sign-in. What's tried next waits until that's done, or it would find its name taken.
  const letGo = useRef<Promise<void>>(undefined)
  const stopSignIn = (next: Phase) => {
    if (signingIn) letGo.current = cancelConnect(qc, agent.id, signingIn)
    setPhase(next)
  }

  const connect = async (withKey: boolean) => {
    if (!normalizeAddress(address)) return setPhase({ at: 'problem', problem: 'address' })
    setPhase({ at: 'checking', keyed: withKey })
    await letGo.current
    const taken = new Set([...(servers ?? []).map((s) => s.name), ...CATALOG_NAMES])
    const result = await addServer(qc, agent.id, { address, key: withKey ? key : undefined, name: named.current, taken })
    // Left before there was a sign-in to open: nothing's kept waiting for one.
    if (!live.current) return void (!result.ok && result.problem === 'sign-in' && cancelConnect(qc, agent.id, result.name))
    if (result.ok) {
      haptic('success')
      setPhase({ at: 'connected', name: result.name, tools: result.tools })
    } else if (result.problem === 'sign-in') {
      named.current = result.name
      setPhase({ at: 'sign-in', name: result.name })
    } else {
      haptic('warning')
      if (result.problem === 'key' || result.problem === 'insecure') setWhy(result.problem)
      setPhase({ at: 'problem', problem: result.problem })
    }
  }

  const checking = phase.at === 'checking'
  const problem = phase.at === 'problem' ? phase.problem : null
  const host = placeOf(normalizeAddress(address))
  const site = originOf(address) ? host : undefined

  const connected =
    phase.at === 'connected' ? phase : signingIn && signedIn ? { name: signingIn, tools: connection.tools ?? [] } : null
  if (connected) {
    const label = appName(connected.name)
    const question = `What can you do with ${label}?`
    return (
      <Step id="connected">
        <Pair agent={agent} icon={connected.name} state="linked" />
        <Heading title={`${label} is connected`}>
          {connected.tools.length ? `Here’s what ${agent.name} can do with it now.` : `${agent.name} can use it from its next chat.`}
        </Heading>
        {connected.tools.length > 0 && <ToolList tools={connected.tools} className="mt-6" />}
        <div className="mt-6 grid gap-2">
          <Button
            variant="accent"
            size="lg"
            onClick={() => {
              onClose()
              if (onAsk) return onAsk(question)
              queueOpeningLine(agent.id, question)
              navigate(`/chat/${agent.id}/new`)
            }}
          >
            Ask {agent.name} about it
          </Button>
          <Button variant="ghost" size="lg" onClick={onDone}>
            Done
          </Button>
        </div>
      </Step>
    )
  }

  if (signingIn && connection)
    return (
      <Step id="sign-in">
        <Connecting
          agent={agent}
          icon={signingIn}
          name={appName(signingIn)}
          phase={connection.phase === 'adding' ? 'starting' : connection.phase}
          starting={{ title: `Sign in to ${appName(signingIn)}`, words: SIGN_IN_OPENS }}
          done={null}
          message={connection.message}
          back="Try another address"
          onOpen={() => openSignIn(agent.id, signingIn)}
          onCancel={() => stopSignIn({ at: 'form' })}
          onRetry={() => void connect(false)}
          onBack={() => stopSignIn({ at: 'form' })}
          onClose={onDone}
        />
        <ForHost
          host={host}
          action="Use a key instead"
          onClick={() => {
            setWhy('chosen')
            stopSignIn({ at: 'problem', problem: 'key' })
          }}
        />
      </Step>
    )

  if (problem === 'website')
    return (
      <Step id="website">
        <Pair agent={agent} icon={<WebsiteArt size={68} className={lift} />} state="broken" />
        <Heading title="That’s a website">
          {site
            ? `It isn’t an MCP server, but ${agent.name} can still use ${site} in its web browser once it has a login.`
            : 'It isn’t an MCP server. If it offers one, the address is in its settings.'}
        </Heading>
        <div className="mt-7 grid gap-2">
          {site && (
            <Button variant="accent" size="lg" onClick={() => onAddLogin(originOf(address))}>
              <Plus size={18} strokeWidth={2.25} aria-hidden />
              Add a login for {site}
            </Button>
          )}
          <Button variant={site ? 'ghost' : 'accent'} size="lg" onClick={() => setPhase({ at: 'form' })}>
            Try another address
          </Button>
        </div>
      </Step>
    )

  const [title, body] = words(agent.name, wantsKey && problem !== 'wrong-key' ? why : problem)
  const broken = problem === 'unreachable' || problem === 'not-there' || problem === 'other' || problem === 'address'

  return (
    <Step id={wantsKey ? 'key' : 'address'}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (checking) return
          if (wantsKey ? key.trim() : address.trim()) void connect(wantsKey)
        }}
      >
        <Pair agent={agent} icon={plugArt} state={broken ? 'broken' : 'linking'} />
        <Heading title={title}>{body}</Heading>
        <div className="mt-6">
          {wantsKey ? (
            <SecretField
              autoFocus
              value={key}
              onChange={(e) => setKey(e.target.value)}
              disabled={checking}
              aria-label="Key"
              placeholder="Paste the key"
              className={cn(problem === 'wrong-key' && 'shadow-[inset_0_0_0_1.5px_var(--danger)]')}
            />
          ) : (
            <TextField
              autoFocus
              value={address}
              onChange={(e) => {
                setAddress(e.target.value)
                named.current = undefined
                if (problem) setPhase({ at: 'form' })
              }}
              disabled={checking}
              aria-label="Address"
              placeholder="https://"
              inputMode="url"
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className={cn(broken && 'shadow-[inset_0_0_0_1.5px_var(--danger)]')}
            />
          )}
        </div>
        <div className="mt-4">
          <Button
            type="submit"
            variant="accent"
            size="lg"
            loading={checking}
            disabled={!(wantsKey ? key.trim() : address.trim())}
          >
            {broken && problem !== 'address' ? 'Try again' : 'Connect'}
          </Button>
        </div>
        <p className="mt-4 px-4 text-center text-footnote text-balance text-ink-3">
          {checking ? (
            'Saying hello to the server. This can take a few seconds.'
          ) : wantsKey ? (
            <>
              <LockKeyhole size={13} strokeWidth={2} aria-hidden className="mr-1.5 inline-block align-[-2px]" />
              Kept with {agent.name}, never shown again.
            </>
          ) : (
            `Only add a server you trust. ${agent.name} can use everything it offers.`
          )}
        </p>
        {wantsKey && !checking && host && (
          <ForHost
            host={host}
            action="Change"
            onClick={() => {
              setKey('')
              setPhase({ at: 'form' })
            }}
          />
        )}
      </form>
    </Step>
  )
}

/** Which server a step is about, and another way to go. */
function ForHost({ host, action, onClick }: { host: string; action: string; onClick: () => void }) {
  return (
    <p className="mt-1 text-center text-footnote text-ink-3">
      For <span className="text-ink-2">{host}</span> ·{' '}
      <button
        type="button"
        onClick={onClick}
        className="relative font-medium text-accent hover:underline after:absolute after:-inset-x-1 after:-inset-y-3"
      >
        {action}
      </button>
    </p>
  )
}

/** What a step says, by what went wrong (or nothing yet). */
function words(name: string, problem: Problem | 'address' | 'chosen' | null): [string, string] {
  switch (problem) {
    case 'key':
      return ['It wants a key', 'This server only lets in agents with one. Look for an access token or API key in its settings.']
    case 'chosen':
      return ['Use a key', 'Look for an access token or API key in the server’s settings.']
    case 'insecure':
      return ['Sign in over https, or use a key', 'This server only lets people sign in on a secure address, and Murmur isn’t open on one.']
    case 'wrong-key':
      return ['It didn’t take that key', 'Check it’s copied whole, or make a new one in the server’s settings.']
    case 'unreachable':
      return [`${name} can’t reach it`, `Check the address, and that the server is on. It has to be reachable from where ${name} runs.`]
    case 'not-there':
      return ['No MCP server there', 'Something answered, but not a server. Check the whole address, including the part after the slash.']
    case 'address':
      return ['That isn’t an address', 'Paste the server’s whole address, like https://example.com/mcp.']
    case 'other':
      return ['Couldn’t connect', 'The server answered, but something went wrong. Try again in a moment.']
    default:
      return ['Add an MCP server', `Paste its address, and ${name} connects straight to it.`]
  }
}

/** One step of adding, rising in as the last one goes. */
function Step({ id, children }: { id: string; children: ReactNode }) {
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={id}
        className="pb-1"
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -4, transition: { duration: 0.14 } }}
        transition={{ duration: 0.32, ease }}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  )
}

/** What a server lets the agent do, a line each: the first few, and how many more. */
function ToolList({ tools: list, className }: { tools: Tool[]; className?: string }) {
  const [more, setMore] = useState(false)
  const shown = more ? list : list.slice(0, 4)
  const rest = list.length - shown.length
  return (
    <ul className={cn('rounded-xl bg-fill-1 px-4 py-1', className)}>
      {shown.map((t, i) => (
        <li key={t.name} className={cn('flex items-start gap-3 py-2.5 text-body', i > 0 && 'hairline-t')}>
          <Check size={16} strokeWidth={2.5} className="mt-1 flex-none text-success" aria-hidden />
          <span className="min-w-0 text-pretty [overflow-wrap:anywhere]">{toolLine(t)}</span>
        </li>
      ))}
      {rest > 0 && (
        <li className="hairline-t">
          <button
            type="button"
            onClick={() => setMore(true)}
            className="w-full py-2.5 pl-7 text-left text-body text-ink-2 transition-colors hover:text-ink"
          >
            and {rest} more
          </button>
        </li>
      )}
    </ul>
  )
}

// ── One server ──────────────────────────────────────────────────────────────

function ServerView({ agent, server, onRemoved }: { agent: Agent; server: AppServer; onRemoved: () => void }) {
  const qc = useQueryClient()
  const [switching, setSwitching] = useState(false)
  const reach = useServerReach(agent.id, server, !switching)
  const label = appName(server.name)
  const [key, setKey] = useState('')
  const [saving, setSaving] = useState(false)
  const [refused, setRefused] = useState(false)
  const fail = () => toast.error('Couldn’t reach Hermes. Check that it’s running, then try again.')
  const state = reach.data?.state
  const offered = reach.data?.state === 'ok' ? reach.data.tools : []
  const connection = useConnection(agent.id, server.name)
  useEffect(() => () => leaveSignIn(qc, agent.id, server.name), [qc, agent.id, server.name])
  // One it hasn't signed in to may only take a key. So its page opens once there is one, not in the tap.
  const signedInBefore = server.auth === 'oauth'
  const maySignIn = signedInBefore || (state === 'key' && server.auth !== 'header')
  const signIn = () => void signInToServer(qc, agent.id, server, signedInBefore ? openSignInTab(label) : null)

  const rekey = async () => {
    if (!key.trim() || saving) return
    setSaving(true)
    const result = await rekeyServer(qc, agent.id, server, key).catch(() => ({ ok: false as const, problem: 'other' as const }))
    setSaving(false)
    if (result.ok) {
      setKey('')
      setRefused(false)
      haptic('success')
      return
    }
    setRefused(result.problem === 'wrong-key')
    if (result.problem !== 'wrong-key') toast.error('Couldn’t connect to it. Try again in a moment.')
  }

  if (connection)
    return (
      <Connecting
        agent={agent}
        icon={server.name}
        name={label}
        phase={connection.phase === 'adding' ? 'starting' : connection.phase}
        starting={{ title: `Sign in to ${label}`, words: SIGN_IN_OPENS }}
        done={<Heading title={`${agent.name} can now use ${label}`} />}
        message={connection.message}
        back="Not now"
        onOpen={() => openSignIn(agent.id, server.name)}
        onCancel={() => void cancelConnect(qc, agent.id, server.name)}
        onRetry={signIn}
        onBack={() => clearConnection(agent.id, server.name)}
        onClose={() => clearConnection(agent.id, server.name)}
      />
    )

  return (
    <div className="pb-1">
      <div className="flex flex-col items-center pt-3 text-center">
        <AppIcon name={server.name} size={72} className={lift} />
        <h2 className="mt-4 text-title font-semibold tracking-[-0.02em] text-balance">{label}</h2>
        <p className="mx-auto mt-1 max-w-80 text-subhead text-ink-2 select-text [overflow-wrap:anywhere]">
          {server.url ?? server.command}
        </p>
      </div>

      <div className="mt-7 space-y-6">
        <ListGroup>
          <ListRow
            title={`On for ${agent.name}`}
            trailing={
              <Toggle
                checked={server.enabled}
                onChange={(on) => {
                  setSwitching(true)
                  void setServerEnabled(qc, agent.id, server, on)
                    .catch(fail)
                    .finally(() => setSwitching(false))
                }}
                label={`${label} for ${agent.name}`}
              />
            }
          />
          {maySignIn && (
            <ListRow
              title={signedInBefore ? 'Sign in again' : 'Sign in'}
              subtitle={state === 'signin' ? `${label} needs you to sign in` : undefined}
              onClick={signIn}
              chevron
            />
          )}
        </ListGroup>

        {server.enabled &&
          (switching || reach.isPending ? (
            <div className="space-y-2" aria-busy aria-label="Checking">
              <Skeleton className="mx-4 h-2.5 w-28 rounded-full" />
              <Skeleton className="h-24 w-full rounded-xl" />
            </div>
          ) : state === 'ok' ? (
            offered.length > 0 && (
              <section>
                <h3 className="mb-2 px-4 text-footnote font-medium text-ink-2">What {agent.name} can do with it</h3>
                <ToolList tools={offered} />
              </section>
            )
          ) : state === 'key' ? (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void rekey()
              }}
            >
              <h3 className="px-4 text-body font-medium">
                {refused ? 'It didn’t take that key' : `It’s not letting ${agent.name} in`}
              </h3>
              <p className="mt-1 mb-3 px-4 text-subhead text-pretty text-ink-2">
                {refused
                  ? 'Check it’s copied whole, or make a new one in the server’s settings.'
                  : maySignIn
                    ? 'Sign in to it, or paste a key from its settings.'
                    : 'Its key may have run out. Paste a new one from the server’s settings.'}
              </p>
              <SecretField
                value={key}
                onChange={(e) => setKey(e.target.value)}
                disabled={saving}
                aria-label="New key"
                placeholder="Paste the key"
                className={cn(refused && 'shadow-[inset_0_0_0_1.5px_var(--danger)]')}
              />
              <div className="mt-3 flex justify-end">
                <Button type="submit" variant="accent" size="sm" loading={saving} disabled={!key.trim()}>
                  Save
                </Button>
              </div>
            </form>
          ) : state === 'signin' ? null : (
            <p className="px-4 text-subhead text-pretty text-ink-2">
              {agent.name} can’t reach it right now. Check that the server is on, and reachable from where {agent.name} runs.
            </p>
          ))}

        <ConfirmCard
          label={`Remove from ${agent.name}`}
          title={`Remove ${label}?`}
          body={`${agent.name} won’t be able to use it. You can add it again any time.`}
          confirm="Remove"
          onConfirm={() => {
            onRemoved()
            removeApp(qc, agent.id, server.name).catch(fail)
          }}
        />
      </div>
    </div>
  )
}
