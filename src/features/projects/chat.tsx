import { motion } from 'motion/react'
import { ChevronRight } from 'lucide-react'
import { useDesk, useProjectChats, type Project } from '@/state/projects'
import type { Agent } from '@/state/agents'
import { ProjectTile, type Peek } from './tile'

// A project's chat, where it differs from any other: what heads one the agent
// started itself, and a blank one.

/** What heads a chat the agent started: which chat it's from, and what it set out to do. */
export function Started({ project, by, from, brief, onOpen }: { project?: Project; by: Agent; from: string; brief: string; onOpen: () => void }) {
  const chats = useProjectChats(project)
  const main = useDesk(project).data?.main?.chat === from
  const name = main ? project?.name : chats?.find((c) => c.id === from)?.title
  return (
    <div className="pb-5">
      <div className="flex justify-center pb-4">
        <button
          type="button"
          onClick={onOpen}
          className="pressable relative flex max-w-full items-center gap-1.5 rounded-full text-caption text-ink-3 transition-colors after:absolute after:-inset-x-3 after:-inset-y-3.5 hover:text-ink-2"
        >
          <span className="min-w-0 truncate">{by.name} started this from <span className="font-semibold">{name ?? 'another chat'}</span></span>
          <ChevronRight size={12} strokeWidth={2.25} className="-ml-1 flex-none rtl:rotate-180" aria-hidden />
        </button>
      </div>
      <p dir="auto" className="rounded-[18px] bg-fill-1 px-4 py-3 text-subhead text-pretty whitespace-pre-line text-ink-2">{brief}</p>
    </div>
  )
}

/** How much of what's known a blank chat shows: a few short things, as many as sit well. */
const SHOWN = 5
const SHORT = 44

/** A new chat in a project: whose it is, and that there's nothing to explain again. */
export function NewHere({ project, agent, face }: { project: Project; agent: Agent; face: Peek[] }) {
  const know = useDesk(project).data?.notes.know ?? []
  const chips = know.filter((n) => n.length <= SHORT).slice(-SHOWN)
  return (
    <div className="-mt-6 -mb-10 flex h-0 w-full flex-auto flex-col items-center overflow-y-auto px-4 pt-6 text-center before:mt-auto after:mb-auto after:h-20 after:content-[''] [&>*]:flex-none">
      <motion.div
        className="relative"
        initial={{ opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ type: 'spring', duration: 0.6, bounce: 0.2 }}
      >
        <span aria-hidden className="pointer-events-none absolute -inset-10 rounded-full bg-[radial-gradient(closest-side,var(--accent-soft),transparent)]" />
        <ProjectTile look={project} size={116} peeks={face} className="relative" />
      </motion.div>
      <h2 className="mt-6 max-w-full animate-rise text-title font-semibold tracking-[-0.02em] text-balance break-words [animation-delay:80ms]">What’s next for {project.name}?</h2>
      {chips.length > 0 && (
        <>
          <p className="mt-1 animate-rise text-subhead text-ink-2 [animation-delay:130ms]">{agent.name} already knows</p>
          <ul className="mt-5 flex max-w-80 flex-wrap justify-center gap-1.5">
            {chips.map((c, i) => (
              <li key={c} dir="auto" style={{ animationDelay: `${200 + i * 50}ms` }} className="animate-rise rounded-full bg-fill-1 px-3 py-1.5 text-footnote text-ink-2 ring-[0.5px] ring-line ring-inset">{c}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
