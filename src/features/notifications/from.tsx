import { toast } from 'sonner'
import { androidDevice, thisDevice } from '@/features/native/words'
import { hermesOf } from '@/hermes/instance'
import { cn } from '@/lib/cn'
import { desktop } from '@/lib/desktop'
import { ios } from '@/lib/device'
import { native } from '@/lib/native'
import { useAgents, type Agent } from '@/state/agents'
import { useServers } from '@/state/connection'
import { useGroupSummaries } from '@/state/groups'
import { Buddy } from '@/ui/buddy'
import { ListGroup, ListRow } from '@/ui/list'
import { Sheet } from '@/ui/sheet'
import { Toggle } from '@/ui/toggle'
import { useHeard } from './heard'
import { setNotificationsFrom, useNotifications } from './notifications'

// Whom notifications are from. Two people may share a Murmur, each with a
// phone and agents of their own: on each, the other's can be left out.

/** What the choice is for: the device in hand, by its own name where it has one. */
const here = desktop
  ? desktop.platform === 'darwin' ? 'this Mac' : 'this computer'
  : ios
    ? `this ${/iPhone|iPod/.test(navigator.userAgent) ? 'iPhone' : 'iPad'}`
    : thisDevice(native?.platform === 'android' ? androidDevice(navigator.userAgent) : undefined)

/** Settings, under the switch: everyone, or the faces of whoever this device hears from. */
export function FromRow({ onOpen }: { onOpen: () => void }) {
  const { heard, everyone } = useHeard()
  const shown = heard.length > 5 ? heard.slice(0, 4) : heard
  return (
    <ListRow
      icon={<span />}
      title={<><span className="sr-only">Notifications </span>From</>}
      detail={everyone ? 'Everyone' : !heard.length && 'Nobody'}
      trailing={
        !everyone && heard.length > 0 && (
          <span className="flex flex-none items-center">
            <span className="sr-only">{heard.map((a) => a.name).join(', ')}</span>
            <span className="flex items-end gap-px" aria-hidden>
              {shown.map((a) => <Buddy key={a.id} hue={a.hue} size={22} seed={a.id} />)}
            </span>
            {shown.length < heard.length && (
              <span className="ms-1 text-caption font-medium text-ink-3 tabular-nums" aria-hidden>+{heard.length - shown.length}</span>
            )}
          </span>
        )
      }
      chevron
      onClick={onOpen}
    />
  )
}

/** Every agent with a switch: the ones left out keep quiet on this device. */
export function FromSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Notifications from">
      <Everyone />
    </Sheet>
  )
}

function Everyone() {
  const agents = useAgents().data ?? []
  const servers = useServers()
  const groups = useGroupSummaries().data ?? []
  const muted = useNotifications((s) => s.muted)
  const sections = (servers.length > 1 ? servers : [undefined])
    .map((server) => ({ server, its: agents.filter((a) => !server || hermesOf(a.id) === server.id) }))
    .filter(({ its }) => its.length)
  // (Said from the start, not once one has some on and some off: the switches would move under the finger.)
  const shared = groups.some(({ memberIds }) => agents.filter((a) => memberIds.includes(a.id)).length > 1)
  const change = async (agent: Agent, on: boolean) => {
    if (!(await setNotificationsFrom(agent.id, on))) toast.error('Couldn’t change that. Try again.', { id: 'notifications-from' })
  }
  return (
    <div className="space-y-6">
      {/* With several servers, each one's agents under its name, as in Settings › Agents. */}
      {sections.map(({ server, its }, i) => (
        <ListGroup
          key={server?.id ?? 'all'}
          title={server?.name}
          footer={i === sections.length - 1 && `Only on ${here}.${shared ? ' You’ll hear from a group while anyone in it is on.' : ''}`}
        >
          {its.map((agent) => (
            <ListRow
              key={agent.id}
              icon={
                <span className={cn('transition-opacity duration-200', muted[agent.id] && 'opacity-45')}>
                  <Buddy hue={agent.hue} size={28} seed={agent.id} />
                </span>
              }
              title={agent.name}
              trailing={<Toggle label={agent.name} checked={!muted[agent.id]} onChange={(on) => void change(agent, on)} />}
            />
          ))}
        </ListGroup>
      ))}
    </div>
  )
}
