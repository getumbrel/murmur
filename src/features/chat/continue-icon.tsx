import { MessageSquareShare } from 'lucide-react'

/**
 * "Continue in a new chat": a chat with an arrow leading out of it, to
 * somewhere else. (Not a fork in a road: nothing here is a branch.)
 */
export function ContinueIcon() {
  return <MessageSquareShare size={17} strokeWidth={1.75} aria-hidden />
}
