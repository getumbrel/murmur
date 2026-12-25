import { useQueryClient } from '@tanstack/react-query'
import { hermesOf } from '@/hermes/instance'
import { stillOn } from '@/state/kept'
import { useEffect, useState, useCallback, useMemo, type CSSProperties } from 'react'
import { useLocation } from 'wouter'
import { toast } from 'sonner'
import { AgentEditorSheet, type AgentDraft } from '@/features/agents/agent-editor'
import { NewGroupSheet } from '@/features/agents/new-group'
import { exportWithToast, useImportAgent } from '@/features/agents/import-agent'
import { NewAgentSheet } from '@/features/templates/new-agent-sheet'
import { Button } from '@/ui/button'
import { TextField } from '@/ui/field'
import { Buddy, BuddyStack } from '@/ui/buddy'
import { Sheet } from '@/ui/sheet'
import {
  agentsKey,
  saysGone,
  composeSoul,
  createAgent,
  deleteAgent,
  fetchSoul,
  mainAgent,
  readSoul,
  revealAgent,
  updateAgent,
  useAgents,
  type Agent,
} from '@/state/agents'
import { deleteGroup, renameGroup } from '@/state/groups'
import { newProject } from '@/features/projects/edit-sheet'
import { haptic } from '@/lib/haptics'
import { HUES } from '@shared/hues.ts'
import { useSectionWrites, useSections, sectionOf, type Section } from '@/state/sections'
import { createGroup, deleteGroupChat, useGroupCandidates, useGroupRows, type GroupRow } from './groups'
import { useSameRows } from './keep-same'
import { belongsTo } from './owner'
import { SectionSheet, type SectionDraft } from './section-sheet'

// Everything you can do to an agent from the roster, as one hook: call the
// returned actions, render `sheets` once.

type Editing = { agent: Agent; initial: AgentDraft; soul: string }

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function useAgentActions() {
  const qc = useQueryClient()
  const [location, navigate] = useLocation()
  const roster = useAgents()
  const agents = roster.data ?? []
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [editOpen, setEditOpen] = useState(false)
  const [deleting, setDeleting] = useState<(Agent & { valid: () => boolean }) | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [grouping, setGrouping] = useState(false)
  const [group, setGroup] = useState<{ row: GroupRow; mode: 'rename' | 'delete'; chat?: string } | null>(null)
  const [groupOpen, setGroupOpen] = useState(false)
  const [groupName, setGroupName] = useState('')
  const [busy, setBusy] = useState(false)
  // Just made: the preview Buddy gets its moment before the sheet lets go.
  const [born, setBorn] = useState(false)
  // Who a new group could have: agents on a server that hosts groups and has two of them.
  const groupable = useGroupCandidates()
  const canGroup = groupable.length >= 2
  const groups = useGroupRows()
  // A new message changes neither the section menus nor who belongs on a shelf.
  const sections = useSameRows(useSections())!
  const members = useSameRows(agents.map(a => ({ id: a.id, name: a.name, section: sectionOf(a) })))!
  const names = useSameRows(groups.map(g => ({ id: g.id, name: g.name })))!
  const writes = useSectionWrites()
  // The section sheet: a new one (ticked with whatever its menu came from) or one to edit.
  const [shelving, setShelving] = useState<{ section?: Section; agents: string[]; groups: string[] } | null>(null)
  const [shelfOpen, setShelfOpen] = useState(false)
  // An agent from a file: once it's in, its page.
  const importer = useImportAgent((id) => navigate(`/agent/${id}`))

  const refresh = () => qc.invalidateQueries({ queryKey: agentsKey })
  const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Something went wrong. Try again.')

  // A fresh agent gets a colour nobody else is wearing yet.
  const freeHue = HUES.find((h) => !agents.some((a) => a.hue === h)) ?? HUES[agents.length % HUES.length]

  // Creating is a small ceremony: the preview Buddy smiles, the sheet slips
  // away, the newcomer springs into the roster with a halo, then its chat opens.
  const create = async (draft: AgentDraft, hermes: string | null) => {
    setBusy(true)
    let id: string | undefined
    try {
      id = await createAgent(
        {
          name: draft.name,
          hue: draft.hue,
          role: draft.role,
          soul: composeSoul(draft.name, draft.role, draft.personality, draft.custom),
          template: draft.template,
        },
        hermes,
      )
      const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
      haptic('success')
      setBusy(false)
      setBorn(true)
      await wait(calm ? 0 : 650)
      setCreating(false)
      await wait(calm ? 0 : 220)
      // Only now does it join the roster: in its place, with its halo.
      await revealAgent(qc, id)
      await wait(calm ? 120 : 1000)
      navigate(`/chat/${id}`)
    } catch (e) {
      fail(e)
    } finally {
      if (id) void revealAgent(qc, id)
      setBusy(false)
      setBorn(false)
    }
  }

  const edit = useCallback(async (agent: Agent) => {
    const soul = await fetchSoul(agent.id).catch(() => '')
    setEditing({ agent, soul, initial: { name: agent.name, hue: agent.hue, role: agent.role, ...readSoul(soul) } })
    setEditOpen(true)
  }, [])

  const save = async (draft: AgentDraft) => {
    if (!editing) return
    const { agent, initial, soul } = editing
    // Rewrite SOUL.md only when it's ours or the personality changed, so a
    // hand-written one (like the main agent's) survives a rename.
    const ours = soul.startsWith('# ')
    const touched = draft.personality !== initial.personality || draft.custom !== initial.custom
    const nextSoul = composeSoul(draft.name, draft.role, draft.personality, draft.custom)
    setBusy(true)
    try {
      await updateAgent(agent, {
        name: draft.name,
        hue: draft.hue,
        role: draft.role,
        soul: ours || touched ? nextSoul : undefined,
      })
      await refresh()
      setEditOpen(false)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const askDelete = useCallback((agent: Agent) => {
    if (agent.isDefault) return
    setDeleting({ ...agent, valid: stillOn(hermesOf(agent.id)) })
    setDeleteOpen(true)
  }, [])

  const closeDelete = useCallback((id: string) => {
    setDeleteOpen(false)
    if (editing?.agent.id === id) setEditOpen(false)
  }, [editing])

  useEffect(() => {
    if (deleteOpen && deleting && (!deleting.valid() || saysGone(roster, deleting.id))) closeDelete(deleting.id)
  }, [deleteOpen, deleting, roster, closeDelete])

  const confirmDelete = async () => {
    if (!deleting) return
    const { id, valid } = deleting
    if (!valid()) return closeDelete(id)
    setBusy(true)
    try {
      await deleteAgent(deleting)
      if (!valid()) return closeDelete(id)
      if (belongsTo(window.location.pathname, id)) navigate('/', { replace: true })
      closeDelete(id)
      void refresh()
    } catch {
      toast.error('Couldn’t delete that agent. Try again.')
      if (valid()) await refresh()
      const state = qc.getQueryState<Agent[]>(agentsKey)
      if (!valid() || (state && saysGone({ ...state, isSuccess: state.status === 'success' }, id))) closeDelete(id)
    } finally {
      setBusy(false)
    }
  }

  const makeGroup = async (group: { name?: string; memberIds: string[] }) => {
    setBusy(true)
    try {
      const id = await createGroup(group)
      if (!id) return
      setGrouping(false)
      navigate(`/group/${id}`)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const askGroup = useCallback((row: GroupRow, mode: 'rename' | 'delete', chat?: string) => {
    // Its only chat is the group.
    setGroup({ row, mode, chat: row.chats.length > 1 ? chat : undefined })
    setGroupName(row.name)
    setGroupOpen(true)
  }, [])

  const deletingGroup = group?.chat ? 'Delete this chat?' : `Delete ${group?.row.name ?? 'group'}?`

  const saveGroupName = async () => {
    if (!group) return
    const name = groupName.trim()
    if (!name || name === group.row.name) return setGroupOpen(false)
    setBusy(true)
    try {
      await renameGroup(group.row.id, name)
      setGroupOpen(false)
    } catch {
      toast.error('Couldn’t rename the group. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const confirmDeleteGroup = async () => {
    if (!group) return
    setBusy(true)
    try {
      const { row, chat } = group
      if (chat) await deleteGroupChat(qc, chat, row.chats)
      else await Promise.all(row.chats.map((c) => deleteGroup(c.id)))
      if (row.chats.some((c) => (!chat || c.id === chat) && location.startsWith(`/group/${c.id}`))) {
        const next = chat && row.chats.find((c) => c.id !== chat)
        navigate(next ? `/group/${next.id}` : '/', { replace: true })
      }
      setGroupOpen(false)
    } catch {
      toast.error(`Couldn’t delete the ${group.chat ? 'chat' : 'group'}. Try again.`)
    } finally {
      setBusy(false)
    }
  }

  // ── Sections ──────────────────────────────────────────────────────────────

  const sectionMembers = (section: Section) => ({
    agents: members.filter((a) => a.section === section.id).map((a) => a.id),
    groups: section.groups ?? [],
  })

  const saveSection = async (draft: SectionDraft, into?: Section) => {
    setBusy(true)
    try {
      const items = { agents: draft.agents, groups: draft.groups }
      if (shelving?.section) await writes.edit(shelving.section.id, draft.name, items)
      else if (into) await writes.file(items, into)
      else await writes.create(draft.name, items)
      setShelfOpen(false)
    } catch {
      toast.error('Couldn’t save the section. Try again.')
    } finally {
      setBusy(false)
    }
  }

  // A row's name for a toast: the agent's or the group's.
  const nameOf = (item: { agent?: string; group?: string }) =>
    (item.agent ? members.find((a) => a.id === item.agent)?.name : names.find((g) => g.id === item.group)?.name) ?? 'it'

  const sectionActions = useMemo(() => ({
    sections,
    /** File an agent or a group on a section, or (null) back to the top of the list. */
    file: (item: { agent?: string; group?: string }, section: Section | null) =>
      writes
        .file({ agents: item.agent ? [item.agent] : [], groups: item.group ? [item.group] : [] }, section)
        .catch(() => toast.error(`Couldn’t move ${nameOf(item)}. Try again.`)),
    create: (item: { agent?: string; group?: string } = {}) => {
      setShelving({ agents: item.agent ? [item.agent] : [], groups: item.group ? [item.group] : [] })
      setShelfOpen(true)
    },
    edit: (section: Section) => {
      setShelving({ section, ...sectionMembers(section) })
      setShelfOpen(true)
    },
    move: (section: Section, delta: -1 | 1) =>
      writes.move(section.id, delta).catch(() => toast.error(`Couldn’t move ${section.name}. Try again.`)),
    // Nothing is lost (its agents go back to the top of the list), so no asking: an undo instead.
    remove: async (section: Section) => {
      try {
        const undo = await writes.remove(section.id)
        toast(`Deleted ${section.name}`, {
          action: {
            label: 'Undo',
            onClick: () => void undo().catch(() => toast.error(`Couldn’t bring back ${section.name}. Try again.`)),
          },
        })
      } catch {
        toast.error(`Couldn’t delete ${section.name}. Try again.`)
      }
    },
  }), [sections, members, names, qc])

  const sheets = (
    <>
      <SectionSheet
        open={shelfOpen}
        onOpenChange={setShelfOpen}
        section={shelving?.section}
        initial={shelving ?? { agents: [], groups: [] }}
        agents={agents}
        groups={groups}
        sections={sections}
        onSave={saveSection}
        submitting={busy}
      />
      <NewAgentSheet
        open={creating}
        onOpenChange={setCreating}
        defaultHue={freeHue}
        takenNames={agents.map((a) => a.name)}
        takenIds={agents.map((a) => a.id)}
        onSubmit={create}
        submitting={busy}
        born={born}
        onImport={() => {
          setCreating(false)
          importer.pick()
        }}
      />
      {importer.input}
      <AgentEditorSheet
        open={editOpen}
        onOpenChange={setEditOpen}
        initial={editing?.initial}
        seed={editing?.agent.id}
        names={agents.map((a) => a.name)}
        onSubmit={save}
        submitting={busy}
        onExport={editing ? () => exportWithToast(editing.agent) : undefined}
        onDelete={
          editing && !editing.agent.isDefault
            ? () => {
                setEditOpen(false)
                askDelete(editing.agent)
              }
            : undefined
        }
      />
      <NewGroupSheet
        open={grouping}
        onOpenChange={setGrouping}
        agents={groupable}
        onCreate={makeGroup}
        submitting={busy}
      />
      <Sheet
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Delete ${deleting?.name ?? 'agent'}?`}
        hideTitle
        width={380}
      >
        {deleting && (
          <div
            className="hue-scope flex flex-col items-center pt-2 text-center"
            style={{ '--hue': deleting.hue } as CSSProperties}
          >
            <Buddy hue={deleting.hue} size={64} seed={deleting.id} />
            <p
              aria-hidden
              className="mt-4 w-full text-title font-semibold tracking-[-0.02em] text-balance [overflow-wrap:anywhere]"
            >
              Delete {deleting.name}?
            </p>
            <p className="mt-1 text-subhead text-pretty text-ink-2">Its chats and memory will be gone for good.</p>
            <div className="mt-7 w-full space-y-2">
              <Button variant="danger" size="lg" loading={busy} onClick={confirmDelete}>
                Delete
              </Button>
              <Button variant="ghost" size="lg" onClick={() => setDeleteOpen(false)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </Sheet>
      <Sheet
        open={groupOpen}
        onOpenChange={setGroupOpen}
        title={group?.mode === 'rename' ? 'Rename group' : deletingGroup}
        hideTitle={group?.mode === 'delete'}
        width={380}
      >
        {group?.mode === 'rename' && (
          <form
            className="flex flex-col items-center pt-1"
            onSubmit={(e) => {
              e.preventDefault()
              void saveGroupName()
            }}
          >
            <span className="[&_.buddy]:block">
              <BuddyStack hues={group.row.memberHues} seeds={group.row.memberIds} size={64} />
            </span>
            <TextField
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              maxLength={60}
              autoComplete="off"
              aria-label="Group name"
              autoFocus
              className="mt-6 text-center"
            />
            <div className="mt-5 w-full">
              <Button type="submit" variant="accent" size="lg" loading={busy} disabled={!groupName.trim()}>
                Save
              </Button>
            </div>
          </form>
        )}
        {group?.mode === 'delete' && (
          <div className="flex flex-col items-center pt-2 text-center">
            <span className="[&_.buddy]:block">
              <BuddyStack hues={group.row.memberHues} seeds={group.row.memberIds} size={64} />
            </span>
            <p
              aria-hidden
              className="mt-4 w-full text-title font-semibold tracking-[-0.02em] text-balance [overflow-wrap:anywhere]"
            >
              {deletingGroup}
            </p>
            <p className="mt-1 text-subhead text-pretty text-ink-2">
              {group.chat
                ? `This conversation will be gone for good. Your other chats with ${group.row.name} stay.`
                : `${group.row.chats.length > 1 ? `All ${group.row.chats.length} chats` : 'The conversation'} will be gone for good. Your agents stay.`}
            </p>
            <div className="mt-7 w-full space-y-2">
              <Button variant="danger" size="lg" loading={busy} onClick={confirmDeleteGroup}>
                Delete
              </Button>
              <Button variant="ghost" size="lg" onClick={() => setGroupOpen(false)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </Sheet>
    </>
  )

  return {
    newAgent: () => setCreating(true),
    /** Only when groups are possible here. */
    newGroup: canGroup ? () => setGrouping(true) : undefined,
    /** With the agent you're looking at, or your main one. */
    newProject: (agent = mainAgent(agents)) => agent && newProject({ agent }),
    renameGroup: useCallback((row: GroupRow) => askGroup(row, 'rename'), [askGroup]),
    removeGroup: useCallback((row: GroupRow) => askGroup(row, 'delete'), [askGroup]),
    /** One of its chats, or the group itself when it's the only one. */
    removeGroupChat: useCallback((row: GroupRow, chat: string) => askGroup(row, 'delete', chat), [askGroup]),
    edit,
    remove: askDelete,
    sections: sectionActions,
    sheets,
  }
}
export type SectionActions = ReturnType<typeof useAgentActions>['sections']
