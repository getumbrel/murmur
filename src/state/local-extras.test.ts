import { describe, expect, it, vi } from 'vitest'
import type { At } from '@/hermes/at'
import { HermesError } from '@/hermes/rest'
import { bytesOf, extrasIn, extrasOf, removeExtras, type Extra } from './local-extras'

const Q4 = 'Qwen3.5-9B-Q4_K_M'
const Q6 = 'Qwen3.5-9B-Q6_K'
const BIG = 'Qwen3.8-27B-UD-Q3_K_XL'
const DIR = '/opt/data/models/assets'

const extra = (name: string, bytes = 100): Extra => ({ name, path: `${DIR}/${name}`, bytes })
const names = (extras: Extra[]) => extras.map((e) => e.name)

describe('what came with a model', () => {
  const all = [
    extra(`${Q4}.mmproj-F16.gguf`),
    extra(`${Q6}.mmproj-F16.gguf`),
    extra(`${BIG}.mmproj-F16.gguf`),
    extra(`${BIG}.mtp-Qwen3.8-27B-Q4_0.gguf`),
  ]

  it('is what Hermes named after it', () => {
    const here = [Q4, Q6, BIG, 'Qwen3.5-4B-Q4_K_M']
    expect(names(extrasOf(Q4, here, all))).toEqual([`${Q4}.mmproj-F16.gguf`])
    expect(names(extrasOf(BIG, here, all))).toEqual([`${BIG}.mmproj-F16.gguf`, `${BIG}.mtp-Qwen3.8-27B-Q4_0.gguf`])
    expect(extrasOf('Qwen3.5-4B-Q4_K_M', here, all)).toEqual([])
    // As mradermacher names them.
    const dotted = extra('Qwen3-VL-8B.Q4_K_M.Qwen3-VL-8B.mmproj-Q8_0.gguf')
    expect(extrasOf('Qwen3-VL-8B.Q4_K_M', [], [dotted])).toEqual([dotted])
  })

  it('isn’t the catalog’s, which Hermes removes itself, or a file of the person’s own', () => {
    const others = [
      extra('mmproj-Qwen3.8-27B-BF16.gguf'),
      extra('Qwen3.8-27B-DFlash2-Q4_K_M.gguf'),
      extra('mmproj-F16.gguf'),
      extra('Qwen3.8-27B.mmproj-Q8_0.gguf'),
    ]
    for (const model of [BIG, 'Qwen3.8-27B', 'Qwen3.8-27B-UD-Q4_K_XL']) expect(extrasOf(model, [], others)).toEqual([])
  })

  it('stays while another size of the model sees through it', () => {
    // From before Hermes fetched any: it has none of its own, and Hermes lends it this one.
    const lent = [extra(`${Q6}.mmproj-F16.gguf`), extra(`${Q6}.mtp-Qwen3.5-9B-Q8_0.gguf`)]
    expect(names(extrasOf(Q6, [Q4], lent))).toEqual([`${Q6}.mtp-Qwen3.5-9B-Q8_0.gguf`])
    expect(extrasOf(Q6, [BIG], lent)).toEqual(lent)
    // Both removed at once.
    expect(extrasOf(Q6, [], lent)).toEqual(lent)
  })

  it('is never another model’s, whatever that’s called', () => {
    const imatrix = extra(`${Q4}.imatrix-Q4_K_M.mmproj-F16.gguf`)
    expect(names(extrasOf(Q4, [`${Q4}.imatrix-Q4_K_M`], [...all, imatrix]))).not.toContain(imatrix.name)
  })
})

describe('on Hermes’s machine', () => {
  const file = (name: string, path = `${DIR}/${name}`) => ({ name, path, is_directory: false, size: 672 })

  it('reads them from the folder beside the models, but follows no link out of it', async () => {
    const get = vi.fn(async () => ({
      path: DIR,
      entries: [file(`${Q4}.mmproj-F16.gguf`), file(`${Q6}.mmproj-F16.gguf`, `/mine/${Q6}.mmproj-F16.gguf`)],
    }))
    const found = await extrasIn({ get } as unknown as At, '/opt/data/models')
    expect(get).toHaveBeenCalledWith(`/api/files?path=${encodeURIComponent(DIR)}`)
    expect(found).toEqual([extra(`${Q4}.mmproj-F16.gguf`, 672)])
    expect(bytesOf(found)).toBe(672)
  })

  it('reads them on Windows too', async () => {
    const path = 'C:\\Users\\sam\\.hermes\\models\\assets'
    const name = `${Q4}.mmproj-F16.gguf`
    const get = async () => ({ path, entries: [file(name, `${path}\\${name}`)] })
    expect(names(await extrasIn({ get } as unknown as At, 'C:\\Users\\sam\\.hermes\\models'))).toEqual([name])
  })

  it('finds none where there are none, or where Hermes won’t show its files', async () => {
    for (const status of [404, 403]) {
      const get = async () => Promise.reject(new HermesError(status, 'no'))
      expect(await extrasIn({ get } as unknown as At, '/opt/data/models')).toEqual([])
    }
    expect(await extrasIn({} as At, undefined)).toEqual([])
  })

  it('counts as freed what’s gone, whoever removed it, and leaves what won’t go', async () => {
    const answers: Record<string, () => Promise<unknown>> = {
      ours: async () => ({ ok: true }),
      // Umbrel's Hermes removes them with the model.
      gone: () => Promise.reject(new HermesError(404, 'Path not found')),
      stuck: () => Promise.reject(new HermesError(500, 'Could not delete path')),
    }
    const h = { delete: (_: string, body: { path: string }) => answers[body.path.split('/').at(-1)!]() }
    const extras = [extra('ours', 1), extra('gone', 20), extra('stuck', 300)]
    expect(await removeExtras(h as unknown as At, extras)).toBe(21)
  })
})
