import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { Scanner, type ScannerProps } from './scanner'
import { scanWords } from './words'

const said = (props: Partial<ScannerProps> = {}) =>
  renderToStaticMarkup(<Scanner stream={undefined} onBack={() => {}} onCode={() => {}} connecting {...props} />)

describe('the camera’s screen, while a code it caught is shown to its Murmur', () => {
  it('says it’s connecting, and nothing under the window while the answer comes as quickly as usual', () => {
    const html = said()
    expect(html).toContain(scanWords.connecting)
    expect(html).not.toContain(scanWords.stillScan)
  })
  it('says under the window how long it can take, once its Murmur has been a while, where a screen reader hears it', () => {
    const html = said({ slow: true })
    expect(html).toContain(scanWords.connecting)
    expect(html).toMatch(new RegExp(`aria-live="polite"[^>]*><p[^>]*>${scanWords.stillScan}</p>`))
  })
  it('says nothing more once it’s in', () => {
    expect(said({ slow: true, joined: true })).not.toContain(scanWords.stillScan)
  })
})
