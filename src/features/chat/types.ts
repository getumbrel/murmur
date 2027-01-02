// View model for a conversation. The Hermes event stream is folded into this
// shape by the chat store; components render it and never see wire types.

import type { ApprovalChoice, CardPayment } from '@shared/approval-text.ts'
import type { BrowserApproval } from '@shared/browser-approval.ts'
import type { LiveAsk } from '@shared/live.ts'
import type { SecretAsk } from '@shared/notes.ts'
import type { Told } from '@shared/projects.ts'
import type { Found } from '@/features/umbrel/finds'
import type { Shot } from '@/features/machine/shots'
import type { SendApproval } from '@shared/mail-approval.ts'
import type { RoutineApproval, Suggestion } from '@shared/routine-approval.ts'
import type { WriteApproval } from '@shared/write-approval.ts'
import type { RoomRef } from '@/features/media/files'

export type Speaker = { id: string; name: string; hue: number }

export type { ApprovalChoice, CardPayment } from '@shared/approval-text.ts'

export type ClarifyQuestion = {
  qid: string
  question: string
  choices?: string[]
  multi?: boolean
}

/** A message of yours. */
export type Yours = Extract<ChatItem, { kind: 'user' }>

/** A file the person sent: an image (shown as a thumbnail) or any other file (a chip). */
export type UserAttachment =
  | {
      kind: 'image'
      name: string
      /** On the Hermes host. */ path?: string
      /** Already in the browser. */ url?: string
      /** Kept by a group, with the message it came with. */ room?: RoomRef
    }
  | {
      kind: 'file'
      name: string
      path?: string
      room?: RoomRef
      size?: number
      /** How far along it is going up to Hermes, from 0 to 1. Only while it is. */
      progress?: number
      /** On its way to Hermes, with no telling how far along (a group's file goes in one piece). */
      sending?: boolean
    }

export type ChatItem =
  | {
      kind: 'user'
      id: string
      text: string
      /** Image URLs (older shape; prefer `attachments`). */
      images?: string[]
      attachments?: UserAttachment[]
      at: number
      /** Not with Hermes yet: on its way, or waiting for the connection. */
      pending?: boolean
      /** A correction whose acknowledgement was lost. Only a newer row can confirm it. */
      checkingAfter?: number
      /** Seconds the preceding reply ran before this message changed its course. */
      stoppedAfter?: number
      /** Hermes's row id for this message once it's saved: lets you edit and resend it. */
      rowId?: number
      /** What it was sent under, as Hermes has it: each name, where Hermes answered several messages as one. */
      names?: string[]
      /** Those messages, each as it was sent (`text` and `attachments` have them all). */
      parts?: Yours[]
      /** The message this one rewrote (edit and resend): it takes that one's place. */
      was?: string
      /** Sent while the agent worked: it steered that reply, so it starts no turn of its own. */
      steered?: boolean
      /** Steering, and not taken in yet: it stays at the end, with the reply carrying on above it, until the agent's next step reads it. */
      steering?: boolean
      /** With Hermes, for after the turn under way, which answers another: it stays at the end too, until its own begins. */
      waits?: boolean
      reactions?: Reaction[]
      /** The agent wrote this itself, to start the chat from another one: that chat, whose it is (shared/projects.ts), and all it was told, for Try again. */
      started?: { agent: string; chat: string; whole: string }
      /** Hermes wrote this, to open a routine's run (shared/routines.ts): what the agent was told, never yours to read. */
      brief?: boolean
      /** How much of its project the agent was told with this (shared/projects.ts). */
      knows?: Told
    }
  | {
      kind: 'assistant'
      id: string
      text: string
      streaming: boolean
      at: number
      speaker?: Speaker
      /** Hermes's row id once it's saved: what a reaction is pinned to. */
      rowId?: number
      reactions?: Reaction[]
    }
  | {
      kind: 'thinking'
      id: string
      text: string
      streaming: boolean
      startedAt: number
      endedAt?: number
      speaker?: Speaker
    }
  | {
      kind: 'tool'
      id: string
      /** Raw tool name, e.g. "web_search". Never shown to people. */
      name: string
      /** Human, present-tense label: "Searching the web". */
      label: string
      /** Short supporting detail: a query, a file name, a domain. */
      detail?: string
      status: 'running' | 'done' | 'error'
      startedAt: number
      endedAt?: number
      speaker?: Speaker
      /** Images the tool produced (paths on the Hermes host, or URLs). */
      media?: string[]
      /** What it turned up on the agent's Umbrel (photos, files, apps), to show. */
      found?: Found
      /** The screen of a machine it drove or looked at (umbrelOS's Machines), shown as one view per machine. */
      shot?: Shot
      /** While it runs: what it's about to turn up there (a search's query), for a call to show at once. */
      looking?: Found
      /** Hermes's id for the call, so a live result finds a step loaded from history. */
      callId?: string
      /** The mark of the app the step uses (an app through Nous), drawn in place of its kind's icon. */
      app?: string
      /** How long the person had the agent's browser when it asked for a hand, once they handed it back (ms). */
      took?: number
      /** The routine it set up (Hermes's scheduler), which reports in this chat. */
      routineId?: string
      /** The routine it only suggested, by name: nothing is set up until you say yes on its card. */
      proposed?: string
      /** That routine whole, for a yes that comes after its card has run out (where Murmur can set it up just as suggested). */
      suggests?: Suggestion
      /** What it wrote down in its project's notes (shared/projects.ts), and which file those are. */
      noted?: { path: string; added: string[] }
      /** The whole address a browser step opened, for the link where its browser left off. */
      page?: string
      /** A plugin's card it made for the reply: the line that places it there, and what it says in words (plugin-card.ts). */
      card?: { line: string; words: string }
    }
  | {
      kind: 'approval'
      id: string
      requestId: string
      /** Hermes's own id for the approval (params.request_id), which approval.cancelled names. */
      approvalId?: string
      /** The same decision in one line, for the phone. */
      ask?: LiveAsk
      /** What the agent wants to do, in plain words. */
      title: string
      /** The exact command or action, shown on request. */
      command?: string
      /** What using a connected tool costs, for one that has a price. */
      price?: string
      /** There's more to it than `command` says, and the card says so. */
      cut?: boolean
      /** `command` is a sentence from a connected tool, not code. */
      prose?: boolean
      /** The connected tool it's about (Hermes asking before using it). */
      tool?: string
      /** An email to send, shown whole on the card. */
      email?: SendApproval
      /** A saved card to fill in, shown with the site it goes to. */
      payment?: CardPayment
      /** Routines to set up, or one to change, shown with when each runs. */
      routine?: RoutineApproval
      /** A step in the agent's browser, shown by the site it's on. */
      browser?: BrowserApproval
      /** A change to files Hermes guards, shown with what changes. */
      write?: WriteApproval
      /** With a yes to several, the ones kept, by their place on the card. */
      kept?: number[]
      /** Hermes is done with what was kept: its routines are there now, if they ever will be. */
      settled?: boolean
      choices: ApprovalChoice[]
      status: 'pending' | 'approved' | 'denied' | 'expired'
      /** What the person picked, once resolved. */
      choice?: ApprovalChoice
      /** The step a saved card was filled in by, once it was: Hermes saves its use with that. */
      callId?: string
      speaker?: Speaker
    }
  | {
      kind: 'clarify'
      question?: LiveAsk
      id: string
      requestId: string
      questions: ClarifyQuestion[]
      /** Missed: the agent stopped waiting and carried on without an answer. */
      status: 'pending' | 'answered' | 'missed'
      answers?: Record<string, string>
      speaker?: Speaker
    }
  | {
      kind: 'secret'
      question?: LiveAsk
      id: string
      requestId: string
      /** A login to keep in Hermes's vault, a one-time code, or a key a skill needs. */
      ask: SecretAsk
      /** The site, by host (a login or a code). */
      site?: string
      /** Hermes's own words for it: the code's hint, or what the key is. */
      prompt?: string
      /** The skill a key is for, and where to get one. */
      skill?: string
      help?: string
      /** The value itself is never kept: it goes straight back to Hermes. */
      status: 'pending' | 'sent' | 'skipped' | 'expired'
      speaker?: Speaker
    }
  /**
   * The agent summarizing the chat's earlier messages so it can keep going
   * (Hermes's compaction). Read back from history, it has no times.
   */
  | {
      kind: 'compaction'
      id: string
      status: 'running' | 'done'
      startedAt?: number
      endedAt?: number
      speaker?: Speaker
    }
  | {
      kind: 'error'
      id: string
      message: string
      retryable?: boolean
      /** The reply stopped at a limit, and the service named when it lifts (ms): nothing's broken, it's resting. */
      restingUntil?: number
    }
  | { kind: 'notice'; id: string; text: string }
  /**
   * Hermes woke the agent itself: helpers it sent off are back, a command it
   * left running has finished, or a reply a restart cut off picks up again.
   * It starts a turn the way your message would, but it isn't yours.
   */
  | {
      kind: 'wake'
      id: string
      reason: WakeReason
      at: number
      /** Hermes's row id for it, once it's saved. */
      rowId?: number
      /** The helpers' errand (reason "helpers"), as delegate_task named it. */
      delegationId?: string
      /** How many helpers came back, and how many of those didn't finish. */
      helpers?: number
      failed?: number
      /** How long they were away (ms), as Hermes timed them. */
      took?: number
      /** Who went, by Hermes's ids: their cards are in the turn that sent them. */
      subagentIds?: string[]
    }
  /**
   * One of the chat's routines found something: the agent speaking up, at
   * the moment it did, with what it found. Read from the routine's run (a
   * chat of its own), so it isn't in this chat's history.
   */
  | {
      kind: 'finding'
      /** The run's chat id, which opens it whole. */
      id: string
      routineId: string
      /** The routine's name, and the template it came from (its glyph). */
      routine: string
      template?: string
      at: number
      text: string
      /** Not a finding: its newest runs failed, this many in a row, and `text` is why. */
      failed?: number
    }
  /** A slash command you ran, and what it printed. */
  | { kind: 'command'; id: string; command: string; output?: string; status: 'running' | 'done' | 'error' }
  /**
   * Your message for after the reply under way (Ask next): it waits at the
   * end of the chat until that reply is done, then goes as a message like any
   * other.
   */
  | { kind: 'next'; id: string; text: string; at: number }
  /** A side question (/btw): answered off to the side, without interrupting the conversation. */
  | { kind: 'aside'; id: string; taskId?: string; question: string; answer?: string; status: 'pending' | 'done' | 'error' }
  /** The agent's checklist for this turn (its todo list), ticking itself off as it works. */
  | { kind: 'plan'; id: string; todos: Todo[]; revision: number }
  /** A helper the agent sent off with part of the work (delegate_task). */
  | {
      kind: 'helper'
      id: string
      subagentId: string
      goal: string
      /**
       * `back`: home, but how it went isn't known (read back later, one of several that didn't all finish).
       * `unasked`: read back with no word from it, and Hermes not yet asked whether it's at work.
       * `unheard`: not at work, as Hermes tells it, and no word back from it yet. Its report may still
       *   come, so it shows as `unasked` does: sent, nothing more.
       */
      status: 'running' | 'done' | 'error' | 'stopped' | 'back' | 'unasked' | 'unheard'
      /** What it's doing right now, in a few words. */
      line?: string
      tools: number
      startedAt: number
      endedAt?: number
      /** What it came back with. */
      summary?: string
      /** The errand it's part of (one delegate_task call), which its return names. */
      delegationId?: string
      /** Still working after the turn that sent it ended: Hermes wakes the agent when it's back. */
      background?: boolean
    }

export type WakeReason = 'helpers' | 'command' | 'resume' | 'update'

/** A tapback: one per author per message, the way Messages does it. */
export type Reaction = { emoji: string; author: 'user' | 'agent' }

export type Todo = {
  id: string
  content: string
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled'
  /** Nests it under another item. */
  parent?: string
}

export type ChatStatus = 'idle' | 'thinking' | 'working' | 'waiting' | 'error'

export function pendingQuestion(item: ChatItem) {
  if (item.kind === 'approval' && item.status === 'pending') return item.ask
  if ((item.kind === 'clarify' || item.kind === 'secret') && item.status === 'pending') return item.question
}
