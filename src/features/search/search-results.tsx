import { useServerTag } from '@/features/connection/tag'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent } from 'react'
import { onlineManager } from '@tanstack/react-query'
import { Link } from 'wouter'
import { CloudOff, Search, SearchX } from 'lucide-react'
import { Button } from '@/ui/button'
import { Orb } from '@/ui/orb'
import { Skeleton } from '@/ui/skeleton'
import { cn } from '@/lib/cn'
import { shortTime } from '@/features/home/time'
import { MIN_QUERY, type ChatSearch, type SearchResult } from '@/state/search'
import { seek } from '@/state/seek'
import { useAgents } from '@/state/agents'
import { useAway, type Away } from '@/state/reach'
import { useAwayWords } from '@/features/connection/away-words'
import { searchAwayWords, useChatsByName } from './by-name'
import { findMade, useEveryMade, type Thing } from '@/state/made'
import { Tile, keyOf as thingKey } from '@/features/made/tile'
import { useThingViewer } from '@/features/made/viewer'

// What a search found: what the agents made that was asked for in those words,
// then one row per chat, newest first. The orb says whose chat it is, the
// words you searched for glow in that agent's colour.
//
// When the search can't be asked (this device is offline, or Murmur or Hermes
// is out of reach), it says so in the words the rest of the app uses for it,
// never "No results": nothing was looked through. The chats this device has
// already listed are still found by name (by-name.ts).

export type Density = 'roomy' | 'compact'

export const resultHref = (r: SearchResult) => `/chat/${r.agent.id}/${r.chatId}`
const keyOf = (r: SearchResult) => `${r.agent.id}/${r.chatId}`

type Props = {
  search: ChatSearch
  /** What's in the field right now (the search itself is debounced). */
  text: string
  density: Density
  /** Keyboard-highlighted row. */
  activeIndex?: number
  /** The chat that's open, on wide screens. */
  selectedChatId?: string
  onOpen?: (r: SearchResult) => void
  className?: string
}

/**
 * The chats a search has to show, for the list and for the keys that walk it: what was found, or, while
 * the search can't be asked, the chats on this device whose name matches what's typed.
 */
export function useFound(search: ChatSearch, text: string) {
  const typed = text.trim()
  const away = useAway()
  // Known the moment the connection goes: the search isn't even sent then, so it never gets to fail.
  const online = useSyncExternalStore(
    (notify) => onlineManager.subscribe(notify),
    () => onlineManager.isOnline(),
  )
  const out: Away | undefined = online ? away : 'offline'
  // Keep matches already on screen if the connection drops, never a previous search's placeholders.
  const matches = typed === search.query && !search.previous && search.results.length > 0
  const down = typed.length >= MIN_QUERY && (search.failed || (!!out && !matches))
  const named = useChatsByName(typed, down)
  const results = typed.length < MIN_QUERY ? [] : down ? named : search.results
  return { results, down, out, query: down ? typed : search.query }
}

export function SearchResults({ search, text, density, activeIndex = -1, selectedChatId, onOpen, className }: Props) {
  const roomy = density === 'roomy'
  const typed = text.trim()
  const made = useFoundMade(search.query)
  const found = useFound(search, text)
  const [reach] = useAwayWords(found.out) ?? ['Can’t search right now']
  // Reach is back: ask again, without being told to.
  const was = useRef(found.out)
  const { failed, retry } = search
  useEffect(() => {
    if (was.current && !found.out && failed) retry()
    was.current = found.out
  }, [found.out, failed, retry])

  if (typed.length < MIN_QUERY) {
    return roomy ? (
      <Hint key="hint" icon={<Search size={22} strokeWidth={1.85} />} title="Search your chats" body="Find anything you or your agents have said." />
    ) : (
      <p key="hint" className="animate-fade px-4 pt-3 text-footnote text-ink-3">Type to search every chat.</p>
    )
  }

  if (found.down) {
    const words = searchAwayWords(found.out, typed, found.results.length)
    // Asked again by itself when reach returns; when nothing is known to be away, that's for you to say.
    const again = !found.out && (
      <Button variant="secondary" size="sm" className="mt-3" onClick={search.retry}>
        Try again
      </Button>
    )
    if (!found.results.length) {
      return roomy ? (
        <Hint key="away" icon={<CloudOff size={22} strokeWidth={1.85} />} title={reach} body={words}>
          {again}
        </Hint>
      ) : (
        <div key="away" className="animate-fade px-4 pt-3 text-footnote text-ink-3">
          <p className="font-medium text-ink-2">{reach}</p>
          <p className="mt-0.5">{words}</p>
          {again}
        </div>
      )
    }
    return (
      <div className={className}>
        <div role="status" className={cn('animate-fade', roomy ? 'px-5 pb-5' : 'px-4 pt-3 pb-3')}>
          <p className={cn('font-semibold tracking-[-0.01em]', roomy ? 'text-subhead' : 'text-footnote')}>{reach}</p>
          <p className={cn('mt-0.5 text-pretty text-ink-2', roomy ? 'text-footnote' : 'text-caption')}>{words}</p>
          {again}
        </div>
        <Results results={found.results} query={found.query} density={density} activeIndex={activeIndex} selectedChatId={selectedChatId} onOpen={onOpen} />
      </div>
    )
  }

  if (!search.results.length && !made.length) {
    if (search.searching) return <ResultsSkeleton density={density} />
    return roomy ? (
      <Hint key={`none-${search.query}`} icon={<SearchX size={22} strokeWidth={1.85} />} title="No results" body={`Nothing in your chats matches “${search.query}”.`} />
    ) : (
      <p key={`none-${search.query}`} className="animate-fade px-4 pt-3 text-footnote text-ink-3">
        Nothing matches “{search.query}”.
      </p>
    )
  }

  return (
    <div className={className}>
      {made.length > 0 && <FoundMade things={made} density={density} />}
      {!search.results.length ? (
        search.searching && <ResultsSkeleton density={density} />
      ) : (
        <Results results={search.results} query={search.query} density={density} activeIndex={activeIndex} selectedChatId={selectedChatId} onOpen={onOpen} />
      )}
    </div>
  )
}

/** The chats, one row each, under how many there are. */
function Results({
  results,
  query,
  density,
  activeIndex,
  selectedChatId,
  onOpen,
}: Pick<Props, 'density' | 'selectedChatId' | 'onOpen'> & { results: SearchResult[]; query: string; activeIndex: number }) {
  const roomy = density === 'roomy'
  const list = useId()
  // The phone field and the sidebar field can briefly coexist during navigation.
  // Only the one showing these options owns them. Leave other search fields alone.
  useLayoutEffect(() => {
    const field = document.querySelector<HTMLInputElement>(`input[data-chat-search="${density}"]`)
    if (!field) return
    field.setAttribute('role', 'combobox')
    field.setAttribute('aria-expanded', 'true')
    field.setAttribute('aria-autocomplete', 'list')
    field.setAttribute('aria-controls', list)
    if (activeIndex >= 0) field.setAttribute('aria-activedescendant', `${list}-${activeIndex}`)
    return () => {
      for (const name of ['role', 'aria-expanded', 'aria-autocomplete', 'aria-controls', 'aria-activedescendant']) {
        field.removeAttribute(name)
      }
    }
  }, [density, list, activeIndex])
  return (
    <>
      {roomy && (
        <h2 className="px-5 pb-1.5 text-footnote font-semibold text-ink-2">
          {results.length === 1 ? '1 chat' : `${results.length} chats`}
        </h2>
      )}
      <ul id={list} className={cn(!roomy && 'space-y-px px-2')} role="listbox" aria-label="Search results">
        {results.map((r, i) => (
          <li key={keyOf(r)} className="animate-fade" role="none">
            <ResultRow
              id={`${list}-${i}`}
              result={r}
              query={query}
              density={density}
              active={i === activeIndex}
              selected={r.chatId === selectedChatId}
              last={i === results.length - 1}
              onOpen={onOpen}
            />
          </li>
        ))}
      </ul>
    </>
  )
}

// ── What the agents made ────────────────────────────────────────────────────

/** What every agent made that was asked for in `query`'s words (or is called them), newest first. */
function useFoundMade(query: string) {
  const agents = useAgents().data ?? []
  const { things } = useEveryMade(agents, query.length >= MIN_QUERY)
  return useMemo(() => findMade(things, query), [things, query])
}

/** A row of them above the chats: their faces, each opening as it would on its agent's page. */
function FoundMade({ things, density }: { things: Thing[]; density: Density }) {
  const roomy = density === 'roomy'
  const agents = useAgents().data
  const root = useRef<HTMLElement>(null)
  const viewer = useThingViewer(things, root)
  const hue = (id: string) => agents?.find((a) => a.id === id)?.hue
  const one = new Set(things.map((t) => t.agentId)).size === 1
  const name = one ? agents?.find((a) => a.id === things[0].agentId)?.name : undefined
  const heading = name ? `Made by ${name}` : 'Made by your agents'
  return (
    <section ref={root} aria-label={heading} className={cn('animate-fade', roomy ? 'pb-5' : 'pb-3')}>
      <h2
        className={cn(
          roomy
            ? 'px-5 pb-2 text-footnote font-semibold text-ink-2'
            : 'px-4 pb-1.5 text-caption font-semibold text-ink-2',
        )}
      >
        {heading}
      </h2>
      {roomy ? (
        // A shelf you swipe along, as many as there are.
        <ul className="no-scrollbar flex snap-x snap-mandatory scroll-px-5 gap-2 overflow-x-auto px-5">
          {things.map((thing) => (
            <li key={thingKey(thing)} className="w-26 flex-none snap-start">
              <Tile thing={thing} onOpen={viewer.show} hue={hue(thing.agentId)} />
            </li>
          ))}
        </ul>
      ) : (
        // The sidebar's narrow: two rows of faces, their names on hover and to a screen reader.
        <ul className="grid grid-cols-4 gap-1.5 px-2">
          {things.slice(0, 8).map((thing) => (
            <li key={thingKey(thing)} className="min-w-0" title={thing.label}>
              <Tile thing={thing} onOpen={viewer.show} hue={hue(thing.agentId)} named={false} />
            </li>
          ))}
        </ul>
      )}
      {viewer.view}
    </section>
  )
}

function ResultRow({
  id,
  result: r,
  query,
  density,
  active,
  selected,
  last,
  onOpen,
}: {
  id: string
  result: SearchResult
  query: string
  density: Density
  active?: boolean
  selected?: boolean
  last?: boolean
  onOpen?: (r: SearchResult) => void
}) {
  const roomy = density === 'roomy'
  // Its server, where another agent goes by the same name.
  const tag = useServerTag(r.agent.id)
  const ref = useRef<HTMLAnchorElement>(null)
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [active])

  return (
    <div className="hue-scope" style={{ '--hue': r.agent.hue } as CSSProperties}>
      <Link
        ref={ref}
        id={id}
        role="option"
        aria-selected={active}
        tabIndex={-1}
        href={resultHref(r)}
        onClick={() => {
          seek(r)
          onOpen?.(r)
        }}
        data-active={active || undefined}
        aria-current={selected ? 'page' : undefined}
        className={cn(
          'flex w-full items-start text-start transition-colors duration-150',
          roomy
            ? 'gap-3.5 ps-3 hover:bg-fill-1 active:bg-fill-2 data-active:bg-fill-2'
            : 'gap-3 rounded-lg px-2.5 py-2 hover:bg-fill-1 active:bg-fill-2 data-active:bg-fill-2',
          selected && 'bg-accent-soft hover:bg-accent-soft',
        )}
      >
        {/* Named only where the row doesn't print the name (the sidebar's), so it's never read twice. */}
        <Orb
          hue={r.agent.hue}
          size={roomy ? 44 : 32}
          seed={r.agent.id}
          label={roomy ? undefined : r.agent.name}
          className={cn(roomy ? 'mt-3' : 'mt-0.5')}
        />
        <span className={cn('min-w-0 flex-1', roomy && 'py-2.5 pe-5', roomy && !last && 'hairline-b')}>
          <span className="flex items-baseline gap-2">
            <span
              title={r.title}
              className={cn('min-w-0 flex-1 truncate font-semibold tracking-[-0.015em]', roomy ? 'text-body' : 'text-subhead')}
            >
              <Marked text={r.title} query={query} />
            </span>
            {/* Whose chat it is, in words (two agents can share a colour). A long name gives way; the time never
                does. Keep the server visible even when there's no snippet. */}
            <span className={cn('flex max-w-[50%] min-w-0 flex-none items-baseline text-ink-3', roomy ? 'text-footnote' : 'text-caption')}>
              {roomy && !tag && <span className="truncate font-medium text-ink-2">{r.agent.name}</span>}
              <span className="flex-none whitespace-nowrap tabular-nums">{roomy && !tag ? `\u00a0·\u00a0${shortTime(r.at)}` : shortTime(r.at)}</span>
            </span>
          </span>
          {tag && (
            <span className="flex items-baseline gap-1 text-caption font-medium text-ink-2">
              {roomy && <span className="truncate text-footnote">{r.agent.name}</span>}
              <span className={cn('[overflow-wrap:anywhere]', roomy && 'max-w-[60%] flex-none')}>{tag}</span>
            </span>
          )}
          <Snippet result={r} named={roomy} className={cn('text-ink-2', roomy ? 'mt-0.5 text-subhead leading-5' : 'text-footnote leading-[1.05rem]')} />
        </span>
      </Link>
    </div>
  )
}

const markClass = 'rounded-[4px] bg-accent-soft px-[2px] font-semibold text-accent-text [box-decoration-break:clone]'

function Snippet({ result: r, named, className }: { result: SearchResult; named?: boolean; className?: string }) {
  if (!r.snippet.length) return null
  const speaker = r.from === 'you' ? 'You' : r.from === 'agent' && !named ? r.agent.name : null
  return (
    <span className={cn('line-clamp-2 break-words', className)}>
      {/* When the agent is named above, only your own words need a speaker. */}
      {speaker && <span className="font-medium text-ink">{speaker}: </span>}
      {r.snippet.map((part, i) =>
        part.match ? (
          <mark key={i} className={markClass}>
            {part.text}
          </mark>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </span>
  )
}

/** `text` with the first place `query` appears lit up. */
function Marked({ text, query }: { text: string; query: string }) {
  const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1
  if (at < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, at)}
      <mark className={cn(markClass, 'px-0')}>{text.slice(at, at + query.length)}</mark>
      {text.slice(at + query.length)}
    </>
  )
}

function Hint({ icon, title, body, children }: { icon: React.ReactNode; title: string; body: string; children?: React.ReactNode }) {
  return (
    <div className="flex animate-rise flex-col items-center px-10 pt-20 text-center">
      <span className="grid size-13 place-items-center rounded-full bg-fill-2 text-ink-2">{icon}</span>
      <p className="mt-4 text-body font-semibold tracking-[-0.015em] text-balance">{title}</p>
      <p className="mt-1 max-w-72 text-balance text-subhead text-ink-2">{body}</p>
      {children}
    </div>
  )
}

function ResultsSkeleton({ density }: { density: Density }) {
  const roomy = density === 'roomy'
  return (
    <ul aria-busy="true" aria-label="Searching" className={cn('animate-fade [animation-delay:150ms]', !roomy && 'px-2')}>
      {[0.7, 0.5, 0.62].map((w, i) => (
        <li key={i} className={cn('flex items-start', roomy ? 'gap-3.5 py-3 pr-5 pl-3' : 'gap-3 px-2.5 py-2')}>
          <Skeleton className={cn('flex-none rounded-full', roomy ? 'size-11' : 'size-8')} />
          <span className="flex-1 space-y-2 pt-1">
            <Skeleton className="h-3 rounded-full" style={{ width: `${w * 70}%` }} />
            <Skeleton className="h-2.5 rounded-full opacity-60" style={{ width: `${Math.min(100, w * 100 + 20)}%` }} />
          </span>
        </li>
      ))}
    </ul>
  )
}

/** Up/Down move through results, Enter opens one; for the search field. */
export function useResultKeys(results: SearchResult[], open: (r: SearchResult) => void) {
  const [active, setActive] = useState(-1)
  const sig = results.map(keyOf).join('|')
  const [lastSig, setLastSig] = useState(sig)
  if (sig !== lastSig) {
    setLastSig(sig)
    setActive(-1)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!results.length || e.nativeEvent.isComposing) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((a) => Math.min(results.length - 1, a + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => Math.max(0, a - 1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const r = results[Math.max(0, active)]
      seek(r)
      open(r)
    }
  }
  return { active, onKeyDown }
}
