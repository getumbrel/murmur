// What Hermes downloads along with a model from outside its catalog, as most of the ones Murmur offers
// are: a vision add-on, which it sees pictures through, or a draft head, which makes it quicker. It does
// since 1.0.8, and they're big: 672 MB for Qwen3.5 4B, 1.4 GB for Qwen3.8 27B.
//
// Hermes leaves them when the model is deleted, where nothing shows them. So Murmur counts them with the
// model, and removes them with it. Umbrel's Hermes removes them itself.
// (docs/hermes/workarounds.md, "What came with a model".)

import type { At } from '@/hermes/at'
import { HermesError } from '@/hermes/rest'
import { unquanted } from './local-hf'

export type Extra = { name: string; path: string; bytes: number }

type Listing = { path: string; entries: { name: string; path: string; size: number | null }[] }

/** All that came with the models Hermes keeps in `folder`. None where it won't show its files. */
export async function extrasIn(h: At, folder: string | undefined): Promise<Extra[]> {
  if (!folder) return []
  const listing = await h.get<Listing>(`/api/files?path=${encodeURIComponent(`${folder}/assets`)}`).catch(() => null)
  if (!listing) return []
  // A link's path is where it leads, and deleting that would delete a file somewhere else.
  const here = (f: Listing['entries'][number]) =>
    f.path.startsWith(listing.path) && f.path.slice(listing.path.length + 1) === f.name
  return listing.entries.filter(here).map((f) => ({ name: f.name, path: f.path, bytes: f.size ?? 0 }))
}

const vision = (e: Extra) => /[-_.]mmproj[-_.]/i.test(e.name)

/**
 * The ones that go with a model when it's removed, while the others `here` stay. Hermes names each after
 * its model: "Qwen3.5-4B-Q4_K_M.mmproj-F16.gguf". Where a model's name doesn't end in its quant there's
 * no telling, so they're left: "Qwen3-VL-8B.mmproj-Q8_0.gguf" can be a file of the person's own.
 */
export function extrasOf(model: string, here: string[], extras: Extra[]): Extra[] {
  if (unquanted(model) === model) return []
  const its = (m: string) => extras.filter((e) => e.name.startsWith(`${m}.`))
  // Hermes lets a model see through another size's when it has none of its own.
  const borrows = (m: string) => unquanted(m) === unquanted(model) && !its(m).some(vision)
  const kept = here
    .filter((m) => m !== model)
    .flatMap((m) => [...its(m), ...(borrows(m) ? its(model).filter(vision) : [])])
  return its(model).filter((e) => !kept.includes(e))
}

export const bytesOf = (extras: Extra[]) => extras.reduce((sum, e) => sum + e.bytes, 0)

/** Deletes them, and says how much that freed. One that won't go is left: its model is gone by then. */
export async function removeExtras(h: At, extras: Extra[]) {
  const freed = extras.map(async (e) => {
    try {
      await h.delete('/api/files', { path: e.path })
    } catch (error) {
      // Umbrel's Hermes was first.
      if (!(error instanceof HermesError && error.status === 404)) return 0
    }
    return e.bytes
  })
  return (await Promise.all(freed)).reduce((sum, bytes) => sum + bytes, 0)
}
