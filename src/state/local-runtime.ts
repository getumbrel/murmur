// Running a model on the machine Hermes is on, with Hermes's own local runtime
// (Hermes 0.22+, /api/local-models). Murmur picks what to offer
// (local-tiers.ts) and drives one setup: get the runtime if it's missing or a
// better one runs here, download the model, switch the main agent to it. Each
// leg is a Hermes job, so a reload or a dropped connection finds it again in
// /jobs and carries on.
// Any other model on Hugging Face can be asked for by name (local-hf.ts) and
// set up the same way.
//
// The runtime is one Hermes's, on that Hermes's machine: everything here says
// which Hermes (`hermes`).

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { HermesError } from '@/hermes/rest'
import { at, type At } from '@/hermes/at'
import { scoped } from '@/hermes/instance'
import { listProfiles } from '@/hermes/compat'
import {
  deviceModels,
  hardwareOf,
  jobFor,
  needsEngine,
  plainError,
  stageOf,
  UNSUPPORTED,
  type DeviceModels,
  type DeviceSetup,
  type Job,
  type Status,
  type CatalogRow,
  type HardwareRow,
} from './local-jobs'
import { PICKS, readsSlowly, stagedId, type ModelPick } from './local-tiers'
import { hfModel, lookupError, parseModelRef, pickFile, type FileGroup, type HFModel } from './local-hf'
import { moveOff } from './models'
import { UMBREL_PLUGIN } from './umbrel-context'

export type { DeviceModel, DeviceModels, DeviceSetup, SetupStage } from './local-jobs'

export const localRuntimeKey = (hermes: string | null) => ['local-runtime', hermes] as const

const M = '/api/local-models'

/**
 * Whether this Hermes is Umbrel's image, which starts a model at the window
 * the memory free now allows (local-tiers.ts): every build of it carries
 * Umbrel's plugin among Hermes's own, switched on or not.
 */
export const narrowsWindows = (h: At) =>
  h
    .get<{ plugins?: { name?: string; source?: string }[] }>('/api/dashboard/plugins/hub')
    .then((hub) => Boolean(hub.plugins?.some((p) => p.name === UMBREL_PLUGIN && p.source === 'bundled')))
    .catch(() => false)

const slowReaders = new Map<string | null, Promise<boolean>>()

/**
 * Whether the models a Hermes runs itself read slowly there (local-tiers.ts
 * `readsSlowly`): a PC's CPU or integrated graphics, most Umbrels. Asked once
 * per Hermes; again after a failed read, which counts as no.
 */
export function readsSlowlyOn(hermes: string | null) {
  let known = slowReaders.get(hermes)
  if (!known) {
    const h = at(hermes)
    known = Promise.all([h.get<Status>(`${M}/status`), h.get<HardwareRow>(`${M}/hardware`), narrowsWindows(h)]).then(
      ([status, hw, narrows]) => readsSlowly(hardwareOf(hw, narrows, status.runtime_backend ?? null)),
      () => {
        slowReaders.delete(hermes)
        return false
      },
    )
    slowReaders.set(hermes, known)
  }
  return known
}

/** What a Hermes can run, priced for its machine. Unsupported (older Hermes) answers 404. */
export function useDeviceModels(hermes: string | null, enabled = true) {
  return useQuery({
    queryKey: localRuntimeKey(hermes),
    enabled,
    retry: false,
    staleTime: 30_000,
    queryFn: async (): Promise<DeviceModels> => {
      const h = at(hermes)
      let status: Status
      try {
        status = await h.get<Status>(`${M}/status`)
      } catch (e) {
        if (e instanceof HermesError && (e.status === 404 || e.status === 405)) return UNSUPPORTED
        throw e
      }
      // Something answered, but not Hermes's local runtime.
      if (typeof status?.runtime_installed !== 'boolean' || !Array.isArray(status.models)) return UNSUPPORTED
      const [hw, catalog, narrows] = await Promise.all([
        h.get<HardwareRow>(`${M}/hardware`),
        h.get<{ models: CatalogRow[] }>(`${M}/catalog`).catch(() => ({ models: [] as CatalogRow[] })),
        narrowsWindows(h),
      ])
      return deviceModels(status, hw, catalog.models, narrows)
    },
  })
}

/** What a setup needs to know about a model: one of the picks, or one typed in by name. */
type Target = Pick<ModelPick, 'id' | 'source' | 'bytes'>

const POLL_MS = 900
const INTENT = 'murmur:local-setup'

/** The model being set up on a Hermes, so a reload can carry on: a pick's id, or the whole of one typed in. Best effort. */
const intentOn = (hermes: string | null) => ({
  get: (): Target | null => {
    try {
      const saved = localStorage.getItem(scoped(INTENT, hermes))
      if (saved?.startsWith('{')) return JSON.parse(saved) as HFModel
      return PICKS.find((p) => p.id === saved) ?? null
    } catch {
      return null
    }
  },
  set: (target: Target | null) => {
    try {
      if (!target) localStorage.removeItem(scoped(INTENT, hermes))
      else localStorage.setItem(scoped(INTENT, hermes), PICKS.includes(target as ModelPick) ? target.id : JSON.stringify(target))
    } catch {
      // Private mode: no carrying on after a reload, that's all.
    }
  },
})

/** The model typed in by name that's being set up (from before a reload, say), for its card. */
const customOf = (target: Target | null) => (target && 'hf' in target ? (target as HFModel) : null)

class Paused extends Error {}
class Stopped extends Error {}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

/**
 * Drives a setup. `onReady` runs once Hermes has switched to the model.
 * Leaving the screen stops watching, not the download: Hermes keeps going,
 * and coming back picks it up again. `found` is a model typed in by name,
 * which `start` can then set up too.
 */
export function useDeviceSetup(hermes: string | null, onReady: () => Promise<void> | void, found?: HFModel | null) {
  const qc = useQueryClient()
  const h = useMemo(() => at(hermes), [hermes])
  const intent = useMemo(() => intentOn(hermes), [hermes])
  const [setup, setSetup] = useState<DeviceSetup | null>(null)
  const [custom, setCustom] = useState<HFModel | null>(null)
  // What `start` can set up: the picks, one just found, and one found before a reload that's being set up.
  const targets = useRef<Target[]>(PICKS)
  targets.current = [...PICKS, ...[found, custom].filter((m): m is HFModel => Boolean(m))]
  const run = useRef(0)
  const job = useRef<string | null>(null)
  const ready = useRef(onReady)
  ready.current = onReady

  /** Polls a job until it settles, reporting as it goes. */
  const follow = useCallback(async (id: string, pick: Target, token: number): Promise<Job> => {
    job.current = id
    for (;;) {
      if (run.current !== token) throw new Stopped()
      let j: Job
      try {
        j = await h.get<Job>(`${M}/jobs/${id}`)
      } catch (e) {
        // Hermes restarted and forgot its jobs: start that leg again.
        if (e instanceof HermesError && e.status === 404) throw new Stopped('gone')
        await sleep(POLL_MS * 2)
        continue
      }
      if (run.current !== token) throw new Stopped()
      const stage = stageOf(j)
      setSetup((s) => ({
        id: pick.id,
        stage: j.status === 'paused' ? 'paused' : stage,
        // A download's bytes are the model's; the runtime's are its own and not shown.
        done: stage === 'downloading' ? j.done_bytes : (s?.done ?? 0),
        total: stage === 'downloading' ? j.total_bytes : (s?.total ?? null),
        eta: stage === 'downloading' ? (j.eta_seconds ?? null) : null,
        canPause: Boolean(j.can_pause),
      }))
      if (j.status === 'paused') throw new Paused()
      if (j.status === 'error') throw new Error(plainError(j.error))
      if (j.status === 'done') return j
      await sleep(POLL_MS)
    }
  }, [h])

  /** The setup, from wherever it is. Each leg looks for Hermes's job first and only starts one when there's none. */
  const go = useCallback(
    async (pick: Target, resumePaused: boolean) => {
      const token = ++run.current
      intent.set(pick)
      setCustom(customOf(pick))
      setSetup((s) => ({
        id: pick.id,
        stage: s?.id === pick.id && s.stage === 'downloading' ? 'downloading' : 'preparing',
        done: s?.id === pick.id ? s.done : 0,
        total: s?.id === pick.id ? s.total : pick.bytes,
        eta: null,
        canPause: false,
      }))
      const leg = async (existing: Job | undefined, start: () => Promise<{ job_id: string | null }>) => {
        if (existing?.status === 'paused') {
          if (!resumePaused) {
            await follow(existing.job_id, pick, token)
            return
          }
          await h.post(`${M}/download/resume`, { job_id: existing.job_id })
        }
        const id = existing && existing.status !== 'done' ? existing.job_id : (await start()).job_id
        if (id) await follow(id, pick, token)
      }
      try {
        const { jobs } = await h.get<{ jobs: Job[] }>(`${M}/jobs`)
        if ('catalog' in pick.source) {
          // One quickstart does it all; a download started from Hermes's own screens is waited for first.
          const id = pick.source.catalog
          const quick = jobFor(jobs, pick, ['quickstart'])
          const download = jobFor(jobs, pick, ['model-download'])
          if (!quick && download && download.status !== 'done') await leg(download, async () => ({ job_id: null }))
          await leg(quick?.status === 'done' ? undefined : quick, () =>
            h.post<{ job_id: string }>(`${M}/quickstart`, { model_id: id }),
          )
        } else {
          const { repo, file, parts } = pick.source
          const model = stagedId(file)
          let status = await h.get<Status>(`${M}/status`)
          if (needsEngine(status)) {
            const installing = jobs.find(
              (j) => j.kind === 'runtime-install' && (j.status === 'running' || j.status === 'paused'),
            )
            try {
              await leg(installing, () => h.post<{ job_id: string }>(`${M}/runtime/install`, {}))
            } catch (e) {
              // A better engine that won't install leaves the one that runs.
              if (!status.runtime_installed || e instanceof Stopped || e instanceof Paused) throw e
            }
            status = await h.get<Status>(`${M}/status`)
          }
          if (!status.models.some((m) => m.id === model)) {
            const downloading = jobFor(jobs, pick, ['model-download'])
            await leg(downloading?.status === 'done' ? undefined : downloading, () =>
              h.post<{ job_id: string | null }>(`${M}/download-browsed`, { repo, paths: parts ?? [file] }),
            )
          }
          if (run.current !== token) return
          setSetup((s) => s && { ...s, stage: 'starting', done: s.total ?? s.done, eta: null, canPause: false })
          await leg(undefined, () => h.post<{ job_id: string }>(`${M}/activate`, { model_id: model }))
        }
        if (run.current !== token) return
        intent.set(null)
        job.current = null
        setSetup((s) => s && { ...s, stage: 'ready', done: s.total ?? s.done, eta: null, canPause: false })
        void qc.invalidateQueries({ queryKey: localRuntimeKey(hermes) })
        await ready.current()
      } catch (e) {
        if (e instanceof Stopped) {
          // Hermes lost the job (it restarted): go again from what's there.
          if (e.message === 'gone' && run.current === token) return void go(pick, true)
          return
        }
        if (run.current !== token) return
        if (e instanceof Paused) return
        setSetup((s) => ({
          id: pick.id,
          stage: 'error',
          done: s?.done ?? 0,
          total: s?.total ?? null,
          eta: null,
          canPause: false,
          error: e instanceof HermesError ? plainError(e.message) : e instanceof Error ? e.message : plainError(null),
        }))
      }
    },
    [follow, qc, h, intent, hermes],
  )

  const start = useCallback(
    (id: string) => {
      const pick = targets.current.find((p) => p.id === id)
      if (pick) void go(pick, true)
    },
    [go],
  )

  const pause = useCallback(async () => {
    if (job.current) await h.post(`${M}/download/pause`, { job_id: job.current }).catch(() => {})
  }, [h])

  const resume = useCallback(() => {
    const pick = targets.current.find((p) => p.id === setup?.id)
    if (pick) void go(pick, true)
  }, [go, setup?.id])

  /** Stops the download (what's there is kept, so choosing it again picks up where it left off) and forgets the setup. */
  const cancel = useCallback(async () => {
    run.current++
    intent.set(null)
    const id = job.current
    job.current = null
    setSetup(null)
    setCustom(null)
    if (id) await h.post(`${M}/download/pause`, { job_id: id }).catch(() => {})
  }, [h, intent])

  // Coming back: a setup under way (a Hermes job for one of the picks, or one this browser asked for) shows again.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const wanted = intent.get()
      const jobs = await h
        .get<{ jobs: Job[] }>(`${M}/jobs`)
        .then((r) => r.jobs)
        .catch(() => null)
      if (cancelled || !jobs) return
      const live = (j: Job | undefined) => j?.status === 'running' || j?.status === 'paused'
      const kinds = ['quickstart', 'model-download', 'model-activate']
      const active = [...PICKS, ...(wanted ? [wanted] : [])].find((p) => live(jobFor(jobs, p, kinds)))
      const installing = jobs.some((j) => j.kind === 'runtime-install' && live(j))
      const pick = active ?? wanted
      if (!pick) return
      if (!active && !installing) {
        // Asked for before a reload, with nothing running now: carry on unless it's done already.
        const status = await h.get<Status>(`${M}/status`).catch(() => null)
        const done = !status || 'catalog' in pick.source || status.active_model_id === stagedId(pick.source.file)
        if (done) return intent.set(null)
      }
      if (!cancelled) void go(pick, false)
    })()
    return () => {
      cancelled = true
      run.current++
    }
  }, [go])

  return { setup, custom, start, pause, resume, cancel }
}

// ── Any model on Hugging Face, by name ──────────────────────────────────────

export type FindModel = {
  /** What was last looked up. */
  query: string
  finding: boolean
  model: HFModel | null
  error: string | null
}

/**
 * Looks a model up by what someone typed: Hermes lists the repo's files
 * (Hugging Face is asked by Hermes, never by the browser), and local-hf.ts
 * picks one for what's free right now.
 */
export function useFindModel(hermes: string | null) {
  const h = useMemo(() => at(hermes), [hermes])
  const [state, setState] = useState<FindModel>({ query: '', finding: false, model: null, error: null })
  const latest = useRef(0)
  const find = useCallback(async (query: string) => {
    const token = ++latest.current
    const settle = (next: Partial<FindModel>) =>
      latest.current === token && setState((s) => ({ ...s, finding: false, ...next }))
    setState((s) => ({ ...s, query, finding: true, error: null }))
    const ref = parseModelRef(query)
    if (!ref) return settle({ error: lookupError('unreadable') })
    try {
      const [{ files }, hw, status, narrows] = await Promise.all([
        h.get<{ files: FileGroup[] }>(`${M}/search/files?repo=${encodeURIComponent(ref.repo)}`),
        h.get<HardwareRow>(`${M}/hardware`),
        h.get<Status>(`${M}/status`),
        narrowsWindows(h),
      ])
      const hardware = hardwareOf(hw, narrows, status.runtime_backend ?? null)
      const choice = pickFile(files ?? [], ref, hardware)
      if ('error' in choice) return settle({ error: lookupError(choice.error, ref) })
      settle({ model: hfModel(ref.repo, choice, hardware, new Set(status.models.map((m) => m.id))) })
    } catch (e) {
      const status = e instanceof HermesError ? e.status : 0
      const message = e instanceof Error ? e.message : ''
      settle({ error: lookupError({ status, message: status === 0 && !message ? 'Can’t reach Hermes.' : message }) })
    }
  }, [h])
  return { ...state, find }
}

// ── Removing downloaded models ──────────────────────────────────────────────

export type Downloaded = { id: string; bytes: number }

/** The models on a Hermes's machine, with their size on disk. */
export function useDownloaded(hermes: string | null, enabled = true) {
  return useQuery({
    queryKey: [...localRuntimeKey(hermes), 'downloaded'],
    enabled,
    staleTime: 30_000,
    queryFn: async (): Promise<Downloaded[]> =>
      (await at(hermes).get<Status>(`${M}/status`)).models.map((m) => ({ id: m.id, bytes: m.size_bytes })),
  })
}

/** How Hermes spells its own runtime in a profile's provider. */
export const LOCAL_PROVIDER = /^llama[.-]?cpp$/i

/**
 * Deletes downloaded models. Every agent thinking with one moves off it first
 * (models.ts `moveOff`), then each is let go from memory and its files are
 * deleted. Returns the bytes freed.
 */
export async function removeDownloaded(hermes: string | null, ids: string[]) {
  const h = at(hermes)
  const gone = new Set(ids)
  const [status, profiles] = await Promise.all([h.get<Status>(`${M}/status`), listProfiles({}, hermes)])
  const using = profiles.filter(
    (p) => LOCAL_PROVIDER.test(String(p.provider ?? '')) && gone.has(String(p.model ?? '')),
  )
  for (const p of using) await moveOff(hermes, gone, p.is_default ? undefined : p.name)
  let freed = 0
  for (const id of ids) {
    // Not in memory, or the server's off: nothing to let go of.
    if (status.loaded_models?.[id]) await h.post(`${M}/eject`, { model_id: id }).catch(() => {})
    try {
      await h.delete(`${M}/models/${encodeURIComponent(id)}`)
    } catch (e) {
      // Gone already is what was wanted.
      if (!(e instanceof HermesError && e.status === 404)) throw e
    }
    freed += status.models.find((m) => m.id === id)?.size_bytes ?? 0
  }
  return freed
}
