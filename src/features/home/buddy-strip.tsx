import * as Popover from '@radix-ui/react-popover'
import { Pencil, Trash2 } from 'lucide-react'
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from 'wouter'
import { useServerTags } from '@/features/connection/tag'
import { cn } from '@/lib/cn'
import { markPlace, savedHome, watchPosition } from '@/lib/restore'
import { useAgentStatus, useBusyAgents } from '@/state/status'
import { useHasNew } from '@/state/whats-new'
import { sectionOf } from '@/state/sections'
import type { Agent } from '@/state/agents'
import { Buddy } from '@/ui/buddy'
import { Skeleton } from '@/ui/skeleton'
import type { useAgentActions } from './actions'
import type { Home } from './selection'
import { useNearbyFace } from './nearby'
import { NewMenu } from './new-menu'
import { useAgentPositions, recentAgents } from './newest'
import { DRAG_TYPE, moveItem } from './roster'
import { RowMenu, useLongPress } from './row-menu'

const Face = memo(Buddy)

type Props = { home: Home; actions: ReturnType<typeof useAgentActions>; compact: boolean }

export function BuddyStrip({ home, actions, compact }: Props) {
  const list = useRef<HTMLUListElement>(null)
  const tag = useServerTags()
  const [path] = useLocation()
  const busy = useBusyAgents()
  const [more, setMore] = useState(false)
  const { agents, picked, solo, view } = home
  const pick = useRef(home.pick)
  useLayoutEffect(() => { pick.current = home.pick })
  const choose = useCallback((id: string) => pick.current(id), [])
  useAgentPositions(agents, busy)
  const order = useMemo(() => recentAgents(agents ?? [], busy), [agents, busy])
  const drag = useRef<{ x: number; y: number; left: number; moved?: boolean }>(undefined)
  useLayoutEffect(() => {
    const el = list.current
    if (!el || !agents) return
    const left = history.state?.homeLeft ?? savedHome()?.homeLeft
    if (Number.isFinite(left)) el.scrollLeft = left!
    const update = () => setMore(Math.abs(el.scrollLeft) + el.clientWidth < el.scrollWidth - 1)
    const wheel = (e: WheelEvent) => {
      if (!compact || e.ctrlKey || e.deltaX || !e.deltaY) return
      const before = el.scrollLeft
      el.scrollLeft += e.deltaY * (getComputedStyle(el).direction === 'rtl' ? -1 : 1)
      if (el.scrollLeft !== before) e.preventDefault()
    }
    const resize = new ResizeObserver(update)
    resize.observe(el)
    update()
    el.addEventListener('scroll', update)
    el.addEventListener('wheel', wheel, { passive: false })
    const stop = watchPosition(el, () => markPlace(path, { homeLeft: el.scrollLeft }))
    return () => {
      stop()
      resize.disconnect()
      el.removeEventListener('scroll', update)
      el.removeEventListener('wheel', wheel)
    }
  }, [path, compact, agents?.length])
  const at = order.findIndex(a => a.id === picked?.id)
  useLayoutEffect(() => {
    const el = list.current
    const tile = el?.querySelector('[aria-pressed="true"]')
    if (!el || !tile) return
    // A new message may have moved the chosen Buddy since we left.
    const row = el.getBoundingClientRect()
    const face = tile.getBoundingClientRect()
    const rtl = getComputedStyle(el).direction === 'rtl'
    const edge = compact ? 52 : 66
    const start = face.left - row.left - (rtl ? edge : 14)
    const end = face.right - row.right + (rtl ? 14 : edge)
    if (start < 0 || end > 0) el.scrollLeft += start < 0 ? start : end
  }, [at, picked?.id, compact, path])
  return (
    <div className="relative">
      <ul ref={list} aria-label="Agents" className={cn(
        'relative flex overflow-x-auto overscroll-x-contain pb-1 -mb-1 select-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
        compact ? 'gap-1.5 px-4 pt-4 -mt-1' : 'gap-2.5 ps-[14px] pe-[18px] pt-4',
      )}
        onKeyDown={e => {
          const buttons = [...e.currentTarget.querySelectorAll('button')]
          const step = getComputedStyle(e.currentTarget).direction === 'rtl' ? -1 : 1
          const at = buttons.indexOf(e.target as HTMLButtonElement)
          const next = { ArrowLeft: at - step, ArrowRight: at + step, Home: 0, End: buttons.length - 1 }[e.key]
          if (next == null || at < 0) return
          e.preventDefault()
          buttons[next]?.focus()
        }}
        onFocus={e => {
          if (e.target.matches(':focus-visible')) e.target.scrollIntoView({ block: 'nearest', inline: 'center' })
        }}
        onPointerDown={e => {
          drag.current = e.pointerType === 'mouse' && !e.button ? { x: e.clientX, y: e.clientY, left: e.currentTarget.scrollLeft } : undefined
        }}
        onPointerMove={e => {
          const start = drag.current
          if (!start || !e.buttons) return
          const dx = e.clientX - start.x
          if (!start.moved && Math.abs(dx) <= Math.max(3, Math.abs(e.clientY - start.y))) return
          start.moved = true
          e.currentTarget.setPointerCapture(e.pointerId)
          e.currentTarget.scrollLeft = start.left - dx
        }}
        onDragStartCapture={e => { if (drag.current?.moved) e.preventDefault() }}
        onClickCapture={e => {
          if (e.detail && drag.current?.moved) {
            e.preventDefault()
            e.stopPropagation()
          }
          drag.current = undefined
        }}
      >
        {!agents && (home.wantsCard ? [1] : [1, 2, 3, 4, 5]).map(i => (
          <li key={i} className={compact ? 'h-[62px] w-[46px] flex-none' : 'h-[74px] w-16 flex-none'}>
            <Skeleton className={cn('mx-auto rounded-full', compact ? 'size-10' : 'size-13')} />
            <Skeleton className="mx-auto mt-2 h-2 w-8 rounded-full" />
          </li>
        ))}
        {order.map(agent => (
          <li key={agent.id} className="relative flex-none">
            <Tile agent={agent} tag={tag(agent.id)} compact={compact}
              picked={agent.id === picked?.id} dim={!!picked && picked.id !== agent.id} solo={!!solo}
              choose={choose} edit={actions.edit} remove={actions.remove} sections={actions.sections}
              draggable={compact && view === 'agents' && !picked && !!actions.sections.sections.length} />
          </li>
        ))}
        {agents && <li className="flex-none"><NewMenu compact={compact} dim={!!picked && !solo} onNewAgent={actions.newAgent} onNewGroup={actions.newGroup} onNewProject={() => actions.newProject(picked)} /></li>}
      </ul>
      {more && <span aria-hidden className={cn('pointer-events-none absolute inset-y-0 end-0 z-10 rtl:rotate-180', compact ? 'w-10' : 'w-[56px]')}
        style={{ backgroundImage: 'linear-gradient(to right, transparent, color-mix(in srgb, var(--bg) 60%, transparent) 35%, var(--bg) 44px)' }} />}
    </div>
  )
}

type TileProps = Pick<Props['actions'], 'edit' | 'remove' | 'sections'> & {
  agent: Agent
  tag?: string
  compact: boolean
  draggable: boolean
  picked: boolean
  dim: boolean
  solo: boolean
  choose: (id: string) => void
}

const Tile = memo(function Tile({ agent, tag, compact, draggable, picked, dim, solo, choose, edit, remove, sections }: TileProps) {
  const { still, watch } = useNearbyFace()
  const [menu, setMenu] = useState(false)
  const press = useLongPress(() => setMenu(true))
  const status = useAgentStatus(agent.id)
  const waiting = status.state === 'waiting'
  const unread = useHasNew(agent) && !waiting
  const name = tag ? `${agent.name} · ${tag}` : agent.name
  const size = compact ? 40 : 52
  return (
    <Popover.Root open={menu} onOpenChange={setMenu} modal>
      <Popover.Anchor asChild>
        <button
          {...press}
          {...watch}
          data-pick={agent.id}
          aria-pressed={solo ? undefined : picked}
          title={name}
          draggable={draggable}
          onDragStart={e => {
            e.dataTransfer.setData(DRAG_TYPE, agent.id)
            e.dataTransfer.effectAllowed = 'move'
          }}
          onClick={e => {
            press.onClick(e)
            if (!e.defaultPrevented) choose(agent.id)
          }}
          style={{ width: compact ? 46 : 64 }}
          className={cn('pressable flex flex-col items-center rounded-lg transition-opacity duration-150 [-webkit-touch-callout:none]',
            dim && 'opacity-40')}
        >
          <span className="relative grid place-items-center" style={{ width: size, height: size }}>
            {picked && <span className="absolute -inset-4 rounded-full bg-[radial-gradient(closest-side,color-mix(in_oklab,var(--accent)_34%,transparent),color-mix(in_oklab,var(--accent)_12%,transparent)_60%,transparent)]" />}
            {waiting && <span className="absolute -inset-2.5 rounded-full bg-[radial-gradient(closest-side,color-mix(in_oklab,var(--warning)_38%,transparent),transparent)]" />}
            <Face still={still} size={size} hue={agent.hue} state={status.state} seed={agent.id} className="relative" />
            {unread && <span className="absolute top-0 end-0 size-3 rounded-full bg-accent ring-[2.5px] ring-bg" />}
          </span>
          <span className={cn('mt-1.5 w-full truncate text-center text-caption leading-4', unread || waiting || picked ? 'font-semibold text-ink' : 'text-ink-2')}>
            {agent.name}
          </span>
          {tag && <span className="w-full truncate text-caption text-ink-2">{tag}</span>}
          <span className="sr-only">{waiting ? ', needs you' : unread ? ', new messages' : status.activity}</span>
        </button>
      </Popover.Anchor>
      {menu && <RowMenu open name={name} roomy={!compact} close={() => setMenu(false)} items={[
        { label: 'Edit', icon: <Pencil size={18} />, onSelect: () => edit(agent) },
        moveItem(sections, agent.id, sectionOf(agent) ?? 'loose'),
        ...(!agent.isDefault ? [{ label: 'Delete', icon: <Trash2 size={18} />, danger: true, onSelect: () => remove(agent) }] : []),
      ]} />}
    </Popover.Root>
  )
})
