import { useEffect, useRef, useState, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { Archive } from 'lucide-react'
import { motion } from 'motion/react'
import { ChatMenu, useChatMenu } from '@/features/chat-screen/chat-menu'
import { PlusMenu, usePlusMenu } from '@/features/chat/plus-menu'
import { Lightbox } from '@/features/media/lightbox'
import { MemoryCard } from '@/features/memory/memory-sheet'
import { RoutineItem } from '@/features/routines/routine-item'
import { Stack } from '@/features/settings/stack'
import type { Routine } from '@/state/routines'
import { Sheet } from '@/ui/sheet'
import { useSwipe } from '@/ui/swipe'
import '../styles.css'

const did: string[] = []
Object.assign(window, { did })
const says = (what: string) => () => void did.push(what)
const none = () => {}
const later = async () => {}

function Add() {
  const menu = usePlusMenu()
  const box = useRef<HTMLDivElement>(null)
  const plus = useRef<HTMLButtonElement>(null)
  useEffect(() => menu.show(false), [menu.show])
  useEffect(() => (menu.open ? says('closed') : undefined), [menu.open])
  return (
    <div ref={box} className="fixed inset-x-4 bottom-4">
      <button ref={plus}>Add</button>
      <PlusMenu state={menu} id="add" capsule={box} trigger={plus} items={[{ key: 'photos', label: 'Photos', icon: null, onSelect: none }]} />
    </div>
  )
}

function Chat() {
  const menu = useChatMenu({ text: () => undefined })
  const name = useRef<HTMLButtonElement>(null)
  useEffect(() => menu.open(name.current), [menu.open])
  useEffect(() => (menu.anchor ? says('closed') : undefined), [menu.anchor])
  return (
    <>
      <button ref={name}>Wren</button>
      <ChatMenu menu={menu} />
    </>
  )
}

function Row() {
  const { row, drag } = useSwipe<HTMLLIElement>({
    trailing: { label: 'Archive', icon: Archive, run: says('archived'), tone: 'warning', removes: true },
    revealed: null,
    onReveal: (side) => side && did.push('opened'),
  })
  return (
    <li ref={row}>
      <motion.div {...drag} className="h-16">A chat</motion.div>
    </li>
  )
}

const pictures = ['red', 'blue'].map((color) => ({
  src: `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="300" height="200" fill="${color}"/></svg>`,
}))
function Photo() {
  const [small, setSmall] = useState<HTMLImageElement | null>(null)
  return (
    <>
      <img ref={setSmall} src={pictures[0].src} width={90} alt="" />
      {small && <Lightbox src={pictures[0].src} origin={small} album={pictures} openIn={(at) => (at ? void did.push('turned') : undefined)} onClose={says('closed')} />}
    </>
  )
}

const routine: Routine = {
  id: 'r', agentId: 'moss', name: 'Morning watering', prompt: '', enabled: true, done: false, when: null, scheduleText: 'Every day',
  deliver: 'local', ownWords: true, createdAt: 0, noted: true, findings: [], findingsRead: 0,
}

/** Each by itself, at an address of its own. */
const pieces: Record<string, ComponentType> = {
  add: Add,
  chat: Chat,
  settings: () => <Stack top="voice" root="Settings" render={() => 'Voice'} onBack={says('back')} />,
  memory: () => (
    <MemoryCard
      agentId="moss" memory={{ id: 'm', kind: 'you', text: 'Likes short answers.', clipped: false }} editing={false} revealed={false} exitDelay={0}
      onEdit={none} onCancel={none} onSave={later} onReveal={(on) => on && did.push('opened')} onForget={says('forgotten')}
    />
  ),
  routine: () => (
    <RoutineItem routine={routine} revealed={false} onReveal={(on) => on && did.push('opened')} onOpen={none} onToggle={none} onRunNow={none} onDelete={none} />
  ),
  row: Row,
  sheet: () => <Sheet open onOpenChange={says('closed')} title="A sheet" children={<p className="h-90">Its words</p>} />,
  photo: Photo,
}
const Piece = pieces[location.pathname.slice(1)]
createRoot(document.getElementById('root')!).render(<Piece />)
