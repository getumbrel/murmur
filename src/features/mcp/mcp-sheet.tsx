import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion, type Variants } from 'motion/react'
import { useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'wouter'
import { toast } from 'sonner'
import { Check, LockKeyhole, Plus } from 'lucide-react'
import { Sheet } from '@/ui/sheet'
import { Grow } from '@/ui/grow'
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
import { removeApp, type AppServer } from '@/state/apps'
import {
  addServer,
  normalizeAddress,
  placeOf,
  rekeyServer,
  setServerEnabled,
  toolLine,
  useCatalogNames,
  useOwnServers,
  useReach,
  useServerReach,
  type Problem,
  type Reach,
  type Tool,
} from '@/state/mcp-servers'
import { originOf } from '@/state/vault'
import { queueOpeningLine } from '@/features/chat-screen/opening-line'
import { AppIcon, appName } from '@/features/apps/app-icon'
import { Heading, lift, Pair, RowStatus } from '@/features/apps/parts'
import { WebsiteArt } from '@/features/apps/other'

// An agent's MCP servers: ones it connects to straight, by their address,
// for anything that offers one (Home Assistant, n8n, a server of your own).
// A list of what it has, each with how it's doing, and a way to add one:
// paste the address, and Murmur has Hermes say hello to it. What comes back
// decides the next step: connected (here's what it can do), it wants a key,
// it's a website (a login in Passwords instead), or it can't be reached.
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

type Route = { to: 'list' } | { to: 'add' } | { to: 'server'; name: string }

const ease = [0.16, 1, 0.3, 1] as const

export function McpSheet({ agent, open, onOpenChange, onAddLogin, onAsk }: Props) {
  const reduce = useReducedMotion()
  const servers = useOwnServers(agent.id, open)
  const [route, setRoute] = useState<Route>({ to: 'list' })
  const [dir, setDir] = useState(1)
  // Bumped to start a new add, so the form opens empty.
  const [attempt, setAttempt] = useState(0)

  const go = (next: Route) => {
    setDir(next.to === 'list' ? -1 : 1)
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

  const slide: Variants = {
    enter: (d: number) => ({ opacity: 0, x: reduce ? 0 : 16 * d }),
    center: { opacity: 1, x: 0, transition: { duration: reduce ? 0.15 : 0.3, ease } },
    exit: (d: number) => ({ opacity: 0, x: reduce ? 0 : -16 * d, transition: { duration: 0.14 } }),
  }
  const toTop = useCallback((el: HTMLElement | null) => {
    const body = el?.closest<HTMLElement>('[data-sheet-body]')
    if (body) body.scrollTop = 0
  }, [])

  const view = () => {
    switch (route.to) {
      case 'list':
        return (
          <List
            agent={agent}
            open={open}
            servers={servers.data}
            failed={servers.isError}
            onOpen={(name) => go({ to: 'server', name })}
            onAdd={() => {
              setAttempt((n) => n + 1)
              go({ to: 'add' })
            }}
          />
        )
      case 'add':
        return (
          <Add
            key={attempt}
            agent={agent}
            servers={servers.data}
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
      className="hue-scope"
      style={{ '--hue': agent.hue } as CSSProperties}
    >
      <Grow>
        <AnimatePresence mode="wait" initial={false} custom={dir}>
          <motion.div
            key={route.to === 'server' ? `server:${route.name}` : route.to}
            ref={toTop}
            custom={dir}
            variants={slide}
            initial="enter"
            animate="center"
            exit="exit"
          >
            {view()}
          </motion.div>
        </AnimatePresence>
      </Grow>
    </Sheet>
  )
}

/** A server, as the plug on the agent's colour: before it has a name of its own. */
function PlugArt({ size = 68 }: { size?: number }) {
  return <IconChip icon={PlugIcon} size={size} radius={Math.round(size * 0.2237)} className={lift} />
}

// ── The list ────────────────────────────────────────────────────────────────

function List({
  agent,
  open,
  servers,
  failed,
  onOpen,
  onAdd,
}: {
  agent: Agent
  open: boolean
  servers: AppServer[] | undefined
  failed: boolean
  onOpen: (name: string) => void
  onAdd: () => void
}) {
  const reach = useReach(agent.id, servers, open)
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
            {servers.map((s) => (
              <ListRow
                key={s.name}
                icon={<AppIcon name={s.name} size={29} className={cn(!s.enabled && 'opacity-45')} />}
                title={appName(s.name)}
                subtitle={<RowStatus id={statusId(s, reach[s.name])}>{status(s, reach[s.name])}</RowStatus>}
                chevron
                onClick={() => onOpen(s.name)}
              />
            ))}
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
  if (reach?.state === 'key') return <span className="text-accent">Wants a key</span>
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
  | { at: 'connected'; name: string; tools: Tool[] }

function Add({
  agent,
  servers,
  onAddLogin,
  onAsk,
  onClose,
  onDone,
}: {
  agent: Agent
  servers: AppServer[] | undefined
  onAddLogin: (site?: string) => void
  onAsk?: (question: string) => void
  onClose: () => void
  onDone: () => void
}) {
  const qc = useQueryClient()
  const [, navigate] = useLocation()
  const catalog = useCatalogNames(agent.id)
  const [address, setAddress] = useState('')
  const [key, setKey] = useState('')
  const [phase, setPhase] = useState<Phase>({ at: 'form' })
  // Still showing when Hermes answers (it can take a while): only then does the answer change what's shown.
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  // Asked for a key: what's tried next goes with one.
  const wantsKey =
    (phase.at === 'problem' && (phase.problem === 'key' || phase.problem === 'wrong-key')) ||
    (phase.at === 'checking' && phase.keyed)

  const connect = async (withKey: boolean) => {
    if (!normalizeAddress(address)) return setPhase({ at: 'problem', problem: 'address' })
    setPhase({ at: 'checking', keyed: withKey })
    const taken = new Set([...(servers ?? []).map((s) => s.name), ...(catalog ?? [])])
    const result = await addServer(qc, agent.id, { address, key: withKey ? key : undefined, taken })
    if (!live.current) return
    if (result.ok) {
      haptic('success')
      setPhase({ at: 'connected', name: result.name, tools: result.tools })
    } else {
      haptic('warning')
      setPhase({ at: 'problem', problem: result.problem })
    }
  }

  const checking = phase.at === 'checking'
  const problem = phase.at === 'problem' ? phase.problem : null
  const host = placeOf(normalizeAddress(address))
  const site = originOf(address) ? host : undefined

  if (phase.at === 'connected') {
    const label = appName(phase.name)
    const question = `What can you do with ${label}?`
    return (
      <Step id="connected">
        <Pair agent={agent} icon={phase.name} state="linked" />
        <Heading title={`${label} is connected`}>
          {phase.tools.length ? `Here’s what ${agent.name} can do with it now.` : `${agent.name} can use it from its next chat.`}
        </Heading>
        {phase.tools.length > 0 && <ToolList tools={phase.tools} className="mt-6" />}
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

  const [title, body] = words(agent.name, wantsKey ? (problem === 'wrong-key' ? 'wrong-key' : 'key') : problem)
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
        <Pair agent={agent} icon={<PlugArt />} state={broken ? 'broken' : 'linking'} />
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
          <p className="mt-1 text-center text-footnote text-ink-3">
            For <span className="text-ink-2">{host}</span> ·{' '}
            <button
              type="button"
              onClick={() => {
                setKey('')
                setPhase({ at: 'form' })
              }}
              className="relative font-medium text-accent hover:underline after:absolute after:-inset-x-1 after:-inset-y-3"
            >
              Change
            </button>
          </p>
        )}
      </form>
    </Step>
  )
}

/** What a step says, by what went wrong (or nothing yet). */
function words(name: string, problem: Problem | 'address' | null): [string, string] {
  switch (problem) {
    case 'key':
      return ['It wants a key', 'This server only lets in agents with one. Look for an access token or API key in its settings.']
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
function ToolList({ tools: list, className, all }: { tools: Tool[]; className?: string; all?: boolean }) {
  const [more, setMore] = useState(false)
  const shown = all || more ? list : list.slice(0, 4)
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
          ) : (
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
