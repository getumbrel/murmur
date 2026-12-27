import { toast } from 'sonner'
import { addToDraft, type DraftKey } from '@/features/chat/use-draft'
import { carries } from '@/state/carry'
import { createChat, send } from '@/state/chats'
import { createIn, type Project } from '@/state/projects'

// A blank chat's first message waits here while its chat is being made, along with any sent after it. Signing in again
// takes the page away (state/carry.ts): once it's back, the same blank chat starts with them again. If you went
// somewhere else meanwhile, the chat is made all the same, and is in the list.

type Message = { text: string; files: File[] }
type Start = {
  agent: string
  project?: Project
  opts: Parameters<typeof createChat>[1]
  /** The blank chat's address, and where it keeps what's typed into it. */
  at: string
  draft: DraftKey
  messages: Message[]
}

const starts = new Set<Start>()

/** What's being started. `add` another message; `over` once there's a chat to hold them, or there won't be. */
export function starting(start: Start) {
  starts.add(start)
  return { add: (message: Message) => void start.messages.push(message), over: () => void starts.delete(start) }
}

export const CANT_START = 'Can’t start a chat right now. Check that Hermes is running, then try again.'

/** The chat itself, in the project it was opened in. */
export const makeChat = ({ agent, project, opts }: Pick<Start, 'agent' | 'project' | 'opts'>) =>
  project ? createIn(project, agent, opts) : createChat(agent, opts)

/** Back, for the blank chat it was written in once that's on screen. */
let back: Start[] = []
let screen: { at: string; begin: (start: Start) => void } | undefined
/** How long that may take: its agent has to be there first. */
const SCREEN_MS = 8000

carries<Start>('starts', {
  take: () => [...starts],
  bring: (all) => {
    back = all
    pickUp()
    const left = back.filter((start) => start.at !== location.pathname)
    back = back.filter((start) => !left.includes(start))
    left.forEach((start) => void carryOn(start))
    setTimeout(() => {
      back.forEach((start) => void carryOn(start))
      back = []
    }, SCREEN_MS)
  },
})

function pickUp() {
  const mine = back.filter((start) => start.at === screen?.at)
  back = back.filter((start) => !mine.includes(start))
  for (const start of mine) screen!.begin(start)
}

/** The blank chat on screen, ready to begin: with what was written in it before you signed in, if anything was. */
export function onScreen(at: string, begin: (start: Start) => void) {
  const mine = { at, begin }
  screen = mine
  pickUp()
  return () => {
    if (screen === mine) screen = undefined
  }
}

async function carryOn(start: Start) {
  const { over } = starting(start)
  try {
    const id = await makeChat(start)
    for (const { text, files } of start.messages) void send(id, text, files)
  } catch {
    start.messages.forEach(({ text }) => addToDraft(start.draft, text))
    toast.error(CANT_START)
  } finally {
    over()
  }
}
