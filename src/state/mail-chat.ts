// Email in a chat (state/mail.ts has the account): the agent's email tools,
// the approval Hermes asks for before a send, and the tools' results. Pure,
// so chat labels and approval cards can use it anywhere.

export const MAIL_TOOLS = ['email_search', 'email_read', 'email_draft', 'email_send'] as const
export type MailTool = (typeof MAIL_TOOLS)[number]
export const isMailTool = (name: string): name is MailTool => (MAIL_TOOLS as readonly string[]).includes(name)

export { isSendApproval, readSendApproval, SEND_APPROVAL_PREFIX, type SendApproval } from '@shared/mail-approval.ts'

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
