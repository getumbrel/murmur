import { useCallback, useState, type CSSProperties } from 'react'
import { AnimatePresence, motion, useReducedMotion, type Variants } from 'motion/react'
import { Sheet } from '@/ui/sheet'
import { Grow } from '@/ui/grow'
import { ListGroup, ListRow } from '@/ui/list'
import { Skeleton } from '@/ui/skeleton'
import { cn } from '@/lib/cn'
import type { Agent } from '@/state/agents'
import { TelegramView, useTelegramTidy } from '@/features/telegram'
import { WhatsAppView, useWhatsAppTidy } from '@/features/whatsapp'
import { MatrixView, useMatrixFlow } from '@/features/matrix'
import { MessengerGlyph } from './messaging-glyph'
import { MESSENGER_NAMES, MESSENGERS, underway, useMessaging, type Messenger, type Standing } from './standing'

type Props = { agent: Agent; open: boolean; onOpenChange: (open: boolean) => void }
type Route = 'list' | Messenger

const ease = [0.16, 1, 0.3, 1] as const

/**
 * The apps you can text an agent from, together: each says where it stands,
 * and opens its own page in place, with a way back. Opening while a setup is
 * on its way (a code waiting to be scanned, an invite out) goes straight to it.
 */
export function MessagingSheet({ agent, open, onOpenChange }: Props) {
  const reduce = useReducedMotion()
  const all = useMessaging(agent.id)
  const [route, setRoute] = useState<Route>('list')
  const [dir, setDir] = useState(1)

  // Each time it opens: where a setup was left, or the list.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setDir(1)
      setRoute(underway(all) ?? 'list')
    }
  }

  // Leaving an app's page, back to the list or by closing, tidies what it left behind.
  useTelegramTidy(agent.id, open && route === 'telegram')
  useWhatsAppTidy(agent.id, open && route === 'whatsapp')
  const matrix = useMatrixFlow(agent, open && route === 'matrix')

  const go = (next: Route) => {
    setDir(next === 'list' ? -1 : 1)
    setRoute(next)
  }
  const close = () => onOpenChange(false)
  // Matrix's sign-in steps step back within Matrix first.
  const back =
    route === 'list'
      ? undefined
      : route === 'matrix' && matrix.back
        ? matrix.back
        : { label: 'Messaging', onBack: () => go('list') }

  // One step deeper slides in from the right, back from the left (a crossfade under reduced motion).
  const slide: Variants = {
    enter: (d: number) => ({ opacity: 0, x: reduce ? 0 : 16 * d }),
    center: { opacity: 1, x: 0, transition: { duration: reduce ? 0.15 : 0.3, ease } },
    exit: (d: number) => ({ opacity: 0, x: reduce ? 0 : -16 * d, transition: { duration: 0.14 } }),
  }
  // Each page opens at its top.
  const toTop = useCallback((el: HTMLElement | null) => {
    const body = el?.closest<HTMLElement>('[data-sheet-body]')
    if (body) body.scrollTop = 0
  }, [])

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={route === 'list' ? 'Messaging' : `${agent.name} on ${MESSENGER_NAMES[route]}`}
      back={back}
      className="hue-scope"
      style={{ '--hue': agent.hue } as CSSProperties}
      width={420}
    >
      <Grow>
        <AnimatePresence mode="wait" initial={false} custom={dir}>
          <motion.div
            key={route}
            ref={toTop}
            custom={dir}
            variants={slide}
            initial="enter"
            animate="center"
            exit="exit"
          >
            {route === 'list' && <List agent={agent} all={all} onOpen={go} />}
            {route === 'telegram' && <TelegramView agent={agent} onClose={close} />}
            {route === 'whatsapp' && <WhatsAppView agent={agent} onClose={close} />}
            {route === 'matrix' && <MatrixView agent={agent} flow={matrix} onClose={close} />}
          </motion.div>
        </AnimatePresence>
      </Grow>
    </Sheet>
  )
}

function List({
  agent,
  all,
  onOpen,
}: {
  agent: Agent
  all: Record<Messenger, Standing>
  onOpen: (m: Messenger) => void
}) {
  return (
    <div className="pb-1">
      <ListGroup footer={`Same ${agent.name}, same memory, wherever you text it.`}>
        {MESSENGERS.map((m) => (
          <Row key={m} messenger={m} standing={all[m]} onOpen={() => onOpen(m)} />
        ))}
      </ListGroup>
    </div>
  )
}

function Row({ messenger, standing: s, onOpen }: { messenger: Messenger; standing: Standing; onOpen: () => void }) {
  return (
    <ListRow
      icon={<MessengerGlyph messenger={messenger} size={28} />}
      title={MESSENGER_NAMES[messenger]}
      subtitle={
        s.pending ? (
          <Skeleton className="inline-block h-2.5 w-36 rounded-full align-middle" />
        ) : (
          <span className={cn(s.attention && 'text-accent')}>{s.line}</span>
        )
      }
      onClick={onOpen}
      trailing={s.live ? <span className="size-2 flex-none rounded-full bg-success" aria-label="On" /> : undefined}
      chevron
    />
  )
}
