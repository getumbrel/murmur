import { describe, expect, it, vi } from 'vitest'

vi.mock('@/hermes/gateway', () => ({ rpc: vi.fn(), untilThere: (_hermes: string | null, send: () => Promise<unknown>) => send() }))

const { fileName, isText, photoBudget, sniff, uploadError, uploadToGroup, wireType, GROUP_LIMITS } =
  await import('./group-files')
const { rpc } = (await import('@/hermes/gateway')) as unknown as { rpc: ReturnType<typeof vi.fn> }

const bytes = (...b: (number | string)[]) =>
  new Uint8Array(b.flatMap((x) => (typeof x === 'string' ? [...x].map((c) => c.charCodeAt(0)) : [x])))
const file = (name: string, size: number, type: string) => new File([new Uint8Array(size)], name, { type })

describe('what a group file is', () => {
  it('knows the pictures and PDFs Hermes knows, by their first bytes', () => {
    expect(sniff(bytes(0x89, 'PNG', 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBe('image/png')
    expect(sniff(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg')
    expect(sniff(bytes('GIF89a'))).toBe('image/gif')
    expect(sniff(bytes('BM', 0, 0))).toBe('image/bmp')
    expect(sniff(bytes('RIFF', 1, 2, 3, 4, 'WEBPVP8 '))).toBe('image/webp')
    expect(sniff(bytes('%PDF-1.7'))).toBe('application/pdf')
    expect(sniff(bytes('hello'))).toBeUndefined()
    expect(sniff(bytes())).toBeUndefined()
  })

  it('goes up as what its bytes are, not what it was called', () => {
    // A JPEG saved as .png.
    expect(wireType('image/png', 'image/jpeg', false)).toEqual({ kind: 'image', mime: 'image/jpeg' })
    expect(wireType('', 'application/pdf', false)).toEqual({ kind: 'pdf', mime: 'application/pdf' })
    expect(wireType('application/vnd.ms-excel', undefined, false)).toEqual({
      kind: 'file',
      mime: 'application/vnd.ms-excel',
    })
    expect(wireType('text/csv; charset=utf-8', undefined, true)).toEqual({ kind: 'file', mime: 'text/csv' })
  })

  it('goes as plain bytes where its type would be turned away', () => {
    const plain = { kind: 'file', mime: 'application/octet-stream' }
    // Pictures Hermes doesn't look at, and a PDF that isn't one.
    expect(wireType('image/heic', undefined, false)).toEqual(plain)
    expect(wireType('image/svg+xml', undefined, true)).toEqual(plain)
    expect(wireType('application/pdf', undefined, false)).toEqual(plain)
    // Text that isn't UTF-8, no type at all, and one Hermes can't read.
    expect(wireType('text/plain', undefined, false)).toEqual(plain)
    expect(wireType('', undefined, false)).toEqual(plain)
    expect(wireType('weird type', undefined, false)).toEqual(plain)
  })

  it('takes words as text only when they’re UTF-8 with no NUL', () => {
    expect(isText(new TextEncoder().encode('Grüße, 🌍'))).toBe(true)
    expect(isText(bytes(0x48, 0xe9, 0x6c))).toBe(false)
    expect(isText(bytes('a', 0, 'b'))).toBe(false)
  })

  it('has a name Hermes takes: one line, no folders, not too long', () => {
    expect(fileName('Holiday.jpg', 'file')).toBe('Holiday.jpg')
    expect(fileName('a/b\\c.txt', 'file')).toBe('a-b-c.txt')
    expect(fileName('two\nlines.txt', 'file')).toBe('twolines.txt')
    expect(fileName('  ', 'photo.jpeg')).toBe('photo.jpeg')
    expect(fileName('..', 'file')).toBe('file')
    const long = fileName(`${'x'.repeat(300)}.docx`, 'file')
    expect([...long]).toHaveLength(255)
    expect(long.endsWith('.docx')).toBe(true)
  })
})

describe('what one message can carry', () => {
  it('lets photos be as large as a file when there’s room', () => {
    expect(photoBudget([file('a.jpg', 9e6, 'image/jpeg')])).toBe(GROUP_LIMITS.each)
    expect(photoBudget([file('a.pdf', 9e6, 'application/pdf')])).toBe(GROUP_LIMITS.each)
  })

  it('shares out what the other files leave between the photos', () => {
    const photos = Array.from({ length: 8 }, (_, i) => file(`p${i}.jpg`, 5e6, 'image/jpeg'))
    expect(photoBudget(photos)).toBe(3_125_000)
    expect(photoBudget([file('a.pdf', 20e6, 'application/pdf'), ...photos.slice(0, 2)])).toBe(2_500_000)
  })
})

describe('a file that didn’t go', () => {
  it('says what Hermes said no to, and leaves the connection to the usual words', () => {
    expect(uploadError({ code: 5121, message: 'room attachment quota exceeded' }, 'a.jpg')).toBe(
      'This group can’t take any more files.',
    )
    expect(uploadError({ code: 5121, message: 'nope' }, 'a.jpg')).toBe('“a.jpg” couldn’t be sent to the group.')
    expect(uploadError(new Error('socket closed'), 'a.jpg')).toBeUndefined()
  })
})

describe('sending a file to a group', () => {
  it('goes up as what it is, in one piece, and comes back as the manifest a message names', async () => {
    rpc.mockResolvedValueOnce({
      attachment_id: 'att_1',
      kind: 'pdf',
      name: 'Lease.pdf',
      size: 9,
      mime: 'application/pdf',
      sha256: 'x',
      state: 'uploaded',
      created_at: 1,
      idempotent: false,
    })
    // Named like a picture by the browser, but it's a PDF.
    const pdf = new File(['%PDF-1.7\n'], 'Lease.pdf', { type: 'image/png' })
    expect(await uploadToGroup('murmur-room', 'm-1-0', pdf, GROUP_LIMITS.each)).toEqual({
      attachment_id: 'att_1',
      kind: 'pdf',
      name: 'Lease.pdf',
      size: 9,
      mime: 'application/pdf',
    })
    const [method, params, timeout, hermes, valid] = rpc.mock.calls[0]
    expect(hermes).toBeNull()
    expect(valid()).toBe(true)
    expect(method).toBe('groups.attachment.upload')
    expect(params).toEqual({
      room_id: 'murmur-room',
      upload_id: 'm-1-0',
      kind: 'pdf',
      name: 'Lease.pdf',
      mime: 'application/pdf',
      data_base64: btoa('%PDF-1.7\n'),
    })
    expect(timeout).toBe(120_000)
  })
})
