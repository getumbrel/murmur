import { toast } from 'sonner'
import { joinNames } from '@shared/groups.ts'

// What Hermes did or found while nobody was looking: plugins it updated by itself, or
// couldn't, and what didn't load when an agent started. It says each of them once, on
// the next message, as a notice that never goes, in words for a terminal with a command
// to type. Here each is one short line in plain words. What was updated goes by on its
// own. The rest stays until it's put away, and plugins that weren't updated share a line
// however many there are.

/** How the keys of those notices begin (agent/status_output.py). */
export const STARTUP = 'startup-warning.'

export type StartupNotice =
  /** Plugins that were updated. */
  | { updated: string[] }
  /** A plugin that wasn't, with its line for when it's the only one. */
  | { left: string; line: string }
  /** Anything else that's the matter. */
  | { title: string; description?: string }

const WHY: Record<string, (name: string) => string> = {
  'needs your review': (name) => `${name} needs your OK in Hermes`,
  'needs a newer Hermes': (name) => `${name} needs a newer Hermes`,
  'could not be applied': (name) => name,
}

/** What a notice says (hermes_cli/plugins_cadence.py, agent_init_*.py), or nothing when there's nothing in it for a person. */
export function readStartupNotice(text: string): StartupNotice | undefined {
  const updated = /^✓ Plugins updated automatically: (.+?)\. Turn this off/.exec(text)
  // Each name is followed by the versions it went between.
  if (updated) return { updated: updated[1].replace(/ \([^()]* → [^()]*\)/g, '').split(', ') }
  const left = /^Plugin update for (.+?) (needs your review|needs a newer Hermes|could not be applied)/.exec(text)
  if (left) return { left: left[1], line: WHY[left[2]](left[1]) }
  const broken = /^⚠ (Memory provider|Plugin) '(.+?)' /.exec(text)
  if (broken)
    return {
      title: `${broken[2]} isn’t working`,
      description: broken[1] === 'Plugin' ? 'It’s missing something it needs' : 'Your agent still has its own memory',
    }
  // What Hermes put right by itself, and the offer of a setting to type.
  if (text.startsWith('✓') || text.includes('codex_responses_native')) return
  // What happened comes first, then what to type about it.
  return { title: text.replace(/^⚠\s*/, '').split(/(?<=[.!?])\s/)[0] }
}

const PLUGINS = 'hermes-notice:plugins'
const STAYS = { duration: Infinity, closeButton: true }

/** The plugins that weren't updated, until that's put away. */
const left = new Map<string, string>()

/** Shows it, and says whether there was anything to show. */
export function showStartupNotice(text: string, id: string) {
  const said = readStartupNotice(text)
  if (!said) return false
  if ('title' in said) {
    toast.warning(said.title, { id, description: said.description, className: 'startup-notice', ...STAYS })
    return true
  }
  if ('left' in said) left.set(said.left, said.line)
  else for (const name of said.updated) left.delete(name)
  const names = [...left.keys()]
  if (names.length) {
    toast.info(names.length > 1 ? `${names.length} plugins not updated` : 'Plugin not updated', {
      id: PLUGINS,
      description: names.length > 1 ? joinNames(names) : left.get(names[0]),
      onDismiss: () => left.clear(),
      ...STAYS,
    })
  } else if ('updated' in said) {
    const { updated } = said
    toast.success(updated.length > 1 ? `${updated.length} plugins updated` : 'Plugin updated', {
      id: PLUGINS,
      description: joinNames(updated),
      duration: undefined,
      closeButton: false,
    })
  }
  return true
}
