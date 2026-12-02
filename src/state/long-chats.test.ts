import { describe, expect, it } from 'vitest'
import { LIGHT, murmurCompression } from './long-chats'

describe('long chats', () => {
  it('summarize sooner and trim old tool results on an agent left on Hermes’s own settings', () => {
    expect(murmurCompression(undefined)).toEqual({ threshold_tokens: 128_000, proactive_prune_tokens: 48_000 })
    // How Hermes's own example config writes them: off.
    expect(murmurCompression({ threshold: 0.5, threshold_tokens: null, proactive_prune_tokens: 0 })).toEqual(LIGHT)
  })

  it('keep what someone set', () => {
    expect(murmurCompression({ threshold_tokens: 200_000, proactive_prune_tokens: 64_000 })).toBeNull()
    expect(murmurCompression({ threshold_tokens: 90_000 })).toEqual({ proactive_prune_tokens: 48_000 })
    // YAML that quoted it.
    expect(murmurCompression({ threshold_tokens: '100000', proactive_prune_tokens: 48_000 })).toBeNull()
  })

  it('start an agent out the way its main agent works', () => {
    const main = { threshold_tokens: 120_000, proactive_prune_tokens: 0 }
    expect(murmurCompression(undefined, main)).toEqual({ threshold_tokens: 120_000, proactive_prune_tokens: 48_000 })
    expect(murmurCompression({ threshold_tokens: 150_000 }, main)).toEqual({ proactive_prune_tokens: 48_000 })
    expect(murmurCompression({}, 'junk')).toEqual(LIGHT)
  })
})
