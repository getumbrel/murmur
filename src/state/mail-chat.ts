// Email in a chat (state/mail.ts has the account): what the agent's email
// tools hand back. The approval before a send is in shared/mail-approval.ts.

/**
 * A mail tool's result as data. Search and read results arrive inside the
 * boundary Hermes puts around outside content (the mail was written by its
 * sender); this takes the JSON out of it. Null when there's nothing to read.
 */
export function readMailResult<T = Record<string, unknown>>(result: unknown): T | null {
  if (result && typeof result === 'object') return result as T
  if (typeof result !== 'string') return null
  const inner = result.match(/^<untrusted_tool_result[^>]*>\n[^\n]*\n\n([\s\S]*)\n<\/untrusted_tool_result>\s*$/)
  try {
    return JSON.parse(inner ? inner[1] : result) as T
  } catch {
    return null
  }
}
