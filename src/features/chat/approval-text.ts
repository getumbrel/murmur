// The same card the phone reads, with the page’s step label when a plugin gives no reason.

import { approvalText as card, type Request } from '@shared/approval-text.ts'
import { toolLabel } from './tool-labels'

export { detailOf, isCallTo, summarize, toolAsked, type ApprovalText, type ToolCall } from '@shared/approval-text.ts'

export const approvalText = (request: Request) => card(request, (name) => toolLabel(name).label)
