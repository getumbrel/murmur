import { describe, expect, it } from 'vitest'
import { modelLine } from './plus-item'

describe('the model row in +', () => {
  it('names the model as the chip does', () => {
    expect(modelLine('gpt-6.1-sol', 'auto', true)).toBe('GPT‑6.1 Sol')
    expect(modelLine('anthropic/claude-opus-5', 'deep', true)).toBe('Claude Opus 5 · Deep')
  })
  it('waits while the model is being read, then points the way when there is none', () => {
    expect(modelLine(undefined, 'auto', false)).toBeUndefined()
    expect(modelLine(undefined, 'deep', true)).toBe('Choose a model')
  })
})
