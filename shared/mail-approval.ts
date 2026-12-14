// How to recognize a send and read its preview. It always needs the whole card.

/** Approvals for a send carry this pattern key (the rest names the message). */
export const SEND_APPROVAL_PREFIX = 'plugin_rule:murmur-mail-send:'

export const isSendApproval = (patternKeys: readonly string[] | undefined) =>
  !!patternKeys?.some((k) => k.startsWith(SEND_APPROVAL_PREFIX))

export type SendApproval = { from: string; to: string[]; cc: string[]; bcc: string[]; subject: string; body: string }

const list = (line: string | undefined) => (line ? line.split(/,\s*(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((s) => s.trim()).filter(Boolean) : [])

/**
 * The email an approval asks to send, from its description (the plugin
 * writes it as "Send an email from …", then To:, Cc:, Bcc: and Subject: lines,
 * a blank line, and the text). Null when it isn't one.
 */
export function readSendApproval(description: string | undefined): SendApproval | null {
  const text = description ?? ''
  const head = text.match(/^Send an email from (.+)\n/)
  if (!head) return null
  const [top, ...rest] = text.split('\n\n')
  const field = (name: string) => top.match(new RegExp(`^${name}: (.*)$`, 'm'))?.[1]
  const subject = field('Subject') ?? ''
  const body = rest.join('\n\n')
  return {
    from: head[1].trim(),
    to: list(field('To')),
    cc: list(field('Cc')),
    bcc: list(field('Bcc')),
    subject: subject === '(no subject)' ? '' : subject,
    body: body === '(no text)' ? '' : body,
  }
}

/** Who an address is ("Priya Raman <priya@…>" → "Priya Raman", "sam@…" → "sam"). */
export function personOf(address: string) {
  const named = /^\s*"?([^"<]*?)"?\s*<([^>]*)>\s*$/.exec(address)
  const name = named?.[1].trim()
  if (name) return name
  const bare = (named?.[2] ?? address).trim()
  return bare.split('@')[0] || bare
}

/** "Priya Raman", "Priya and Sam", "Priya and 2 others". */
export function peopleOf(addresses: unknown) {
  const list = (Array.isArray(addresses) ? addresses : typeof addresses === 'string' ? addresses.split(',') : [])
    .filter((a): a is string => typeof a === 'string' && !!a.trim())
    .map(personOf)
  if (list.length <= 1) return list[0]
  const first = (n: string) => n.split(/\s+/)[0]
  if (list.length === 2) return `${first(list[0])} and ${first(list[1])}`
  return `${first(list[0])} and ${list.length - 1} others`
}
