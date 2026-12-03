// An agent's skills: how it does things, each a short write-up Hermes keeps
// as a SKILL.md in the agent's own skills folder. Some came with Hermes
// (bundled); the rest the agent wrote down itself, as it learned how you like
// something done. Everything here is for one agent: each keeps its own.
//
// Hermes addresses a skill by its name ("weekly-groceries"), which never
// changes, so unlike memories there's nothing to look up before a write.

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/hermes/rest'
import { CATEGORIES, skillTitle } from './skill-names'

export { skillTitle }

export type Skill = {
  /** Hermes's name for it, lowercase with hyphens: "weekly-groceries". */
  name: string
  /** One line on when it's used: Hermes keeps these to 60 characters. */
  description: string
  category: string | null
  enabled: boolean
  /** How many times the agent has looked it up. */
  usage: number
  /** bundled: came with Hermes. agent: the agent wrote it (or someone did, by hand). hub/external: installed from elsewhere. */
  provenance: 'bundled' | 'agent' | 'hub' | 'external'
}

/** What a skill says, split the way it's shown: when it's used, and how. */
export type SkillText = { description: string; body: string }

/** Hermes's limit for a description, so the agent's index of its skills shows all of it. */
export const DESCRIPTION_LIMIT = 60

const q = (profile: string) => `?profile=${encodeURIComponent(profile)}`

export const skillsKey = (agentId: string) => ['skills', agentId] as const
const contentKey = (agentId: string, name: string) => ['skill', agentId, name] as const

/** `watch` re-reads every few seconds, e.g. while the agent writes down something it was taught. */
/** Every skill an agent has, switched on or not. */
export async function readSkills(agentId: string) {
  const list = await api.get<Skill[]>(`/api/skills${q(agentId)}`)
  return list.map((s) => ({ ...s, description: s.description ?? '', usage: s.usage ?? 0 }))
}

export function useSkills(agentId: string, { enabled = true, watch = false } = {}) {
  return useQuery({
    queryKey: skillsKey(agentId),
    queryFn: () => readSkills(agentId),
    enabled,
    staleTime: 30_000,
    refetchInterval: watch ? 4_000 : false,
  })
}

/** Learned with you: everything the agent wrote itself. */
export const isLearned = (skill: Skill) => skill.provenance === 'agent'

/** The whole of one skill, split into when it's used and how. */
export function useSkillText(agentId: string, name: string | undefined) {
  return useQuery({
    queryKey: contentKey(agentId, name ?? ''),
    enabled: !!name,
    queryFn: async () => {
      const res = await api.get<{ content: string }>(
        `/api/skills/content${q(agentId)}&name=${encodeURIComponent(name!)}`,
      )
      return res.content
    },
    select: readSkill,
    staleTime: 30_000,
  })
}

// ── SKILL.md ────────────────────────────────────────────────────────────────

const FRONT = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/

/** A SKILL.md's frontmatter (as written) and the instructions after it. */
export function splitSkill(content: string): { front: string; body: string } | null {
  const text = content.replace(/^﻿/, '')
  const match = text.match(FRONT)
  if (!match) return null
  return { front: match[1], body: text.slice(match[0].length) }
}

/** The description in a frontmatter, unquoted: enough YAML for what Hermes and its agents write. */
export function descriptionOf(front: string) {
  const lines = front.split(/\r?\n/)
  const at = lines.findIndex((l) => /^description\s*:/.test(l))
  if (at < 0) return ''
  const first = lines[at].replace(/^description\s*:\s*/, '')
  const rest = continuation(lines, at).map((l) => l.trim())
  // A block (`>` or `|`) or a plain value carried over lines: folded with spaces.
  const raw = (/^[>|][-+]?$/.test(first) ? rest : [first, ...rest]).join(' ').trim()
  if (raw.startsWith('"')) {
    try {
      return JSON.parse(raw) as string
    } catch {
      return raw.slice(1, -1)
    }
  }
  if (raw.startsWith("'")) return raw.slice(1, -1).replace(/''/g, "'")
  return raw
}

/** The lines after a key that still belong to its value: indented, or blank before more indented ones. */
function continuation(lines: string[], at: number) {
  let end = at + 1
  while (end < lines.length && (/^\s+\S/.test(lines[end]) || (lines[end].trim() === '' && /^\s+\S/.test(lines[end + 1] ?? ''))))
    end++
  return lines.slice(at + 1, end)
}

/** A frontmatter with its description replaced, everything else kept as it was. */
export function withDescription(front: string, description: string) {
  const lines = front.split(/\r?\n/)
  // JSON's quoting is YAML's double-quoted string: colons, quotes and "#" stay safe.
  const line = `description: ${JSON.stringify(description)}`
  const at = lines.findIndex((l) => /^description\s*:/.test(l))
  if (at < 0) {
    const name = lines.findIndex((l) => /^name\s*:/.test(l))
    lines.splice(name + 1, 0, line)
    return lines.join('\n')
  }
  lines.splice(at, 1 + continuation(lines, at).length, line)
  return lines.join('\n')
}

export function readSkill(content: string): SkillText & { front: string; content: string } {
  const parts = splitSkill(content)
  if (!parts) return { front: '', description: '', body: content.trim(), content }
  return { front: parts.front, description: descriptionOf(parts.front), body: parts.body.trim(), content }
}

/** The SKILL.md to save: the old one with a new description and instructions. */
export function writeSkill(content: string, next: SkillText) {
  const parts = splitSkill(content)
  if (!parts) throw new Error('That skill isn’t written the way Hermes expects.')
  const before = readSkill(content)
  const front = next.description.trim() === before.description ? parts.front : withDescription(parts.front, next.description.trim())
  // Untouched instructions stay byte for byte as they were.
  const body = next.body.trim() === before.body ? parts.body : `\n${next.body.trim()}\n`
  return `---\n${front}\n---\n${body}`
}

// ── Changes ─────────────────────────────────────────────────────────────────

/** Rewrites a skill with a new description and steps; what's saved. The agent uses it from its next chat. */
export async function editSkill(agentId: string, name: string, next: SkillText) {
  if (!next.body.trim()) throw new Error('A skill needs its steps.')
  // Read fresh, so a change the agent made meanwhile to anything else in it stays.
  const { content } = await api.get<{ content: string }>(`/api/skills/content${q(agentId)}&name=${encodeURIComponent(name)}`)
  const written = writeSkill(content, next)
  await api.put('/api/skills/content', { name, content: written, profile: agentId })
  return written
}

/** Forgets a skill the agent learned. Hermes moves it to an archive rather than deleting it. */
export const forgetSkill = (agentId: string, name: string) =>
  api.delete('/api/learning/node', { id: name, profile: agentId })

/** Switches a skill off (or on again) for this agent only. */
export const setSkillEnabled = (agentId: string, name: string, enabled: boolean) =>
  api.put('/api/skills/toggle', { name, enabled, profile: agentId })

export function useSkillActions(agentId: string) {
  const qc = useQueryClient()
  const key = skillsKey(agentId)
  const refresh = () => qc.invalidateQueries({ queryKey: key })
  const patch = (name: string, next: Partial<Skill> | null) =>
    qc.setQueryData<Skill[]>(key, (list) =>
      list?.flatMap((s) => (s.name === name ? (next ? [{ ...s, ...next }] : []) : [s])),
    )

  return {
    edit: async (skill: Skill, next: SkillText) => {
      const written = await editSkill(agentId, skill.name, next)
      qc.setQueryData(contentKey(agentId, skill.name), written)
      patch(skill.name, { description: next.description.trim() })
      void refresh()
    },

    forget: async (skill: Skill) => {
      const before = qc.getQueryData<Skill[]>(key)
      patch(skill.name, null)
      try {
        await forgetSkill(agentId, skill.name)
      } catch (error) {
        if (before) qc.setQueryData(key, before)
        throw error
      } finally {
        void refresh()
      }
    },

    setEnabled: async (skill: Skill, enabled: boolean) => {
      patch(skill.name, { enabled })
      try {
        await setSkillEnabled(agentId, skill.name, enabled)
      } catch (error) {
        patch(skill.name, { enabled: !enabled })
        throw error
      } finally {
        void refresh()
      }
    },
  }
}

/**
 * What to send in chat when the person teaches the agent something new.
 * The agent writes the skill down itself, the way it does when it learns one on its own.
 */
export function teachMessage(text: string) {
  const clean = text.trim()
  return `Please save this as a new skill: ${/[.!?…]$/.test(clean) ? clean : `${clean}.`}`
}

// ── Names ───────────────────────────────────────────────────────────────────

const ORDER = Object.keys(CATEGORIES)

/** A category as a heading: "note-taking" → "Notes". */
export const categoryTitle = (category: string | null) =>
  category ? (CATEGORIES[category] ?? skillTitle(category)) : 'Other'

/** Skills grouped by category, everyday ones first. */
export function byCategory(skills: Skill[]) {
  const groups = new Map<string, Skill[]>()
  for (const s of skills) {
    const key = s.category ?? ''
    groups.set(key, [...(groups.get(key) ?? []), s])
  }
  const rank = (key: string) => (ORDER.includes(key) ? ORDER.indexOf(key) : key ? ORDER.length : ORDER.length + 1)
  return [...groups.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([key, list]) => ({
      title: categoryTitle(key || null),
      skills: list.sort((a, b) => skillTitle(a.name).localeCompare(skillTitle(b.name))),
    }))
}

/** "Productivity, email, research and more": what a set of skills covers, by its first few categories. */
export function coverLine(skills: Skill[]) {
  const titles = byCategory(skills)
    .map((g) => g.title)
    .filter((t) => t !== 'Other')
  if (!titles.length) return ''
  const words = titles.slice(0, 3).map((t, i) => (i === 0 ? t : t.charAt(0).toLowerCase() + t.slice(1)))
  if (titles.length <= 3) return words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0]
  return `${words.join(', ')} and more`
}

/** "Used 9 times", "Used once", "Not used yet". */
export function usageLine(usage: number) {
  if (usage <= 0) return 'Not used yet'
  if (usage === 1) return 'Used once'
  if (usage === 2) return 'Used twice'
  return `Used ${usage} times`
}
