// Projects: chats that belong together and know the same things. Hermes keeps
// the project (its name, look, folder and agents) and which chats are in it.
// What it knows is a file in its folder, which the agent adds to as it goes
// (shared/projects.ts).
//
// A message in a project's chat takes along what that chat hasn't been told:
// the notes, with its first and whenever they've changed, and what the
// project's other chats have come to since. Which is nothing, most of the time.

import { useMemo } from 'react'
import { skipToken, useQueries, useQuery, type QueryClient } from '@tanstack/react-query'
import { gateway, rpc, wireOf } from '@/hermes/gateway'
import { agentIdOn, firstHermes, hermesOf, hermesVersion, profileOf } from '@/hermes/instance'
import { api, HermesError, hermesHeaders, within as giveUpAfter } from '@/hermes/rest'
import { agentsKey, BOT_CHAT, hueHex, rosterQuery, toSummary, type Agent, type SessionRow } from '@/state/agents'
import { chatPlaced, createChat, getChat, keepCompany, readRows, sendHidden, type Chat } from '@/state/chats'
import { useHermesIds, useHermesList } from '@/state/connection'
import type { ChatItem } from '@/features/chat/types'
import { useGone, type AgentChat } from '@/features/agent-page/chats'
import { rowKey } from '@/features/home/keep-same'
import type { ModelPick } from '@/features/model/use-models'
import { activityFor, chatActivities, compareSettled, placeAt, useChatActivities } from '@/state/status'
import { searchKnows } from '@/state/search'
import { hexHue, HUES, hueFor } from '@shared/hues.ts'
import { proseOf } from '@shared/message.ts'
import { olderThan } from '@shared/native-app.ts'
import {
  changeNote, iconNamed, inRoom, joined, matesKey, newNotes, NOTES_FILE, offerNote, PLACE_FILE, PROJECTS_SINCE, projectNews, readNotes, renamed, roomContext,
  type Ask, type Mate, type NoteKind, type Notes, type ProjectIcon, type Told,
} from '@shared/projects.ts'

export type Look = { hue: number; icon: ProjectIcon }

export type Project = Look & {
  /** Hermes's id for it, naming the Hermes too where there are several, as an agent's does. */
  id: string
  name: string
  about: string
  folder: string
  /** Who's in it, by agent id. */
  agents: string[]
}

/** A project's chat, and whose it is. */
export type ProjectChat = AgentChat & { agent: string; in?: string }

// ── Which there are ─────────────────────────────────────────────────────────

/** Whether a Hermes keeps projects the way Murmur uses them. One that doesn't say how old it is gets the benefit of the doubt. */
export const keepsProjects = (hermes: string | null) => !olderThan(hermesVersion(hermes ?? ''), PROJECTS_SINCE)

/** Whether any Hermes Murmur can reach keeps them: undefined until the list of them is in. */
export function useKeepsProjects(): boolean | undefined {
  const list = useHermesList().data?.connections
  return list?.some((c) => c.status === 'connected' && !olderThan(c.hermesVersion, PROJECTS_SINCE))
}

type Row = {
  id: string; name: string; description?: string | null; icon?: string | null; color?: string | null
  primary_path?: string | null; archived?: boolean; agents?: string[]; created_at?: number
}

const toProject = (hermes: string | null, row: Row): Project => ({
  id: agentIdOn(hermes, row.id),
  name: row.name,
  about: row.description?.trim() ?? '',
  hue: hexHue(row.color) ?? hueFor(row.id),
  icon: iconNamed(row.icon),
  folder: row.primary_path!,
  agents: (row.agents?.length ? row.agents : ['default']).map((name) => agentIdOn(hermes, name)),
})

// (Named by its main agent, as every list kept on the device is by an agent of the Hermes it's from: state/kept.ts.)
const projectsKey = (hermes: string | null) => ['projects', agentIdOn(hermes, 'default')] as const

const projectsQuery = (hermes: string | null) => ({
  queryKey: projectsKey(hermes),
  staleTime: 30_000,
  queryFn: async ({ client }: { client: QueryClient }) => {
    if (!keepsProjects(hermes)) return []
    // (Hermes answers for one agent at a time, with the projects they're in.)
    const agents = (await client.fetchQuery(rosterQuery)).filter((a) => hermesOf(a.id) === hermes)
    const lists = await Promise.all(agents.map((a) => rpc<{ projects?: Row[] }>('projects.list', { profile: a.id }, undefined, hermes)))
    const rows = new Map(lists.flatMap((l) => l.projects ?? []).map((p) => [p.id, p]))
    return [...rows.values()].filter((p) => !p.archived && p.primary_path).sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0)).map((p) => toProject(hermes, p))
  },
})

const NONE: Project[] = []

/** Every project, on every Hermes; or the ones an agent is in. */
export function useProjects(agentId?: string): Project[] {
  const ids = useHermesIds()
  const all = useQueries({
    queries: (ids.length ? ids : [firstHermes()]).map((hermes) => projectsQuery(hermes)),
    combine: (answers) => (answers.some((a) => a.data?.length) ? answers.flatMap((a) => a.data ?? []) : NONE),
  })
  return useMemo(() => (agentId ? all.filter((p) => p.agents.includes(agentId)) : all), [all, agentId])
}

/** One project; `gone` once its Hermes has said there's no such thing. */
export function useProject(id: string | undefined) {
  const query = useQuery({ ...projectsQuery(hermesOf(id ?? '')), enabled: !!id })
  const project = query.data?.find((p) => p.id === id)
  return { project, gone: !!id && !project && query.isSuccess && (query.isFetchedAfterMount || !query.isStale) }
}

type Place = { project?: string; cwd?: string }

const holds = (project: Project, at: Place | undefined) =>
  at?.project ? at.project === profileOf(project.id) : !!at?.cwd && `${at.cwd}/`.startsWith(`${project.folder}/`)

/** The project a chat is in, of the ones there are. (An agent who's left one takes their chats along.) */
export const projectAt = (projects: Project[], agentId: string, at: Place | undefined) =>
  projects.find((p) => p.agents.includes(agentId) && holds(p, at))

/** The project of a chat that's open. */
export function useProjectOf(agentId: string, place: Chat['place']) {
  const projects = useProjects()
  return useMemo(() => projectAt(projects, agentId, place), [projects, agentId, place])
}

/** The project on screen, by its own address or by the chat's. */
export function projectOn(id: string | undefined, agentId: string, chat: string | undefined) {
  const projects = client.getQueryData<Project[]>(projectsKey(hermesOf(id ?? agentId))) ?? []
  return id ? projects.find((p) => p.id === id) : projectAt(projects, agentId, getChat(chat ?? '')?.place)
}

/** A list of chats, but for those in a project, which are found there. (One you've pinned, or your main chat, is where you put it.) */
export function useLoose<T>(rows: T[]): T[] {
  const projects = useProjects()
  return useMemo(() => {
    if (!projects.length) return rows
    const loose = rows.filter((row) => {
      const c = row as Partial<ProjectChat> & { group?: string }
      if (c.group) return !projects.some((p) => inRoom(c.id!, profileOf(p.id)))
      return !c.agent || c.pinned || c.main || !projectAt(projects, c.agent, c)
    })
    return loose.length === rows.length ? rows : loose
  }, [projects, rows])
}

// ── What's in one ───────────────────────────────────────────────────────────

/** An agent's chats in any of their projects, each with which (`in`): one read for them all. */
const chatsQuery = (agentId: string) => ({
  // Among the agent's lists, so whatever refreshes those refreshes this (state/sync.ts).
  queryKey: ['chats', agentId, 'projects'] as const,
  staleTime: 10_000,
  queryFn: async () => {
    type Node = { id: string; isAuto?: boolean; previewSessions?: (SessionRow & { pinned?: boolean; archived?: boolean })[] }
    const { projects } = await rpc<{ projects?: Node[] }>('projects.tree', { profile: agentId, per_project_limit: 100 })
    return (projects ?? []).filter((p) => !p.isAuto).flatMap((p) =>
      (p.previewSessions ?? [])
        .filter((s) => !s.archived && !!s.message_count)
        .map((s): ProjectChat => ({ ...toSummary(s), in: p.id, agent: agentId, at: (s.last_active ?? s.started_at ?? 0) * 1000, pinned: s.pinned })))
  },
})

const chatsIn = (project: Project, chats: ProjectChat[]) => chats.filter((c) => c.in === profileOf(project.id))

/** A project's chats, everyone's, the latest first; undefined until they've been read. */
export function useProjectChats(project: Project | undefined): ProjectChat[] | undefined {
  const rows = useQueries({
    queries: (project?.agents ?? []).map(chatsQuery),
    combine: (answers) => (answers.some((a) => a.isPending) ? undefined : answers.flatMap((a) => a.data ?? [])),
  })
  const gone = useGone((s) => s.ids)
  const working = useChatActivities()
  return useMemo(() => {
    if (!project || !rows) return
    const now = Date.now()
    return chatsIn(project, rows)
      .filter((c) => !gone.has(rowKey(c)))
      .map((c) => {
        const busy = activityFor(working, c.agent, c.id)
        return { ...c, busy, at: placeAt(rowKey(c), c.at, busy, now) }
      })
      .sort(compareSettled)
  }, [project, rows, gone, working])
}

/** What's in its folder that Murmur keeps: the notes, the chat it opens on, and the model its agents' own side chats are on. */
type Desk = {
  file: string
  notes: Notes
  /** When the notes last changed, by Hermes's clock. */
  at: number
  main?: { agent: string; chat: string }
  model?: ModelPick
}

/** A Hermes that hangs is one that can't be reached: what someone wrote isn't to wait on it for good. */
const askOf = (hermes: string | null) => giveUpAfter(10_000, hermes)

const deskKey = (id: string) => ['project-desk', id] as const

/** Not there counts as nothing. Not to be had just now doesn't: what's saved next would wipe it. */
const none = <T>(nothing: T) => (e: unknown) => {
  if (e instanceof HermesError && e.status === 404) return nothing
  throw e
}

async function readDesk(project: Project): Promise<Desk> {
  const there = askOf(hermesOf(project.id))
  const text = (name: string) =>
    api.get<{ text?: string }>(`/api/fs/read-text?path=${encodeURIComponent(`${project.folder}/${name}`)}`, there).then((r) => r.text ?? '', none(''))
  const listing = await api.get<{ entries?: { name: string; mtime?: number }[] }>(`/api/files?path=${encodeURIComponent(project.folder)}`, there)
  const at = new Map((listing.entries ?? []).map((e) => [e.name, (e.mtime ?? 0) * 1000]))
  const [file, place] = await Promise.all([at.has(NOTES_FILE) ? text(NOTES_FILE) : '', text(PLACE_FILE)])
  let kept: { agent?: unknown; chat?: unknown; model?: Partial<ModelPick> } = {}
  try {
    kept = JSON.parse(place || '{}')
  } catch { /* Someone's been in it: it opens on its latest chat. */ }
  return {
    file,
    notes: readNotes(file),
    at: at.get(NOTES_FILE) ?? 0,
    ...(typeof kept.agent === 'string' && typeof kept.chat === 'string' && { main: { agent: agentIdOn(hermesOf(project.id), kept.agent), chat: kept.chat } }),
    ...(kept.model?.model && kept.model.provider && { model: { model: kept.model.model, provider: kept.model.provider } }),
  }
}

const deskQuery = (project: Project) => ({ queryKey: deskKey(project.id), queryFn: () => readDesk(project), staleTime: 10_000 })

export function useDesk(project: Project | undefined) {
  return useQuery(project ? deskQuery(project) : { queryKey: deskKey(''), queryFn: skipToken })
}

/** The chat a project opens on: the one it began as, or the latest. */
export const mainChat = (chats: ProjectChat[] | undefined, desk: Desk | undefined) =>
  chats?.find((c) => c.id === desk?.main?.chat) ?? chats?.[0]

// ── Making and changing one ─────────────────────────────────────────────────

let client: QueryClient

const write = (hermes: string | null, path: string, content: string) => api.post('/api/fs/write-text', { path, content }, askOf(hermes))

const refresh = (project: { id: string }) =>
  Promise.all([
    client.invalidateQueries({ queryKey: projectsKey(hermesOf(project.id)) }),
    client.invalidateQueries({ queryKey: deskKey(project.id) }),
  ])

const slug = (name: string) =>
  name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'project'

/** A colour none of the others here has, where there's one left. */
export function freshHue(projects: Project[], agentHue: number) {
  const taken = new Set([agentHue, ...projects.map((p) => p.hue)])
  return HUES.find((h) => !taken.has(h)) ?? HUES[projects.length % HUES.length]
}

export async function makeProject(agentId: string, { name, icon, hue, about = '', know }: Look & { name: string; about?: string; know?: string[] }): Promise<Project> {
  const hermes = hermesOf(agentId)
  const { cwd } = await api.get<{ cwd: string }>('/api/fs/default-cwd', askOf(hermes))
  const root = `${cwd.replace(/\/$/, '')}/projects`
  const taken = await api.get<{ entries?: { name: string }[] }>(`/api/files?path=${encodeURIComponent(root)}`, askOf(hermes))
    .then((r) => new Set((r.entries ?? []).map((e) => e.name)), none(new Set<string>()))
  const base = slug(name)
  let own = base
  for (let n = 2; taken.has(own); n++) own = `${base}-${n}`
  const folder = `${root}/${own}`
  await api.post('/api/files/mkdir', { path: folder }, askOf(hermes))
  await write(hermes, `${folder}/${NOTES_FILE}`, newNotes(name, know))
  const { project: row } = await rpc<{ project: Row }>('projects.create', { profile: agentId, name, description: about, folders: [folder], icon, color: hueHex(hue) }, undefined, hermes)
  const project = { ...toProject(hermes, row), folder, agents: [agentId] }
  client.setQueryData<Project[]>(projectsKey(hermes), (all) => [...(all ?? []).filter((p) => p.id !== project.id), project])
  void refresh(project)
  return project
}

/** What was just written shows at once. Read again too: a read begun before it would put back what was there. */
function showDesk({ id }: Project, change: Partial<Desk>) {
  client.setQueryData<Desk>(deskKey(id), (desk) => desk && { ...desk, ...change })
  void client.invalidateQueries({ queryKey: deskKey(id) })
}

/** Changes to what's in a project's folder, one at a time: each is made to the file as the one before left it. */
const changing = new Map<string, Promise<unknown>>()
function inTurn<T>(project: Project, change: () => Promise<T>) {
  const turn = (changing.get(project.id) ?? Promise.resolve()).then(change, change)
  changing.set(project.id, turn)
  return turn
}

type Kept = Pick<Desk, 'main' | 'model'>

const keep = (project: Project, change: (now: Kept) => Kept | undefined) => inTurn(project, async () => {
  const next = change(await readDesk(project))
  if (!next) return
  const { main, model } = next
  await write(hermesOf(project.id), `${project.folder}/${PLACE_FILE}`, JSON.stringify({ ...(main && { agent: profileOf(main.agent), chat: main.chat }), model }))
  showDesk(project, { main, model })
})

/** The chat a project opens on from now on. */
const openOn = (project: Project, agent: string, chat: string) => keep(project, ({ model }) => ({ main: { agent, chat }, model }))

/** What the chats its agents start for themselves are on from now on; undefined for whatever each always uses. */
export const startOn = (project: Project, model: ModelPick | undefined) => keep(project, ({ main }) => ({ main, model }))

/** What its agents are told of it, and of each other. */
const placeOf = ({ name, about, folder, agents }: Project) => ({
  name, about, folder,
  mates: (client.getQueryData<Agent[]>(agentsKey) ?? []).filter((a) => agents.includes(a.id)).map((a): Mate => ({ id: profileOf(a.id), name: a.name, role: a.role })),
})

/** Its notes, changed, from how they are this moment. */
const rewrite = (project: Project, change: (file: string) => string) => inTurn(project, async () => {
  const file = (await readDesk(project)).file || newNotes(project.name)
  const next = change(file)
  if (next === file) return
  await write(hermesOf(project.id), `${project.folder}/${NOTES_FILE}`, next)
  showDesk(project, { file: next, notes: readNotes(next) })
})

/** A chat into a project, or out of the one it's in. */
export async function moveChat(agentId: string, chat: string, project: Project | null) {
  const hermes = hermesOf(agentId)
  const wire = await wireOf(hermes)
  if (!wire) throw new Error('This Hermes can’t move chats.')
  const folder = project?.folder ?? (await api.get<{ cwd: string }>('/api/fs/default-cwd', askOf(hermes))).cwd
  // (Hermes changes a chat it has open. One that isn't on screen here is opened for it.)
  await wire.call('session.resume', { session_id: chat, profile: profileOf(agentId), omit_messages: true })
  // (And only a chat of someone who's in the project goes into it.)
  const joins = project && !project.agents.includes(agentId)
  if (joins) await setAgents(project, [...project.agents, agentId])
  try {
    await wire.place(chat, project && profileOf(project.id), folder)
  } catch (e) {
    if (joins) await setAgents(project, project.agents).catch(() => {})
    throw e
  }
  if (getChat(chat)) chatPlaced(chat, { project: project ? profileOf(project.id) : undefined, cwd: folder })
  await client.invalidateQueries({ queryKey: ['chats', agentId] })
  void client.invalidateQueries({ queryKey: ['home-pages', hermes] })
}

/** Whether a chat couldn't be moved because the agent is replying there. */
export const midReply = (e: unknown) => (e as { code?: number } | null)?.code === 4009

/** A chat that's under way becomes a project's first. With nothing known yet, the agent looks back over it and writes that down. */
export async function projectFrom(agentId: string, chat: string, look: Look & { name: string; know?: string[] }) {
  const project = await makeProject(agentId, look)
  try {
    await moveChat(agentId, chat, project)
  } catch (e) {
    // It's the chat's project or none.
    await deleteProject(project).catch(() => {})
    throw e
  }
  await openOn(project, agentId, chat)
  if (!look.know?.length) await joinIn(project, agentId, chat).catch(() => {})
  return project
}

/** The agent in a chat that has just joined a project is told its notes, and adds what the chat already knows. */
export async function joinIn(project: Project, agentId: string, chat: string) {
  const text = joined(placeOf(project), (await readDesk(project)).file)
  if (getChat(chat)?.ready) return void (await sendHidden(chat, text))
  const wire = await wireOf(hermesOf(agentId))
  await wire?.call('prompt.submit', { session_id: chat, profile: profileOf(agentId), text, display_kind: 'hidden' })
}

/** Hermes changes a project for those in it. */
const forOne = (project: Project) => ({ id: profileOf(project.id), profile: project.agents[0] })

export async function editProject(project: Project, { name, about, hue, icon }: Look & { name: string; about: string }) {
  const hermes = hermesOf(project.id)
  await rpc('projects.update', { ...forOne(project), name, description: about, icon, color: hueHex(hue) }, undefined, hermes)
  client.setQueryData<Project[]>(projectsKey(hermes), (all) => all?.map((p) => (p.id === project.id ? { ...p, name, about, hue, icon } : p)))
  if (name !== project.name) await rewrite(project, (file) => renamed(file, project.name, name))
  void refresh(project)
}

export async function setAgents(project: Project, agents: string[]) {
  await rpc('projects.set_agents', { ...forOne(project), agents: agents.map(profileOf) }, undefined, hermesOf(project.id))
  await refresh(project)
}

/** The project goes; its chats are among the others again, and its folder stays where it is. */
export async function deleteProject(project: Project) {
  const hermes = hermesOf(project.id)
  await rpc('projects.delete', forOne(project), undefined, hermes)
  client.setQueryData<Project[]>(projectsKey(hermes), (all) => all?.filter((p) => p.id !== project.id))
  void client.invalidateQueries({ queryKey: projectsKey(hermes) })
  for (const agent of project.agents) void client.invalidateQueries({ queryKey: ['chats', agent] })
  void client.invalidateQueries({ queryKey: ['home-pages', hermes] })
}

/** One note changed (`was` and `now`), added (`now`) or forgotten (`was`), in the file as it is this moment. */
export const note = (project: Project, kind: NoteKind, change: { was?: string; now?: string }) =>
  rewrite(project, (file) => changeNote(file, kind, change))

/** A group in a project knows its notes, as they are now. (The same ones twice is nothing to Hermes.) */
export async function briefRoom(project: Project, room: string) {
  const { at, notes } = await client.fetchQuery(deskQuery(project))
  await rpc('groups.context', {
    room_id: room, event_id: `notes-${Math.round(at)}`, ...roomContext(project.name, project.folder, notes),
  }, undefined, hermesOf(project.id))
}

// ── The chats an agent starts ───────────────────────────────────────────────

type SideChat = { id: string; agent: string }

const askServer = async (hermes: string | null, body: object) => {
  const res = await fetch('/murmur/side-chats', {
    method: 'POST', headers: hermesHeaders({ 'content-type': 'application/json' }, hermes), body: JSON.stringify(body),
    // (Heard even if the app is closed right after.)
    keepalive: true,
  })
  if (!res.ok) throw new Error('side-chats')
  return ((await res.json()) as { chats?: (SideChat | null)[] }).chats ?? []
}

/** Starts what a reply asked for, or (without `asks`) what the reply under way will. */
async function startChats(project: Project, agentId: string, chat: string, asks?: Ask[]) {
  const { model } = await client.fetchQuery(deskQuery(project))
  return askServer(hermesOf(project.id), {
    agent: profileOf(agentId), project: profileOf(project.id), name: project.name, folder: project.folder, mates: project.agents.map(profileOf), model, chat, asks,
  })
}

/**
 * The chats a reply's asks became: each one's id and whose it is, or null for one that isn't there (any more).
 * Seen being said (`live`), it starts them too, in case nobody else heard the reply end. Read later, it never does.
 */
export function useSideChats(project: Project | undefined, agentId: string, chat: string | undefined, asks: Ask[], { live, on }: { live: boolean; on: boolean }) {
  return useQuery({
    queryKey: ['side-chats', agentId, chat, asks],
    enabled: !!project && !!chat && on,
    // (Asked once: the answer's the same however often.)
    staleTime: live ? Infinity : 60_000,
    // (Hermes may be restarting, and what was asked for is still to be started.)
    retry: live ? 8 : 2,
    queryFn: async () => {
      if (!live) return askServer(hermesOf(agentId), { agent: profileOf(agentId), chat, asks, find: true })
      const chats = await startChats(project!, agentId, chat!, asks)
      for (const agent of project!.agents) void client.invalidateQueries({ queryKey: chatsQuery(agent).queryKey })
      return chats
    },
  })
}

// ── What goes along with a message ──────────────────────────────────────────

/** Never worth holding a message up for longer than this; the notes a chat has never been told are worth more. */
const PATIENCE_MS = 2500
const FIRST_PATIENCE_MS = 10_000
/** What the other chats came to is worth less of a wait than the notes: it goes with a later message. */
const ELSEWHERE_MS = 1500
const MOST_ELSEWHERE = 3
const LONGEST = 1500

/** What the agent has been told of the project by now, before this message. */
function toldIn(items: ChatItem[], itemId: string): Told | undefined {
  const before = items.slice(0, items.findIndex((i) => i.id === itemId))
  const at = before.findLastIndex((i) => i.kind === 'user' && !!i.knows)
  const last = before[at]
  if (last?.kind !== 'user') return
  // A summary took the place of what was said, the notes included.
  return before.slice(at).some((i) => i.kind === 'compaction' && i.status === 'done') ? { ...last.knows!, mates: undefined } : last.knows
}

/** What a project's other chats have come to since, and up to when that is. */
async function newsElsewhere(project: Project, { id, profile }: Chat, told: Told | undefined) {
  const lists = await Promise.all(project.agents.map((a) => client.fetchQuery({ ...chatsQuery(a), staleTime: 0 })))
  const all = chatsIn(project, lists.flat())
  const working = chatActivities()
  // One still at it is told of once it's done.
  const others = all.filter((c) => c.id !== id && !activityFor(working, c.agent, c.id))
  // (All by Hermes's clock. A chat it doesn't list yet is new: what's gone before is in the notes.)
  const since = told?.chats ?? all.find((c) => c.id === id && c.agent === profile)?.at ?? Infinity
  const moved = others.filter((c) => c.at > since).sort((a, b) => b.at - a.at).slice(0, MOST_ELSEWHERE)
  const elsewhere = await Promise.all(moved.map(async (c) => {
    const said = (await readRows(c.id, c.agent, 0, { limit: 12, pictures: false })).findLast((r) => r.role === 'assistant' && !!r.content?.trim())
    const text = said?.display_kind === 'failed_turn' ? 'It stopped before it was done.' : proseOf(said?.content ?? '')
    return { title: c.title, text: text.length > LONGEST ? `${text.slice(0, LONGEST)}…` : text }
  }))
  return { elsewhere: elsewhere.filter((e) => e.text), upTo: Math.max(0, ...others.map((c) => c.at), since === Infinity ? 0 : since) }
}

async function news(project: Project, chat: Chat, last: Told | undefined) {
  const id = profileOf(project.id)
  // (What it was told of a project it has left says nothing of this one.)
  const told = last?.project === id ? last : undefined
  const [desk, others] = await Promise.all([
    client.fetchQuery({ ...deskQuery(project), staleTime: 0 }),
    within(ELSEWHERE_MS, newsElsewhere(project, chat, told)).catch(() => undefined),
  ])
  const mates = matesKey(project.agents.map(profileOf))
  // Never told, or not of everyone who's in it now.
  const how = told?.mates !== mates
  const knows: Told = { project: id, notes: desk.at, chats: others?.upTo ?? told?.chats, mates }
  const texts = projectNews(placeOf(project), {
    notes: how || desk.at > told!.notes ? desk.file : undefined, how, elsewhere: others?.elsewhere ?? [], told: knows,
  })
  return texts.length ? { texts, knows: { ...knows, notes: Math.ceil(knows.notes), ...(knows.chats !== undefined && { chats: Math.ceil(knows.chats) }) } } : undefined
}

async function placed(chat: Chat) {
  if (!chat.place) return
  // (As it's known here: Hermes says when it changes.)
  const projects = await client.ensureQueryData(projectsQuery(hermesOf(chat.profile)))
  return projectAt(projects, chat.profile, chat.place)
}

const within = <T>(ms: number, answer: Promise<T>) => Promise.race([answer, new Promise<undefined>((done) => setTimeout(done, ms))])

const company = {
  async along(chat: Chat, itemId: string, { voice }: { voice: boolean }) {
    if (!chat.place || !keepsProjects(hermesOf(chat.profile))) return
    const told = toldIn(chat.items, itemId)
    const project = await within(PATIENCE_MS, placed(chat))
    // (What came too late for this message goes with the next: nothing says it's been told.)
    if (project) return within(told ? PATIENCE_MS : FIRST_PATIENCE_MS, news(project, chat, told))
    // Once it's more than a passing question: with the second thing said here.
    const second = chat.items.some((i) => i.kind === 'user' && i.id !== itemId)
    if (voice || !second || chat.offered || chat.title === BOT_CHAT) return
    return { texts: [offerNote], offered: true }
  },
  taken(chat: Chat) {
    void placed(chat).then((project) => project && startChats(project, chat.profile, chat.id)).catch(() => {})
  },
}

/** Call once, with the app's query client. */
export function wireProjects(qc: QueryClient) {
  client = qc
  keepCompany(company)
  searchKnows((agent, chat) => !!qc.getQueryData<ProjectChat[]>(chatsQuery(agent).queryKey)?.some((c) => c.id === chat))
  gateway.onEvent((ev) => {
    if ((ev.type as string) === 'projects.changed') void qc.invalidateQueries({ queryKey: projectsKey(ev.hermes ?? firstHermes()) })
    // The agent has written in some project's notes.
    if (ev.type === 'tool.complete' && JSON.stringify(ev.payload ?? '').includes(NOTES_FILE)) void qc.invalidateQueries({ queryKey: ['project-desk'] })
  })
}

/** A chat in a project that Hermes makes with the first message, as `createChat` does any other. The first there is the one it opens on. */
export async function createIn(project: Project, agentId: string, opts: Parameters<typeof createChat>[1]) {
  const chat = await createChat(agentId, { ...opts, project: { id: profileOf(project.id), folder: project.folder } })
  void keep(project, ({ main, model }) => (main ? undefined : { main: { agent: agentId, chat }, model })).catch(() => {})
  return chat
}
