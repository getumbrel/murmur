import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { CodeField, type CodeFieldProps } from './code'
import { scanWords } from './words'

/** What's said, as it reads: the markup without its tags. */
const read = (html: string) => html.replace(/<[^>]+>/g, '')
const said = (props: Partial<CodeFieldProps> = {}) =>
  renderToStaticMarkup(
    <CodeField
      field={{ current: null }}
      value="murmur://anywhere/…"
      onChange={() => {}}
      busy
      device="phone"
      {...props}
    />,
  )

describe('the line under the code', () => {
  it('says nothing while its Murmur answers as quickly as usual', () => {
    expect(read(said())).not.toContain('Still connecting')
  })
  it('says quietly, once its Murmur has been a while, that it’s still connecting, for a screen reader too', () => {
    const html = said({ slow: true })
    expect(read(html)).toContain(scanWords.still)
    // A sentence to a line where both don't fit: never a word or two left alone on the last.
    expect(html).toContain('<span class="inline-block">This can take up to a minute.</span>')
    expect(html).toContain('text-ink-2')
    expect(html).not.toContain('text-danger')
    expect(html).toContain('aria-live="polite"')
    // (The field isn't ringed: nothing's wrong with the code.)
    expect(html).not.toContain('aria-invalid="true"')
  })
  it('gives way to what went wrong, in the same place', () => {
    const html = said({ slow: true, problem: 'unreachable', busy: false })
    expect(read(html)).not.toContain('Still connecting')
    expect(html).toContain('Couldn’t reach your Murmur')
    expect(html).toContain('text-danger')
    expect(html).toContain('aria-invalid="true"')
  })
})
