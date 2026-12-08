import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, on } from '@/hermes/rest'
import { rpc } from '@/hermes/gateway'
import { setThinkingDefault } from '@/hermes/compat'
import { serviceName } from './names'
import { planUsage, restingUntil, type PlanUsage } from '@/state/limits'

export type ModelPick = { model: string; provider: string }

// Hermes answers a plain /api/model/options from each provider's model list
// as it last saw it (kept on disk for an hour) and only refreshes stale lists
// in the background, so a first look can miss models a service added since:
// the newest ChatGPT ones, say. The first time each list is shown, Murmur also
// asks Hermes to fetch them fresh, then shows what came back.
const freshened = new Set<string>()

/** Ask Hermes once per page load to fetch a list's models fresh, then reload it. `hermes` for a path that names no agent. */
export function freshenModels(path: string, reload: () => void, hermes?: string | null) {
  const key = hermes ? `${hermes} ${path}` : path
  if (freshened.has(key)) return
  freshened.add(key)
  const join = path.includes('?') ? '&' : '?'
  void api.get(`${path}${join}refresh=true`, hermes === undefined ? undefined : on(hermes)).then(reload, () => freshened.delete(key))
}

export type ModelGroup = {
  provider: string
  name: string
  /** When it's back, while the whole service is resting after hitting its limit. */
  resting?: Date
  /** How much of its plan is left, when Hermes knows. */
  plan?: PlanUsage | null
  /** `resting`: just this model is waiting out a limit. */
  models: { id: string; reasoning: boolean; resting?: Date }[]
}

type Options = {
  model?: string
  provider?: string
  providers: {
    slug: string
    name: string
    authenticated?: boolean
    models: string[]
    capabilities?: Record<string, { reasoning?: boolean }>
    usage?: unknown
    limit?: unknown
  }[]
}

/** Every model this agent can use right now, grouped by the service it comes from. */
export function useModelOptions(profile: string | undefined) {
  const qc = useQueryClient()
  return useQuery({
    queryKey: ['model-options', profile],
    enabled: Boolean(profile),
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const path = `/api/model/options?profile=${encodeURIComponent(profile!)}`
      const res = await api.get<Options>(path)
      freshenModels(path, () => void qc.invalidateQueries({ queryKey: ['model-options', profile] }))
      const groups: ModelGroup[] = res.providers
        // "moa" is a virtual blend of other models, not something to pick.
        .filter((p) => p.slug !== 'moa' && p.authenticated !== false && p.models.length > 0)
        .map((p) => ({
          provider: p.slug,
          name: serviceName(p.slug, p.name),
          resting: restingUntil(p.limit),
          plan: planUsage(p.usage),
          models: p.models.map((id) => ({
            id,
            reasoning: p.capabilities?.[id]?.reasoning !== false,
            resting: restingUntil(p.limit, id),
          })),
        }))
      const current: ModelPick | undefined = res.model && res.provider ? { model: res.model, provider: res.provider } : undefined
      return { groups, current }
    },
  })
}

/** The agent's own thinking level, which "Auto" means. */
export function useThinkingDefault(profile: string | undefined) {
  return useQuery({
    queryKey: ['thinking-default', profile],
    enabled: Boolean(profile),
    staleTime: 5 * 60_000,
    queryFn: async () => (await rpc<{ value?: string }>('config.get', { profile, key: 'reasoning' })).value ?? 'medium',
  })
}

/** Make a model (and optionally a thinking level) the default for an agent's new chats. */
export function useSetAgentDefault(profile: string) {
  const qc = useQueryClient()
  return async (pick: ModelPick, effort?: string) => {
    const body = { scope: 'main', profile, ...pick }
    const res = await api.post<{ ok?: boolean; confirm_required?: boolean }>('/api/model/set', body)
    if (res.confirm_required) await api.post('/api/model/set', { ...body, confirm_expensive_model: true })
    if (effort) await setThinkingDefault(profile, effort)
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['model-options', profile] }),
      qc.invalidateQueries({ queryKey: ['thinking-default', profile] }),
      qc.invalidateQueries({ queryKey: ['agents'] }),
    ])
  }
}
