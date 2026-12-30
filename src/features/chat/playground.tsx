// Dev-only playground: the chat's own header, Thread and Composer with fake
// data and simulated streaming, so the chat can be designed and reviewed
// without Hermes.
// Scenes: ?scene=solo | live | group | empty | media | cards | mail | pay | browser | helpers | wakes | running | days | diagrams | long | errors. Sending anything plays a reply.
// (media shows files from the connected Hermes: /opt/data/murmur-media-test.)
// The frame takes a few more: &name= and &chat= (what the header says), &unread=2 and &waiting (on the
// way back), &goal (a goal under the header), &asking=off | everywhere | sheet, &away (the agent asleep,
// the message box off), &find (Find in chat open), &call (a call on). And the message box: &edit
// (rewriting a message), &quote (answering a passage), &files (a photo and a file picked), &model=none
// (an agent with no model yet).

import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { Buddy } from '@/ui/buddy'
import { Segmented } from '@/ui/segmented'
import { useIsWide } from '@/lib/use-media'
import { cn } from '@/lib/cn'
import { ChatHeader } from '@/features/chat-screen/chat-header'
import { HeaderFade, useHangs } from '@/features/chat-screen/header-parts'
import { BackBadge, backHint } from '@/features/chat-screen/elsewhere'
import { GoalChip } from '@/features/chat-screen/goal-chip'
import { FindBar, useFind } from '@/features/chat-screen/find-bar'
import { ChatMenu, ChatMenuButton, useChatMenu } from '@/features/chat-screen/chat-menu'
import { GroupHeader } from '@/features/group/group-header'
import { CallButton } from '@/features/talk/call-button'
import { useTalk } from '@/features/talk/talk'
import type { Group } from '@/state/groups'
import type { ApprovalChoice, ChatItem, Speaker } from './types'
import { approvalText } from './approval-text'
import { AskAgainContext, ErrorNote, Thread } from './thread'
import { Work } from './work'
import { Toaster, toast } from 'sonner'
import { ERROR_ACTION_LABEL, LIMIT_WAIT, RESTING, WAITING_ON_LIMIT, explainError } from './errors'
import { useQueryClient } from '@tanstack/react-query'
import { Composer, type ComposerHandle } from './composer'
import type { PlusItem } from './plus-menu'
import { useKeyboardInset } from './use-keyboard-inset'
import { GroupComposer } from '@/features/group/group-composer'
import { ModelChip } from '@/features/model/model-chip'
import type { ModelGroup, ModelPick } from '@/features/model/use-models'
import { EFFORT } from '@/features/model/names'
import { AppStack } from '@/features/apps/apps-glyph'
import { CardFace } from '@/features/vault/card-face'
import { SiteIcon } from '@/features/vault/site-icon'
import { AppsIcon, CardIcon, IconChip, PasswordsIcon } from '@/ui/icons'
import { toolLabel } from './tool-labels'
import { StillRunning } from '@/features/chat-screen/still-running'
import type { Running } from './running'
import type { Suggestion } from '@shared/routine-approval.ts'
import { AskingChip, StopAskingSheet } from '@/features/chat-screen/asking'
import type { Unasked } from './asking'

const ATLAS: Speaker = { id: 'atlas', name: 'Atlas', hue: 278 }

/** The + menu's apps, passwords and cards, as an agent with a few would show them (?apps=none for one with none yet). */
const none = new URLSearchParams(location.search).get('apps') === 'none'
const MORE: PlusItem[] = [
  {
    key: 'apps',
    label: 'Apps',
    icon: <IconChip icon={AppsIcon} size={32} radius={10} />,
    aside: none ? undefined : <AppStack names={['gmail', 'slack', 'github']} />,
    detail: none ? 'Email, Google Calendar and more' : 'Gmail, Slack and GitHub',
    onSelect: () => toast('The Apps sheet opens here.'),
  },
  {
    key: 'passwords',
    label: 'Passwords',
    icon: <IconChip icon={PasswordsIcon} size={32} radius={10} />,
    aside: none ? undefined : (
      <AppStack names={['github.com', 'amazon.com']} icon={(host, size) => <SiteIcon host={host} size={size} />} />
    ),
    detail: none ? 'Let Atlas sign in for you' : 'github.com and amazon.com',
    onSelect: () => toast('The Passwords sheet opens here.'),
  },
  {
    key: 'cards',
    label: 'Cards',
    icon: <IconChip icon={CardIcon} size={32} radius={10} />,
    aside: none ? undefined : <CardFace size="row" brand="visa" />,
    detail: none ? 'Let Atlas check out for you' : 'Visa •••• 4242',
    onSelect: () => toast('The Passwords sheet opens on its cards here.'),
  },
]
/** Read before the page tidies its address. */
const params0 = new URLSearchParams(location.search)
const asking0 = params0.get('asking')
const JUNIPER: Speaker = { id: 'juniper', name: 'Juniper', hue: 160 }
const WREN: Speaker = { id: 'wren', name: 'Wren', hue: 28 }
/** The group scene's room, as its header needs it. */
const ROOM: Group = {
  id: 'room',
  name: params0.get('name') ?? 'Weekend plans',
  members: [ATLAS, JUNIPER, WREN].map((m) => ({ ...m, key: m.id, profile: m.id, handle: m.id, role: '' })),
  createdAt: 0,
  updatedAt: 0,
}

type Scene =
  | 'solo'
  | 'live'
  | 'group'
  | 'empty'
  | 'media'
  | 'cards'
  | 'mail'
  | 'long'
  | 'secrets'
  | 'pay'
  | 'browser'
  | 'files'
  | 'routines'
  | 'helpers'
  | 'wakes'
  | 'running'
  | 'days'
  | 'diagrams'
  | 'errors'

let n = 0
const uid = (p: string) => `${p}-${++n}`
const T0 = Date.now() - 1000 * 60 * 20

function tool(name: string, args: object, at: number, took: number, speaker?: Speaker): ChatItem {
  const { label, detail } = toolLabel(name, args)
  return {
    kind: 'tool',
    id: uid('tool'),
    name,
    label,
    detail,
    status: 'done',
    startedAt: at,
    endedAt: at + took,
    speaker,
  }
}

const PHOTO = `data:image/svg+xml;utf8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6c28b"/><stop offset="1" stop-color="#e98a6b"/></linearGradient></defs><rect width="400" height="300" fill="url(#s)"/><circle cx="290" cy="120" r="34" fill="#fff3d6"/><path d="M0 210 L90 140 L170 200 L250 130 L400 230 L400 300 L0 300Z" fill="#6b4a63"/><path d="M0 250 L120 190 L220 250 L320 200 L400 250 L400 300 L0 300Z" fill="#3e2d48"/></svg>`,
)}`

const RUST_ANSWER = `Short version: return \`Result\` from every async function, use \`?\` to bubble errors up, and give your app **one error type** with [\`thiserror\`](https://docs.rs/thiserror) (libraries) or \`anyhow\` (apps).

### A small example

\`\`\`rust
use anyhow::{Context, Result};

async fn fetch_profile(id: u64) -> Result<Profile> {
    let res = reqwest::get(format!("https://api.example.com/u/{id}"))
        .await
        .context("couldn't reach the profile service")?;

    let profile = res.json::<Profile>().await?;
    Ok(profile)
}
\`\`\`

A few things worth knowing:

1. \`?\` works in async functions exactly like in sync ones.
2. Add \`.context(...)\` where a failure would otherwise be a mystery.
3. Errors inside \`tokio::spawn\` come back as a \`JoinError\`, so check both layers.

| Crate | Best for | Adds context |
|---|---|---|
| anyhow | Apps and scripts | Yes |
| thiserror | Libraries | You define it |
| eyre | Apps with rich reports | Yes |

If you tell me what you're building, I can sketch the error type for it.`

const WEEKEND = `Here’s a relaxed plan for **Saturday in Lisbon**:

- **Morning:** pastéis de nata at Manteigaria, then a slow walk up through Alfama.
- **Afternoon:** tram 28 to Estrela, coffee in the garden.
- **Evening:** sunset at Miradouro da Senhora do Monte.

Want me to book a table for dinner?`

// ── Diagrams ─────────────────────────────────────────────────────────────────

const fence = (body: string) => '```mermaid\n' + body.trim() + '\n```'

const MORNING = `Here’s how your morning routine runs now:

${fence(`
flowchart LR
  A[7:00 alarm] --> B{Weekday?}
  B -- Yes --> C[Check your calendar]
  B -- No --> D[Let you sleep in]
  C --> E[Send you a summary]
`)}

Want me to add the weather to the summary?`

const STORAGE = `Most of the space goes to photos:

${fence(`
pie title Where your 2 TB goes
  "Photos" : 912
  "Backups" : 486
  "Movies" : 301
  "Apps" : 122
  "Free" : 179
`)}`

const SIGN_IN = `When you sign in somewhere for me, this is what happens:

${fence(`
sequenceDiagram
  participant You
  participant Atlas
  participant Site as The shop
  You->>Atlas: Order more coffee
  Atlas->>Site: Sign in with your saved login
  Site-->>Atlas: Asks for a code
  Atlas->>You: What’s the code?
  You->>Atlas: 482913
  Atlas->>Site: Places the order
`)}

You stay in charge: I always ask before a code or a payment.`

const MOVE = `The plan for the move, week by week:

${fence(`
timeline
  title Moving to Porto
  May : Give notice : Book movers
  June : Pack the books : Change your address
  July : Moving day : Set up the Wi-Fi
`)}`

const BROKEN = `I tried to sketch it, but got the syntax wrong:

${fence(`
flowchart LR
  A[Start --> B{{Oops
`)}`

const HOSTILE = `A page I read had this in it:

${fence(`
flowchart LR
  A["<img src=x onerror=alert('img')>"] --> B["<script>alert('script')</script>"]
  B --> C["javascript:alert(1)"]
  click A "javascript:alert('click')"
  click B "https://example.com/phish"
  classDef bait fill:#f00,stroke:#0f0
  class C bait
`)}`

/** Every other kind an agent might reach for (?scene=diagrams&more), to check each against the theme. */
const MORE_DIAGRAMS = [
  // A long flow: across on a desktop, down a phone.
  fence(`
flowchart LR
  A[Wake up] --> B[Check the weather] --> C{Raining?}
  C -- Yes --> D[Take the bus]
  C -- No --> E[Cycle in]
  D --> F[Coffee on the way]
  E --> F
  F --> G[Read the summary] --> H[Plan the day] --> I[First meeting]
  I --> J[Lunch] --> K[Focus time] --> L[Head home]
`),
  // Words in other alphabets, which the picture carries its own font for.
  fence(`
flowchart LR
  A[Zażółć gęślą jaźń] --> B[Привет, мир] --> C[Καλημέρα] --> D[Xin chào]
`),
  fence(`
gantt
  title Getting the garden ready
  dateFormat YYYY-MM-DD
  section Beds
  Clear the weeds :done, a1, 2026-03-02, 4d
  Add compost :active, a2, after a1, 3d
  section Planting
  Tomatoes :a3, after a2, 5d
  Herbs :crit, a4, after a2, 2d
`),
  fence(`
mindmap
  root((Trip to Japan))
    Tokyo
      Sushi breakfast
      Shibuya at night
    Kyoto
      Temples
      Tea ceremony
    Osaka
      Street food
`),
  fence(`
stateDiagram-v2
  [*] --> Waiting
  Waiting --> Working: you ask
  Working --> Asking: needs a yes
  Asking --> Working: you answer
  Working --> Done
  Done --> [*]
`),
  fence(`
xychart-beta
  title "Replies this week"
  x-axis [Mon, Tue, Wed, Thu, Fri, Sat, Sun]
  y-axis "Replies" 0 --> 60
  bar [12, 30, 22, 41, 38, 8, 15]
  line [12, 30, 22, 41, 38, 8, 15]
`),
  fence(`
journey
  title Your Saturday
  section Morning
    Coffee: 5: You
    Groceries: 3: You, Atlas
  section Afternoon
    Laundry: 2: You
    Park: 5: You
`),
  fence(`
erDiagram
  PERSON ||--o{ AGENT : owns
  AGENT ||--o{ CHAT : keeps
  CHAT ||--|{ MESSAGE : holds
`),
  fence(`
quadrantChart
  title What to do first
  x-axis Little effort --> Lots of effort
  y-axis Small payoff --> Big payoff
  Book flights: [0.2, 0.85]
  Renew passport: [0.7, 0.9]
  Pack: [0.6, 0.3]
  Buy adapters: [0.15, 0.2]
`),
]

function diagramsHistory(): ChatItem[] {
  const t = T0
  const said = (at: number, ask: string, answer: string): ChatItem[] => [
    { kind: 'user', id: uid('u'), text: ask, at },
    { kind: 'assistant', id: uid('a'), text: answer, streaming: false, at: at + 6000 },
  ]
  const hostile = new URLSearchParams(location.search).has('hostile')
  const more = new URLSearchParams(location.search).has('more')
  return [
    ...said(t, 'How does my morning routine work again?', MORNING),
    ...said(t + 60_000, 'What’s taking up all my space?', STORAGE),
    ...said(t + 120_000, 'What happens when you sign in for me?', SIGN_IN),
    ...said(t + 180_000, 'Lay out the move for me.', MOVE),
    ...said(t + 240_000, 'And the budget?', BROKEN),
    ...(hostile ? said(t + 300_000, 'What did that page say?', HOSTILE) : []),
    ...(more ? MORE_DIAGRAMS.flatMap((d, i) => said(t + 360_000 + i * 60_000, 'And another?', d)) : []),
  ]
}

/** A reply with a diagram in it, written out the way an agent streams one. */
function diagramScript(asked = ''): Step[] {
  const aId = uid('a')
  // (Which one is written follows what's asked: signing in, the space, the move, or the morning.)
  const reply = /sign/i.test(asked) ? SIGN_IN : /space/i.test(asked) ? STORAGE : /mov/i.test(asked) ? MOVE : MORNING
  const steps: Step[] = [{ wait: 400, run: (it) => [...it, { kind: 'assistant', id: aId, text: '', streaming: true, at: Date.now() }] }]
  for (const chunk of reply.match(/[\s\S]{1,4}/g) ?? []) {
    steps.push({
      // (Slow over the diagram, the way a model writes one, so the frame waiting for it can be seen.)
      wait: 34,
      run: (it) => it.map((i) => (i.id === aId && i.kind === 'assistant' ? { ...i, text: i.text + chunk } : i)),
    })
  }
  steps.push({
    wait: 100,
    run: (it) => it.map((i) => (i.id === aId && i.kind === 'assistant' ? { ...i, streaming: false } : i)),
  })
  return steps
}

/** A chat picked up over several days: where the thread tells the time. */
function daysHistory(): ChatItem[] {
  const now = new Date()
  const day = (ago: number, hour: number, minute: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - ago, hour, minute).getTime()
  const said = (at: number, ask: string, answer: string, took = 9000): ChatItem[] => [
    { kind: 'user', id: uid('u'), text: ask, at },
    { kind: 'assistant', id: uid('a'), text: answer, streaming: false, at: at + took },
  ]
  const first = day(4, 9, 12)
  return [
    ...said(first, 'I want to start baking sourdough. Where do I begin?', 'With a starter. Mix 50 g of wholemeal flour with 50 g of water in a jar, cover it loosely, and feed it the same again each morning. In about a week it will double within six hours of a feed, and then it’s ready to bake with.'),
    { kind: 'user', id: uid('u'), text: 'Remind me to feed it every morning at 8.', at: first + 4 * 60_000 },
    tool('cronjob', { action: 'create', name: 'Feed the starter', schedule: '0 8 * * *' }, first + 4 * 60_000 + 2000, 900),
    { kind: 'assistant', id: uid('a'), text: 'Done. I’ll remind you every morning at 8.', streaming: false, at: first + 4 * 60_000 + 6000 },
    ...said(day(1, 18, 40), 'It doubled in five hours today. Is it ready?', 'It is. Drop a spoonful into a glass of water: if it floats, bake tomorrow.'),
    ...said(day(1, 18, 52), 'It floats!', 'Then mix the dough tonight: 500 g flour, 350 g water, 100 g starter and 10 g salt. Leave it on the counter overnight.'),
    ...said(now.getTime() - 3 * 60 * 60_000, 'The dough has doubled. What now?', 'Shape it gently into a ball, rest it for 30 minutes, then bake at 240 °C in a covered pot: 30 minutes with the lid on, 15 with it off.'),
    ...said(now.getTime() - 4 * 60_000, 'It’s out of the oven and it looks incredible.', 'Congratulations on your first loaf. Let it cool for an hour before you slice it, hard as that is.'),
  ]
}

function soloHistory(pending: boolean): ChatItem[] {
  const t = T0
  const items: ChatItem[] = [
    {
      kind: 'user',
      id: uid('u'),
      text: 'What’s the cleanest way to handle errors in async Rust? An example would help.',
      at: t,
    },
    {
      kind: 'thinking',
      id: uid('th'),
      text: 'They want idiomatic async error handling. The answer is mostly the same as sync Rust: Result and the ? operator. Worth mentioning anyhow vs thiserror, and the JoinError gotcha with tokio::spawn. A short code sample plus a comparison table should cover it without overwhelming them.',
      streaming: false,
      startedAt: t + 1000,
      endedAt: t + 9000,
    },
    tool('web_search', { query: 'rust async error handling best practices' }, t + 9000, 2100),
    tool('web_extract', { urls: ['https://tokio.rs/tokio/tutorial/spawning'] }, t + 11200, 1400),
    tool('read_file', { path: '/home/umbrel/notes/rust.md' }, t + 12700, 300),
    { kind: 'assistant', id: uid('a'), text: RUST_ANSWER, streaming: false, at: t + 13500 },
    { kind: 'user', id: uid('u'), text: 'Where was this taken?', images: [PHOTO], at: t + 60_000 },
    tool('vision_analyze', {}, t + 61_000, 3200),
    {
      kind: 'assistant',
      id: uid('a'),
      text: 'It looks like dusk over layered hills, with a low sun and warm haze. There’s no landmark to pin it down, but the light suggests late summer.',
      streaming: false,
      at: t + 65_000,
    },
    { kind: 'user', id: uid('u'), text: 'Clear out the old build caches, they’re taking up space.', at: t + 120_000 },
    tool('terminal', { command: 'du -sh /tmp/build-cache' }, t + 121_000, 900),
    {
      kind: 'approval',
      id: uid('ap'),
      requestId: 'r1',
      title: 'Atlas wants to delete files',
      command: 'rm -rf /tmp/build-cache',
      choices: ['once', 'session', 'always', 'deny'],
      status: 'approved',
      choice: 'once',
    },
    tool('terminal', { command: 'rm -rf /tmp/build-cache' }, t + 126_000, 1200),
    { kind: 'assistant', id: uid('a'), text: 'Done. That freed up **1.2 GB**.', streaming: false, at: t + 128_000 },
  ]
  if (pending) {
    items.push(
      { kind: 'user', id: uid('u'), text: 'Can you update the server too?', at: t + 200_000 },
      tool('terminal', { command: 'apt list --upgradable' }, t + 201_000, 2400),
      {
        kind: 'approval',
        id: uid('ap'),
        requestId: 'r2',
        title: 'Atlas wants to run a command',
        command:
          'sudo apt-get update && sudo apt-get upgrade -y --with-new-pkgs -o Dpkg::Options::="--force-confold" && sudo systemctl restart umbrel-app-proxy nginx docker',
        choices: ['once', 'session', 'always', 'deny'],
        status: 'pending',
      },
    )
  }
  return items
}

/** An email waiting for a yes, a command with just two answers, and how each kind settles. */
function mailHistory(): ChatItem[] {
  const at = T0
  const email = (subject: string, body: string) => ({
    from: 'you@example.com',
    to: ['Lena Fischer <lena@acme.example>'],
    cc: [],
    bcc: [],
    subject,
    body,
  })
  const ask = (more: Partial<Extract<ChatItem, { kind: 'approval' }>>): ChatItem => ({
    kind: 'approval',
    id: uid('ap'),
    requestId: uid('r'),
    title: 'Send this email to Lena Fischer?',
    prose: true,
    tool: 'email_send',
    choices: ['once', 'deny'],
    status: 'pending',
    ...more,
  })
  return [
    { kind: 'user', id: uid('u'), text: 'Thank Lena for the notes, then tell her the pilot can start Nov 3.', at },
    ask({ command: 'Thanks for the notes', email: email('Thanks for the notes', 'Thanks, Lena. Really useful.'), status: 'approved', choice: 'once' }),
    ask({ command: 'One more thing', email: email('One more thing', 'Also…'), status: 'denied', choice: 'deny' }),
    ask({ title: 'Atlas wants to run a command', command: 'git push --force', prose: false, tool: undefined, status: 'expired' }),
    { kind: 'assistant', id: uid('a'), at, streaming: false, text: 'Sent the thank-you. Here’s the one about the pilot:' },
    ask({
      requestId: 'mail',
      command: 'Pilot start date',
      email: email(
        'Pilot start date',
        'Hi Lena,\n\nGood news: we can start the pilot on Monday, November 3.\n\nCould you let me know who’s joining the kickoff from your side, so I can send the invites?\n\nThanks,\nSam',
      ),
    }),
    ask({
      requestId: 'two',
      title: 'Atlas wants to restart the server',
      command: 'sudo systemctl restart nginx',
      prose: false,
      tool: undefined,
    }),
  ]
}

/** A long chat: the same day many times over, for how a long thread scrolls. */
function longHistory(): ChatItem[] {
  return Array.from({ length: 12 }, () => soloHistory(false)).flat()
}

const INBOX = `Here’s the newest 50, sorted.

**Keep in your inbox (4)**
- **Stripe:** payout for October failed. Needs a new bank detail by Friday.
- **Lena (Acme):** asks if the pilot can start Nov 3. Waiting on you.
- **Two support threads** where a customer is stuck on setup.

**Archive (19):** receipts, shipping updates and calendar replies.

**Safe to trash (27):** newsletters, promos and Intercom copies of tickets you’ve already answered.

Nothing has changed in Gmail yet. Say the word and I’ll archive and trash these.`

/** The reply is in, and a command the agent started is still going: the line over the message box, with Stop. */
function runningHistory(): ChatItem[] {
  const t = Date.now() - 4 * 60_000 - 20_000
  return [
    {
      kind: 'user',
      id: uid('u'),
      text: 'Copy every photo from the old drive into Photos, and tell me when it’s done.',
      at: t,
    },
    tool('terminal', { command: 'ls /mnt/old-drive/DCIM' }, t + 2000, 900),
    tool('terminal', { command: 'rsync -a /mnt/old-drive/DCIM/ /home/photos/' }, t + 4000, 1200),
    {
      kind: 'assistant',
      id: uid('a'),
      text: 'Copying now. There are 8,412 photos on the drive, so this will take a while. I’ll tell you as soon as they’re all in.',
      streaming: false,
      at: t + 9000,
    },
  ]
}

/** Hermes waking the agent on its own: helpers back from the background, a command done, a reply picked up. */
function wakesHistory(): ChatItem[] {
  const t = T0
  const errand = 'deleg_d390b76f'
  return [
    {
      kind: 'user',
      id: uid('u'),
      text: 'Lots of junk in my Gmail. Go through it carefully, newest first, 50 at a time: tell me what matters and what’s safe to trash.',
      at: t,
    },
    tool('mcp__gmail__search', { query: 'in:inbox newer_than:30d' }, t + 2000, 2400),
    tool('read_file', { path: '/opt/data/email_triage/selected.json' }, t + 5000, 300),
    tool('execute_code', {}, t + 6000, 4200),
    {
      kind: 'helper',
      id: 'helper-sa-7f3c',
      subagentId: 'sa-7f3c',
      goal: 'Read-only review of the support and feedback emails in this batch',
      status: 'done',
      tools: 9,
      startedAt: t + 12_000,
      endedAt: t + 122_000,
      summary: 'Two customers are stuck on setup; the rest are copies of answered tickets.',
      delegationId: errand,
    },
    {
      kind: 'assistant',
      id: uid('a'),
      text: 'The main review is done. A helper is checking the support and feedback emails, so nothing important hides in those notifications. Nothing in Gmail has changed.',
      streaming: false,
      at: t + 13_000,
    },
    {
      kind: 'wake',
      id: 'wake-1',
      reason: 'helpers',
      at: t + 123_000,
      delegationId: errand,
      helpers: 1,
      failed: 0,
      took: 110_000,
      subagentIds: ['sa-7f3c'],
    },
    tool('read_file', { path: '/opt/data/email_triage/review.json' }, t + 125_000, 400),
    { kind: 'assistant', id: uid('a'), text: INBOX, streaming: false, at: t + 131_000 },
    { kind: 'user', id: uid('u'), text: 'Great. Clear out the old build caches in the background too.', at: t + 200_000 },
    tool('terminal', { command: 'rm -rf ~/build-cache/*' }, t + 201_000, 800),
    {
      kind: 'assistant',
      id: uid('a'),
      text: 'Started. It’s a big folder, so I’ll let you know when it’s done.',
      streaming: false,
      at: t + 203_000,
    },
    { kind: 'wake', id: 'wake-2', reason: 'command', at: t + 290_000 },
    { kind: 'assistant', id: uid('a'), text: 'The build caches are gone. That freed **14.2 GB**.', streaming: false, at: t + 293_000 },
    { kind: 'wake', id: 'wake-3', reason: 'resume', at: t + 400_000 },
    tool('mcp__gmail__modify', {}, t + 401_000, 1800),
    { kind: 'assistant', id: uid('a'), text: 'Sorry, I restarted partway through archiving. All 19 are archived now.', streaming: false, at: t + 404_000 },
  ]
}

const BATCH = [
  'Read the full ASUS thread for batch email #41 and summarize its actionable status, deadlines, and who owes the next reply',
  'Review all Intercom notification threads and Youform threads in this batch; read full messages and flag anything that needs a reply',
]

/** Helpers out in the background while the chat carries on; they come back on their own (see useErrand). */
function helpersHistory(): ChatItem[] {
  const t = Date.now() - 70_000
  return [
    { kind: 'user', id: uid('u'), text: 'Go through today’s support batch and tell me what actually needs me', at: t - 8000 },
    tool('mcp__gmail__search', { query: 'label:support newer_than:1d' }, t - 6000, 2400),
    tool('mcp__gmail__read_email', { id: 'batch-41' }, t - 3000, 1800),
    ...BATCH.map(
      (goal, i): ChatItem => ({
        kind: 'helper',
        id: `helper-sa-${i}`,
        subagentId: `sa-${i}`,
        goal,
        status: 'running',
        line: i ? 'Searching email · Youform' : 'Reading an email · RMA approved for ROG Ally X',
        tools: i ? 4 : 6,
        startedAt: t,
        delegationId: 'deleg_batch',
        background: true,
      }),
    ),
    {
      kind: 'assistant',
      id: uid('a'),
      text: 'Most of the batch is routine. Two threads are long, so I’ve asked two helpers to read them in full. I’ll pull it all together when they’re back.',
      streaming: false,
      at: t + 1000,
    },
    { kind: 'user', id: uid('u'), text: 'While they’re at it, what did the Shopify customer want?', at: t + 30_000 },
    {
      kind: 'assistant',
      id: uid('a'),
      text: 'Maya Chen wants to change the shipping address on order **#2231** before it ships tomorrow morning.\n\n- **Old address:** 18 Wren Street, Portland, OR 97209\n- **New address:** 402 Alder Avenue, Apt 3, Portland, OR 97205\n\nThe order hasn’t been packed yet, so it’s an easy change in Shopify. Want me to update it and reply to her?',
      streaming: false,
      at: t + 34_000,
    },
    { kind: 'user', id: uid('u'), text: 'Yes please, and let her know', at: t + 50_000 },
    tool('mcp__shopify__update_order', { id: '2231' }, t + 52_000, 1400),
    tool('mcp__gmail__reply', { thread: 'maya-chen' }, t + 54_000, 1100),
    {
      kind: 'assistant',
      id: uid('a'),
      text: 'Done. Order **#2231** now ships to 402 Alder Avenue, and I told Maya it’s updated and still going out tomorrow.',
      streaming: false,
      at: t + 56_000,
    },
  ]
}

/** What the helpers in helpersHistory get up to, and how each one comes back. */
const ERRAND: { at: number; i: number; run: (h: Extract<ChatItem, { kind: 'helper' }>) => Partial<ChatItem> }[] = [
  { at: 2500, i: 0, run: () => ({ line: 'Reading an email · Re: Serial number for RMA', tools: 7 }) },
  { at: 4000, i: 1, run: () => ({ line: 'Reading an email · Refund request #1182', tools: 5 }) },
  { at: 6500, i: 1, run: () => ({ line: 'Reading an email · Export page shows a blank CSV', tools: 6 }) },
  {
    at: 9000,
    i: 0,
    run: () => ({
      status: 'done',
      tools: 9,
      endedAt: Date.now(),
      line: undefined,
      summary: 'ASUS approved the RMA. They need the serial number by Friday, and the next reply is ours.',
    }),
  },
  { at: 12_000, i: 1, run: () => ({ line: 'Searching email · Intercom', tools: 11 }) },
  { at: 16_000, i: 1, run: () => ({ status: 'error', tools: 14, endedAt: Date.now(), line: 'Ran out of time' }) },
]

/** Plays helpersHistory's helpers out: they work, come back, and the agent picks it up. */
function useErrand(on: boolean, setItems: (fn: (it: ChatItem[]) => ChatItem[]) => void) {
  useEffect(() => {
    if (!on) return
    const timers = ERRAND.map(({ at, i, run }) =>
      window.setTimeout(
        () =>
          setItems((it) =>
            it.map((x) =>
              x.kind === 'helper' && x.subagentId === `sa-${i}` && x.status === 'running'
                ? ({ ...x, ...run(x) } as ChatItem)
                : x,
            ),
          ),
        at,
      ),
    )
    timers.push(
      window.setTimeout(
        () =>
          setItems((it) => [
            ...it,
            {
              kind: 'wake',
              id: uid('wake'),
              reason: 'helpers',
              at: Date.now(),
              delegationId: 'deleg_batch',
              helpers: 2,
              failed: 1,
              subagentIds: ['sa-0', 'sa-1'],
            },
            {
              kind: 'assistant',
              id: uid('a'),
              text: 'The ASUS thread is done, but the Intercom and Youform helper ran out of time before it finished.\n\n**ASUS RMA (#41):** they approved the replacement and need the serial number by **Friday**.\n\nWant me to go through the Intercom and Youform threads myself?',
              streaming: false,
              at: Date.now(),
            },
          ]),
        17_500,
      ),
    )
    return () => timers.forEach((t) => window.clearTimeout(t))
  }, [on, setItems])
}

function groupHistory(): ChatItem[] {
  const t = T0
  return [
    { kind: 'user', id: uid('u'), text: 'Let’s plan a weekend in Lisbon. Ideas?', at: t },
    tool('web_search', { query: 'lisbon weekend october' }, t + 1000, 1800, JUNIPER),
    { kind: 'assistant', id: uid('a'), text: WEEKEND, streaming: false, at: t + 4000, speaker: JUNIPER },
    tool('session_search', { query: 'lisbon' }, t + 6000, 700, WREN),
    {
      kind: 'assistant',
      id: uid('a'),
      text: 'Last time you mentioned you’re vegetarian, so I’d swap dinner for **Ao 26**. They do a lovely tasting menu.',
      streaming: false,
      at: t + 8000,
      speaker: WREN,
    },
    {
      kind: 'assistant',
      id: uid('a'),
      text: 'I can keep an eye on flight prices. Before I do:',
      streaming: false,
      at: t + 10_000,
      speaker: ATLAS,
    },
    {
      kind: 'clarify',
      id: uid('cl'),
      requestId: 'c1',
      status: 'pending',
      speaker: ATLAS,
      questions: [
        {
          qid: 'from',
          question: 'Which airport are you flying from?',
          choices: ['London Heathrow', 'Gatwick', 'Stansted'],
        },
        { qid: 'when', question: 'Which days work?', choices: ['Fri – Sun', 'Sat – Mon', 'Thu – Sun'], multi: true },
      ],
    },
  ]
}

// ── Simulated agent ──────────────────────────────────────────────────────────

type Step = { wait: number; run: (items: ChatItem[]) => ChatItem[] }

function replyScript(speaker?: Speaker): Step[] {
  const thinkId = uid('th')
  const t1 = uid('tool')
  const t2 = uid('tool')
  const aId = uid('a')
  const now = () => Date.now()
  const reasoning =
    'Let me look up current guidance first, then check the official docs so the example compiles on the latest version.'
  const steps: Step[] = [
    {
      wait: 500,
      run: (it) => [...it, { kind: 'thinking', id: thinkId, text: '', streaming: true, startedAt: now(), speaker }],
    },
  ]
  for (const chunk of reasoning.match(/.{1,6}/g) ?? []) {
    steps.push({
      wait: 40,
      run: (it) => it.map((i) => (i.id === thinkId && i.kind === 'thinking' ? { ...i, text: i.text + chunk } : i)),
    })
  }
  const done =
    (id: string) =>
    (it: ChatItem[]): ChatItem[] =>
      it.map((i) => {
        if (i.id !== id) return i
        if (i.kind === 'tool') return { ...i, status: 'done', endedAt: now() }
        if (i.kind === 'thinking') return { ...i, streaming: false, endedAt: now() }
        return i
      })
  const start = (id: string, name: string, args: object) => (it: ChatItem[]) => {
    const { label, detail } = toolLabel(name, args)
    return [...it, { kind: 'tool', id, name, label, detail, status: 'running', startedAt: now(), speaker } as ChatItem]
  }
  steps.push(
    { wait: 300, run: done(thinkId) },
    { wait: 200, run: start(t1, 'web_search', { query: 'rust async error handling' }) },
    { wait: 2200, run: done(t1) },
    { wait: 300, run: start(t2, 'browser_navigate', { url: 'https://docs.rs/anyhow/latest/anyhow/' }) },
    { wait: 1800, run: done(t2) },
    { wait: 500, run: (it) => [...it, { kind: 'assistant', id: aId, text: '', streaming: true, at: now(), speaker }] },
  )
  for (const chunk of RUST_ANSWER.match(/[\s\S]{1,5}/g) ?? []) {
    steps.push({
      wait: 18,
      run: (it) => it.map((i) => (i.id === aId && i.kind === 'assistant' ? { ...i, text: i.text + chunk } : i)),
    })
  }
  steps.push({
    wait: 100,
    run: (it) => it.map((i) => (i.id === aId && i.kind === 'assistant' ? { ...i, streaming: false } : i)),
  })
  return steps
}

function useSimulation(initial: () => ChatItem[]) {
  const [items, setItems] = useState(initial)
  const [busy, setBusy] = useState(false)
  const timer = useRef<number | undefined>(undefined)

  const stop = useCallback(() => {
    window.clearTimeout(timer.current)
    setBusy(false)
    setItems((it) =>
      it.map((i) =>
        i.kind === 'assistant' && i.streaming
          ? { ...i, streaming: false }
          : i.kind === 'tool' && i.status === 'running'
            ? { ...i, status: 'error', endedAt: Date.now() }
            : i,
      ),
    )
  }, [])

  const play = useCallback((steps: Step[]) => {
    window.clearTimeout(timer.current)
    setBusy(true)
    let i = 0
    const tick = () => {
      const step = steps[i++]
      if (!step) return setBusy(false)
      timer.current = window.setTimeout(() => {
        setItems(step.run)
        tick()
      }, step.wait)
    }
    tick()
  }, [])

  useEffect(() => () => window.clearTimeout(timer.current), [])
  return { items, setItems, busy, setBusy, play, stop }
}

function Chat({ scene }: { scene: Scene }) {
  const group = scene === 'group'
  const { items, setItems, busy, setBusy, play, stop } = useSimulation(() =>
    scene === 'solo'
      ? soloHistory(true)
      : scene === 'live'
        ? [
            ...soloHistory(false).slice(0, 9),
            { kind: 'user', id: uid('u'), text: 'Show me async error handling in Rust again?', at: Date.now() },
          ]
        : scene === 'group'
          ? groupHistory()
          : scene === 'media'
            ? mediaHistory()
          : scene === 'mail'
            ? mailHistory()
          : scene === 'long'
            ? longHistory()
            : scene === 'cards'
              ? cardsHistory()
              : scene === 'secrets'
                ? secretsHistory()
                : scene === 'wakes'
                  ? wakesHistory()
                  : scene === 'running'
                    ? runningHistory()
                  : scene === 'days'
                    ? daysHistory()
                  : scene === 'diagrams'
                    ? diagramsHistory()
                  : scene === 'helpers'
                    ? helpersHistory()
                    : scene === 'pay'
                      ? payHistory()
                    : scene === 'browser'
                      ? browserHistory()
                    : scene === 'files'
                      ? filesHistory()
                    : scene === 'routines'
                      ? routinesHistory()
                      : [],
  )
  const inset = useKeyboardInset()
  useErrand(scene === 'helpers', setItems)
  // What the agent left going; Stop ends it, as Hermes would, a moment later.
  const [running, setRunning] = useState<Running | undefined>(() =>
    scene === 'running' ? { ids: ['proc_1'], since: Date.now() - 4 * 60_000 - 10_000 } : undefined,
  )
  const [stopping, setStopping] = useState(false)
  const stopRunning = () => {
    setStopping(true)
    window.setTimeout(() => {
      setRunning(undefined)
      setStopping(false)
    }, 900)
  }

  useEffect(() => {
    if (scene === 'solo' || scene === 'group' || scene === 'mail') setBusy(true)
    if (scene === 'live') play(replyScript())
  }, [scene, play, setBusy])

  const send = (text: string, files: File[]) => {
    const images = files.map((f) => URL.createObjectURL(f))
    setItems((it) => [...it, { kind: 'user', id: uid('u'), text, images, at: Date.now() }])
    play(scene === 'diagrams' ? diagramScript(text) : replyScript(group ? JUNIPER : undefined))
  }

  const approve = (requestId: string, choice: ApprovalChoice) => {
    window.setTimeout(() => {
      setItems((it) =>
        it.map((i) =>
          i.kind === 'approval' && i.requestId === requestId
            ? { ...i, status: choice === 'deny' ? 'denied' : 'approved', choice }
            : i,
        ),
      )
      if (choice === 'deny') {
        setBusy(false)
        setItems((it) => [
          ...it,
          {
            kind: 'assistant',
            id: uid('a'),
            text: 'No problem, I’ll leave the server as it is.',
            streaming: false,
            at: Date.now(),
          },
        ])
      } else {
        const a = uid('tool')
        play([
          {
            wait: 200,
            run: (it) => [
              ...it,
              {
                ...(tool('terminal', { command: 'sudo apt-get upgrade -y' }, Date.now(), 0) as Extract<
                  ChatItem,
                  { kind: 'tool' }
                >),
                id: a,
                status: 'running',
                endedAt: undefined,
              },
            ],
          },
          {
            wait: 2600,
            run: (it) =>
              it.map((i) => (i.id === a && i.kind === 'tool' ? { ...i, status: 'done', endedAt: Date.now() } : i)),
          },
          {
            wait: 400,
            run: (it) => [
              ...it,
              {
                kind: 'assistant',
                id: uid('a'),
                text: 'All up to date. **14 packages** were upgraded and the services restarted cleanly.',
                streaming: false,
                at: Date.now(),
              },
            ],
          },
        ])
      }
    }, 500)
  }

  const answer = (requestId: string, answers: Record<string, string>) => {
    window.setTimeout(() => {
      setItems((it) =>
        it.map((i) => (i.kind === 'clarify' && i.requestId === requestId ? { ...i, status: 'answered', answers } : i)),
      )
      play([
        {
          wait: 600,
          run: (it) => [
            ...it,
            {
              kind: 'assistant',
              id: uid('a'),
              text: `Got it. I’ll watch fares from **${answers.from}** and let you know when they dip.`,
              streaming: false,
              at: Date.now(),
              speaker: ATLAS,
            },
          ],
        },
      ])
    }, 500)
  }

  const retry = () => {
    setItems((it) => {
      const lastUser = it.findLastIndex((i) => i.kind === 'user')
      return it.slice(0, lastUser + 1)
    })
    play(replyScript(group ? JUNIPER : undefined))
  }

  const agentHue = group ? undefined : ATLAS.hue
  // Stop asking in this chat (?asking=off | everywhere starts with it already so; ?asking=sheet, agreeing to it).
  const [unasked, setUnasked] = useState<Unasked>(asking0 === 'off' ? 'chat' : asking0 === 'everywhere' ? 'everywhere' : false)
  const [stopAsking, setStopAsking] = useState<{ requestId?: string } | null>(asking0 === 'sheet' ? {} : null)

  // The frame, as the chat screen builds it (src/screens/chat.tsx).
  const wide = useIsWide()
  const root = useRef<HTMLDivElement>(null)
  const agent = { ...ATLAS, name: params0.get('name') ?? ATLAS.name }
  const away = params0.has('away')
  const [goal, setGoal] = useState(params0.has('goal') ? { title: 'Get the garden ready for spring, bed by bed', status: 'active' } : undefined)
  const unread = Number(params0.get('unread') ?? 0)
  const waiting = params0.has('waiting')
  // (A call that's been on a little while, so the pill has a time to show.)
  const [inCall, setInCall] = useState(() => {
    if (params0.has('call')) useTalk.setState({ startedAt: Date.now() - 62_000 })
    return params0.has('call')
  })
  const find = useFind({ chat: `playground-${scene}`, items, root, show: () => {} })
  // As the chat screen does: a toast lands under whatever hangs from the header.
  useHangs(group ? 0 : goal && unasked ? 2 : goal || unasked ? 1 : 0, root)
  const menu = useChatMenu({ text: () => undefined, find: find.start })
  const startFinding = useRef(params0.has('find') ? find.start : undefined)
  useEffect(() => {
    startFinding.current?.()
    startFinding.current = undefined
  }, [])
  // The model, as the chat screen offers it: a chip by the mic.
  useFakeModels()
  const [pick, setPick] = useState<ModelPick>()
  const [effort, setEffort] = useState<string | undefined>(EFFORT.deep)
  const [modelSheet, setModelSheet] = useState(false)
  const model = {
    agent: ATLAS,
    pick,
    effort,
    onPick: setPick,
    onThinking: (t: 'auto' | 'quick' | 'deep' | 'max') => setEffort(t === 'auto' ? undefined : EFFORT[t]),
    open: modelSheet,
    onOpenChange: setModelSheet,
  }
  // What the message box starts with: a passage to answer, a photo and a file.
  const [editing, setEditing] = useState(params0.has('edit'))
  const composer = useRef<ComposerHandle>(null)
  const filled = useRef(false)
  useEffect(() => {
    if (filled.current) return
    filled.current = true
    if (params0.has('edit')) composer.current?.setText('Show me async error handling in Rust, with an example?')
    composer.current?.setQuotes(
      params0.has('quote') ? ['For anything that can fail, return a Result and let ? carry the error up to one place that decides what to do.'] : [],
    )
    if (params0.has('files')) void fakeFiles().then((files) => composer.current?.addFiles(files))
  }, [])
  const light = (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-x-0 top-0 h-80 bg-[radial-gradient(60%_100%_at_50%_0%,var(--accent-soft),transparent)] opacity-80"
    />
  )

  return (
    <div
      ref={root}
      className="hue-scope relative flex h-dvh flex-col overflow-hidden bg-bg safe-x"
      style={{ '--hue': agentHue ?? 278 } as CSSProperties}
    >
      {light}
      <HeaderFade hidden={find.open} hangs={group ? 0 : goal && unasked ? 2 : goal || unasked ? 1 : 0}>
        {light}
      </HeaderFade>
      {group ? (
        <GroupHeader
          group={ROOM}
          working={busy}
          listening={[]}
          mentioned={[]}
          showBack={!wide}
          onOpen={() => toast('Group info opens here.')}
          onNewChat={() => toast('A new chat with the same agents starts here.')}
        />
      ) : (
        <ChatHeader
          agent={agent}
          buddy={away ? 'offline' : busy ? 'working' : 'idle'}
          subtitle={params0.get('chat') ?? 'Async errors in Rust'}
          showBack={!wide}
          onNewChat={() => toast('A new chat starts here.')}
          onOpenAgent={() => toast('The agent’s page opens here.')}
          below={
            <div className="flex flex-col gap-1.5">
              <GoalChip goal={goal} onAction={(action) => action === 'clear' && setGoal(undefined)} />
              <AskingChip unasked={unasked} agent={ATLAS} onAskAgain={() => (setUnasked(false), toast.success('Atlas will ask first again'))} />
            </div>
          }
          backBadge={<BackBadge unread={unread} waiting={waiting} />}
          backHint={backHint(unread, waiting)}
          menu={wide && <ChatMenuButton menu={menu} />}
          call={<CallButton name={agent.name} live={inCall} plain={!wide} onCall={() => (useTalk.setState({ startedAt: Date.now() }), setInCall(true))} />}
          find={find.open && <FindBar find={find} onDone={find.done} />}
        />
      )}
      {!group && <ChatMenu menu={menu} />}
      {!group && (
        <StopAskingSheet
          open={!!stopAsking}
          agent={ATLAS}
          onClose={() => setStopAsking(null)}
          onConfirm={async () => {
            await new Promise((r) => setTimeout(r, 400))
            setUnasked('chat')
            if (stopAsking?.requestId) approve(stopAsking.requestId, 'once')
          }}
        />
      )}
      <Thread
        // Room under the header for what hangs there, as in the chat screen.
        className={cn(
          'flex-1',
          goal && unasked
            ? '[&_[role=log]]:pt-[calc(9.375rem+env(safe-area-inset-top))]'
            : goal || unasked
              ? '[&_[role=log]]:pt-[calc(7rem+env(safe-area-inset-top))]'
              : '[&_[role=log]]:pt-[calc(4.5rem+env(safe-area-inset-top))]',
        )}
        items={items}
        busy={busy}
        offers={scene === 'routines'}
        media={scene === 'routines' ? { sessionId: scene } : undefined}
        agent={group ? undefined : ATLAS}
        // (Rewriting your last message: it's ringed, and what came after it steps back.)
        editingId={editing ? items.findLast((i) => i.kind === 'user')?.id : undefined}
        onApprove={approve}
        onStopAsking={!group && unasked === false ? (requestId) => setStopAsking({ requestId }) : undefined}
        onAnswer={answer}
        onSecret={(requestId, value) =>
          window.setTimeout(
            () =>
              setItems((it) =>
                it.map((i) =>
                  i.kind === 'secret' && i.requestId === requestId ? { ...i, status: value ? 'sent' : 'skipped' } : i,
                ),
              ),
            500,
          )
        }
        onRetry={retry}
        onStopHelper={(subagentId) =>
          setItems((it) =>
            it.map((i) =>
              i.kind === 'helper' && i.subagentId === subagentId && i.status === 'running'
                ? { ...i, status: 'stopped', line: undefined, endedAt: Date.now() }
                : i,
            ),
          )
        }
        emptyState={
          <div className="flex flex-col items-center gap-4 pb-16 text-center">
            <Buddy hue={ATLAS.hue} size={96} seed="atlas" />
            <div>
              <h2 className="text-title font-semibold tracking-[-0.02em]">Atlas</h2>
              <p className="mt-1 max-w-72 text-subhead text-balance text-ink-2">
                Ask anything. I can search, read and get things done.
              </p>
            </div>
          </div>
        }
        footer={
          <div style={{ paddingBottom: inset }}>
            {group ? (
              <GroupComposer
                members={ROOM.members}
                onSend={send}
                onStop={stop}
                busy={busy}
                draftKey="playground-group"
              />
            ) : (
              <Composer
                handle={composer}
                onSend={send}
                onStop={stop}
                busy={busy}
                disabled={away}
                draftKey={`playground-${scene}`}
                editing={editing}
                onCancelEdit={() => (setEditing(false), composer.current?.setText(''))}
                above={() => <StillRunning running={busy ? undefined : running} stopping={stopping} onStop={stopRunning} />}
                // (A long name is cut as the chat screen cuts it.)
                placeholder={`Message ${agent.name.length > 22 ? `${agent.name.slice(0, 21).trimEnd()}…` : agent.name}`}
                more={MORE}
                accessory={<ModelChip {...model} />}
                // Dictation transcribes with the main agent's speech settings.
                voice="default"
              />
            )}
          </div>
        }
      />
    </div>
  )
}

/** The models an agent might have, put where the model sheet and chip read them, so they show without a Hermes. */
function useFakeModels() {
  const qc = useQueryClient()
  useState(() => {
    const none = params0.get('model') === 'none'
    const groups: ModelGroup[] = [
      { provider: 'openai', name: 'ChatGPT', models: ['gpt-6.1-sol', 'gpt-6.1-mini'].map((id) => ({ id, reasoning: true })) },
      { provider: 'anthropic', name: 'Claude', models: ['claude-opus-5', 'claude-sonnet-5'].map((id) => ({ id, reasoning: true })) },
    ]
    qc.setQueryData(['model-options', ATLAS.id], {
      groups: none ? [] : groups,
      current: none ? undefined : { model: 'gpt-6.1-sol', provider: 'openai' },
    })
    qc.setQueryData(['thinking', ATLAS.id], { level: 'medium', shown: true })
    qc.setQueryData(['timezone', ATLAS.id], 'Europe/Lisbon')
    qc.setQueryData(['routines', ATLAS.id], [])
  })
}

/** A photo and a file, as picked from the phone. */
async function fakeFiles(): Promise<File[]> {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 240
  const c = canvas.getContext('2d')!
  const sky = c.createLinearGradient(0, 0, 0, 240)
  sky.addColorStop(0, '#f4c38a')
  sky.addColorStop(1, '#e9977a')
  c.fillStyle = sky
  c.fillRect(0, 0, 240, 240)
  c.fillStyle = '#6b4a63'
  c.beginPath()
  c.moveTo(0, 150)
  c.lineTo(70, 110)
  c.lineTo(140, 160)
  c.lineTo(200, 105)
  c.lineTo(240, 140)
  c.lineTo(240, 240)
  c.lineTo(0, 240)
  c.fill()
  const photo = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'))
  return [
    ...(photo ? [new File([photo], 'hills.png', { type: 'image/png' })] : []),
    new File(['Seeds, compost, twine'], 'garden-list.md', { type: 'text/markdown' }),
  ]
}

const MEDIA_DIR = '/opt/data/murmur-media-test'

function mediaHistory(): ChatItem[] {
  const at = T0
  return [
    {
      kind: 'user',
      id: uid('u'),
      text: 'Here’s the photo and my notes',
      at,
      attachments: [
        { kind: 'image', name: 'sunny.png', path: `${MEDIA_DIR}/sunny.png` },
        { kind: 'file', name: 'list.md', path: `${MEDIA_DIR}/list.md`, size: 47 },
      ],
    },
    {
      kind: 'assistant',
      id: uid('a'),
      at,
      streaming: false,
      text: `Here’s everything, all in one place.\n\nMEDIA:${MEDIA_DIR}/sunny.png\n\nA short clip:\n\nMEDIA:${MEDIA_DIR}/clip.mp4\n\nAnd the tone: MEDIA:${MEDIA_DIR}/tone.mp3\n\nYour files:\n\nMEDIA:${MEDIA_DIR}/list.md\nMEDIA:${MEDIA_DIR}/data.json\nMEDIA:${MEDIA_DIR}/bundle.zip\n\nA remote one too:\n\n![A mountain lake](https://picsum.photos/id/1018/800/500)\n\n::preview{file="/opt/data/fruits-chart.html"}`,
    },
  ]
}

/** Hermes asking for what it must never see: a login, a code, a key. Then how each one settles. */
function secretsHistory(): ChatItem[] {
  const at = T0
  const ask = (ask: 'login' | 'code' | 'key', status: 'pending' | 'sent' | 'skipped' | 'expired', more: object = {}): ChatItem => ({
    kind: 'secret',
    id: uid('sc'),
    requestId: uid('r'),
    ask,
    status,
    speaker: ATLAS,
    ...more,
  })
  return [
    { kind: 'user', id: uid('u'), text: 'Book my usual table at Taberna da Rua das Flores', at },
    ask('login', 'sent', { site: 'tabernadaruadasflores.pt' }),
    ask('code', 'skipped', { site: 'tabernadaruadasflores.pt' }),
    ask('key', 'expired', { prompt: 'Enter your OpenTable API key', skill: 'opentable' }),
    { kind: 'assistant', id: uid('a'), at, streaming: false, text: 'Signed in. Their booking page wants one more thing:' },
    ask('login', 'pending', { site: 'opentable.com' }),
    ask('code', 'pending', { site: 'opentable.com', prompt: 'Sent by text to the number ending 42.' }),
    ask('key', 'pending', {
      prompt: 'Your OpenTable API key',
      skill: 'opentable',
      help: 'Find it at opentable.com/developers under Keys.',
    }),
  ]
}

/** A checkout: the agent's about to enter a card saved for any website. */
function payHistory(): ChatItem[] {
  const at = T0
  return [
    { kind: 'user', id: uid('u'), text: 'Order the Anker 7-in-1 USB-C hub from Best Buy, and ship it home', at },
    tool('browser_navigate', { url: 'https://www.bestbuy.com/anker-7-in-1-usb-c-hub' }, at + 1000, 2400),
    tool('browser_click', { element: 'Add to cart' }, at + 3600, 800),
    tool('browser_navigate', { url: 'https://www.bestbuy.com/checkout' }, at + 4600, 1900),
    {
      kind: 'assistant',
      id: uid('a'),
      at,
      streaming: false,
      text: 'It’s in your cart: **$39.99**, free shipping, here Friday. Paying with your Visa.',
    },
    {
      kind: 'approval',
      id: uid('ap'),
      requestId: 'pay',
      title: 'Atlas wants to pay with your card',
      command: 'www.bestbuy.com',
      prose: true,
      payment: { card: 'Visa •••• 4242', host: 'www.bestbuy.com', site: 'bestbuy.com', first: true },
      choices: ['once', 'deny'],
      status: 'pending',
    },
  ]
}

/** Steps in the agent's browser that Hermes asks about: on one site, on several, signing in, and doing more than browse. */
function browserHistory(): ChatItem[] {
  const at = T0
  const ask = (code: string, more: Partial<Extract<ChatItem, { kind: 'approval' }>> = {}): ChatItem => ({
    kind: 'approval',
    id: uid('ap'),
    requestId: uid('r'),
    status: 'pending',
    ...approvalText({
      who: 'Atlas',
      command: `browser_exec <<'PY'\n${code}\nPY`,
      patternKeys: ['browser_exec'],
      choices: ['once', 'session', 'always', 'deny'],
    }),
    ...more,
  })
  const step = (code: string) => tool('browser_exec', { code }, at, 2400)
  const open = '# Checking the price of the kettle\nnew_tab("https://www.johnlewis.com/kettles/blue")\nwait_for_load()\nprint(js("document.querySelector(\'.price\').innerText"))'
  const compare =
    '# Comparing prices\nfor url in ["https://www.johnlewis.com/kettles/blue", "https://www.argos.co.uk/product/9382716"]:\n    goto_url(url)\n    wait_for_load()\n    print(js("document.title"))'
  const signIn =
    '# Signing in to Argos\ngoto_url("https://www.argos.co.uk/login")\nwait_for_load()\nfill_input("#email", "sam@example.com")\nfill_input("#password", "tulips-4-ever")\njs("document.querySelector(\'button[type=submit]\').click()")'
  const basket = '# Adding it to the basket\nclick_at_xy(612, 488)\nwait_for_load()\nprint(page_info())'
  const save =
    '# Saving the receipt\nimport os\nresponse = http_get("https://www.argos.co.uk/orders/receipt.pdf")\nopen(os.path.expanduser("~/receipt.pdf"), "wb").write(response)'
  return [
    { kind: 'user', id: uid('u'), text: 'What does the blue kettle cost at John Lewis?', at },
    step(open),
    ask(open),
    { kind: 'user', id: uid('u'), text: 'And at Argos? Get it from there if it’s cheaper.', at: at + 60_000 },
    step(compare),
    ask(compare),
    step(basket),
    ask(basket),
    step(signIn),
    ask(signIn),
    step(save),
    ask(save, { choices: ['once', 'deny'] }),
    ask('goto_url(links[0])'),
    ask(open, { status: 'approved', choice: 'once' }),
    ask(open, { status: 'approved', choice: 'always' }),
    ask(open, { status: 'denied', choice: 'deny' }),
  ]
}

/** Files Hermes guards that the agent wants to edit: with what changes, as Hermes sends it, and from before it did. */
function filesHistory(): ChatItem[] {
  const at = T0
  const SAID = {
    ssh_config_write: ['SSH client config', 'The SSH config can carry ProxyCommand / Match exec directives that run commands, so writes require your approval.'],
    shell_rc_write: ['shell startup', 'Shell startup files run their commands in every new login shell, so writes require your approval.'],
    protected_instruction_file: ['protected agent-instruction', 'These files steer future agent behavior; approval is always required (not bypassed by auto-approve).'],
  }
  const ask = (key: keyof typeof SAID, given: string, change?: [op: string, path: string, diff: string], more: Partial<Extract<ChatItem, { kind: 'approval' }>> = {}): ChatItem => ({
    kind: 'approval',
    id: uid('ap'),
    requestId: uid('r'),
    status: 'pending',
    ...approvalText({
      who: 'Atlas',
      command: change ? `${change[0]} ${change[1]}\n${change[2]}` : `<write to ${given}>`,
      description: `Write to ${SAID[key][0]} file(s): ${given}. ${SAID[key][1]}`,
      choices: key === 'protected_instruction_file' ? ['once', 'deny'] : ['once', 'session', 'always', 'deny'],
      fileDiff: change && { path: change[1], partial: false, diff: change[2] },
    }),
    ...more,
  })
  const nas = ['write_file (new file)', '/opt/data/home/.ssh/config', '@@ -0,0 +1,3 @@\n+Host nas\n+  HostName 192.168.1.20\n+  User sam'] as [string, string, string]
  const soul =
    '@@ -1,5 +1,5 @@\n # Atlas\n \n-You are calm and brief.\n+You are cheerful, and a little longer when it helps.\n \n Always answer in English.'
  const agents = `@@ -0,0 +1,14 @@\n+# Garden\n+\n+${['Water the tomatoes before nine, and never the leaves.', 'Look at the forecast first. If rain is coming, skip a day.', 'Feed them on Sundays.', 'The hose is on a timer: turn it off in the app, not at the tap.', 'Ask before buying anything.', 'Keep a list of what was planted where in beds.md.', 'Say when something looks ill, with a picture.', 'In winter, look in once a week.'].map((line) => `- ${line}`).join('\n+')}`
  const both =
    '@@ -1,8 +1,8 @@\n *** Update File: /opt/data/garden/SOUL.md\n @@\n-You are calm and brief.\n+You are cheerful.\n *** Add File: /opt/data/garden/CLAUDE.md\n+# Garden\n+Read AGENTS.md.\n *** Delete File: /opt/data/garden/OLD.md'
  return [
    { kind: 'user', id: uid('u'), text: 'Can you reach the NAS over SSH?', at },
    ask('ssh_config_write', '~/.ssh/config', nas),
    ask('ssh_config_write', '~/.ssh/config', ['patch (replace)', '/opt/data/home/.ssh/config', '@@ -3 +3 @@\n-  User sam\n+  User admin\n@@ -9 +9 @@\n-  Port 22\n+  Port 2222']),
    ask('shell_rc_write', '~/.bashrc', ['patch (replace)', '/opt/data/home/.bashrc', '@@ -1,0 +2,2 @@\n+export PATH="$HOME/bin:$PATH"\n+export OPENAI_API_KEY=***']),
    { kind: 'user', id: uid('u'), text: 'Be a bit more cheerful from now on, and look after the garden.', at: at + 60_000 },
    ask('protected_instruction_file', 'SOUL.md', ['patch (replace)', '/opt/data/SOUL.md', soul]),
    ask('protected_instruction_file', 'AGENTS.md', ['write_file (new file)', '/opt/data/garden/AGENTS.md', agents]),
    ask('protected_instruction_file', 'SOUL.md, CLAUDE.md, OLD.md', ['patch', '/opt/data/garden/SOUL.md, /opt/data/garden/CLAUDE.md, /opt/data/garden/OLD.md', both]),
    ask('ssh_config_write', '~/.ssh/config'),
    ask('protected_instruction_file', 'SOUL.md'),
    ask('ssh_config_write', '~/.ssh/config', nas, { status: 'approved', choice: 'once' }),
    ask('ssh_config_write', '~/.ssh/config', nas, { status: 'approved', choice: 'always' }),
    ask('protected_instruction_file', 'SOUL.md', ['patch (replace)', '/opt/data/SOUL.md', soul], { status: 'denied', choice: 'deny' }),
  ]
}

/** Routines the agent suggests: one, several to choose from, one to change, and how each settles. */
function routinesHistory(): ChatItem[] {
  const at = T0
  const ask = (more: Partial<Extract<ChatItem, { kind: 'approval' }>>): ChatItem => ({
    kind: 'approval',
    id: uid('ap'),
    requestId: uid('r'),
    title: 'Set up this routine?',
    prose: true,
    choices: ['once', 'deny'],
    status: 'pending',
    ...more,
  })
  const plants = { name: 'Water the plants', schedule: { kind: 'cron', expr: '0 8 * * *' }, prompt: 'Remind me to water the plants on the balcony.', tools: [] } as const
  const trash = { name: 'Take out the trash', schedule: { kind: 'once', run_at: new Date(at + 6 * 3600_000).toISOString() }, prompt: 'Remind me to take out the trash.', tools: [], toolsets: [] } satisfies Suggestion
  const suggested = (name: string, suggests?: Suggestion): ChatItem => ({ ...(tool('cronjob_manage', { name }, at + 1000, 900) as Extract<ChatItem, { kind: 'tool' }>), label: 'Suggesting a routine', proposed: name, suggests })
  return [
    { kind: 'user', id: uid('u'), text: 'Can you keep an eye on my inbox in the mornings?', at },
    suggested('Morning inbox'),
    { kind: 'assistant', id: uid('a'), at, streaming: false, text: 'Happy to. I’d read what came in overnight and tell you only what matters:' },
    ask({
      command: 'Morning inbox',
      routine: {
        kind: 'new',
        pick: false,
        routines: [{ name: 'Morning inbox', schedule: { kind: 'cron', expr: '30 7 * * 1-5' }, prompt: 'Read the email that came in since yesterday evening. Tell me what needs an answer from me today, who it’s from and why, in a few short lines. Leave out newsletters, receipts and anything already answered.', tools: ['mcp'] }],
      },
    }),
    { kind: 'user', id: uid('u'), text: 'Remind me about the plants every day and the rent every month', at: at + 60_000 },
    suggested('Water the plants'),
    suggested('Pay the rent'),
    { kind: 'assistant', id: uid('a'), at: at + 62_000, streaming: false, text: 'Two reminders, then:' },
    ask({
      title: 'Set up these routines?',
      command: 'Water the plants and Pay the rent',
      routine: {
        kind: 'new',
        pick: true,
        routines: [{ ...plants, tools: [] }, { name: 'Pay the rent', schedule: { kind: 'cron', expr: '0 9 1 * *' }, first: '2027-01-01T09:00', prompt: 'Remind me to pay the rent.', tools: [] }],
      },
    }),
    { kind: 'user', id: uid('u'), text: 'Move the plants to weekdays, a bit later', at: at + 120_000 },
    ask({
      title: 'Change this routine?',
      command: 'Water the plants',
      routine: { kind: 'change', name: 'Water the plants', changes: [{ field: 'schedule', was: '0 8 * * *', now: '30 9 * * 1-5' }] },
    }),
    ask({ command: 'Read the news', status: 'denied', choice: 'deny', routine: { kind: 'new', pick: false, routines: [{ ...plants, name: 'Read the news', tools: [] }] } }),
    ask({ title: 'Change this routine?', command: 'Pay the rent', status: 'approved', choice: 'once', routine: { kind: 'change', name: 'Pay the rent', changes: [] } }),
    // Nobody was there to say yes: it can still be set up.
    suggested(trash.name, trash),
    ask({ command: trash.name, status: 'expired', routine: { kind: 'new', pick: false, routines: [trash] } }),
  ]
}

/** The quieter pieces of a thread: a notice, a side question, a command's output, an error. */
function cardsHistory(): ChatItem[] {
  const at = T0
  return [
    { kind: 'notice', id: uid('n'), text: 'Atlas switched to GPT‑6.1 Sol for this chat' },
    { kind: 'user', id: uid('u'), text: 'Find me a quiet café near Alfama with good Wi‑Fi', at },
    { kind: 'assistant', id: uid('a'), at, streaming: false, text: 'Try **Copenhagen Coffee Lab** on Rua Nova da Piedade: calm, big tables and fast Wi‑Fi.' },
    {
      kind: 'aside',
      id: uid('s'),
      question: 'Do they take cards?',
      answer: 'Yes, cards and Apple Pay. There’s no minimum spend.',
      status: 'done',
    },
    {
      kind: 'command',
      id: uid('c'),
      command: '/usage',
      output: 'Today        12 replies   48 steps\nThis week    61 replies  233 steps\nThis month  240 replies  911 steps',
      status: 'done',
    },
    { kind: 'user', id: uid('u'), text: 'https://www.example.com/a/really/long/link/that/keeps/going/and/going/without/any/spaces/at/all?ref=murmur', at },
    { kind: 'error', id: uid('e'), message: 'Atlas couldn’t finish that reply. The connection dropped partway through.', retryable: true },
  ]
}

const SCENES: { value: Scene; label: string }[] = [
  { value: 'media', label: 'Media' },
  { value: 'solo', label: 'Solo' },
  { value: 'live', label: 'Live' },
  { value: 'group', label: 'Group' },
  { value: 'empty', label: 'Empty' },
  { value: 'cards', label: 'Cards' },
  { value: 'mail', label: 'Mail' },
  { value: 'long', label: 'Long' },
  { value: 'secrets', label: 'Logins' },
  { value: 'pay', label: 'Pay' },
  { value: 'browser', label: 'Browser' },
  { value: 'files', label: 'Files' },
  { value: 'routines', label: 'Routines' },
  { value: 'helpers', label: 'Helpers' },
  { value: 'wakes', label: 'Wakes' },
  { value: 'running', label: 'Running' },
  { value: 'days', label: 'Days' },
  { value: 'diagrams', label: 'Diagrams' },
  { value: 'errors', label: 'Errors' },
]

/** Raw errors as Hermes passes them on, and what Murmur says instead. */
const RAW_ERRORS = [
  'Error code: 401 - {"error": {"message": "Incorrect API key provided: sk-proj-***", "code": "invalid_api_key"}}',
  'anthropic.AuthenticationError: invalid x-api-key',
  'Error code: 429 - {"error": {"message": "You exceeded your current quota, please check your plan and billing details.", "code": "insufficient_quota"}}',
  'Your credit balance is too low to access the Anthropic API.',
  "This model's maximum context length is 128000 tokens. However, your messages resulted in 130512 tokens.",
  'prompt is too long: 210000 tokens > 200000 maximum',
  'Rate limit reached for gpt-4o on tokens per min. Please try again in 6s.',
  'Tool crashed: unexpected EOF while parsing\nTraceback (most recent call last): …',
]

/** The resting note in a chat whose question Murmur's server can keep. */
function HeldDemo({ held: start = false }: { held?: boolean }) {
  const [held, setHeld] = useState(start)
  const [until] = useState(() => Date.now() + 65 * 60_000)
  return (
    <AskAgainContext.Provider value={{ held, onHold: () => setHeld(true), onLetGo: () => setHeld(false) }}>
      <ErrorNote
        item={{ kind: 'error', id: 'held', message: RESTING, retryable: true, restingUntil: until }}
        onRetry={() => toast('Trying now')}
        onAction={(a) => toast(ERROR_ACTION_LABEL[a])}
      />
    </AskAgainContext.Provider>
  )
}

function ErrorsGallery() {
  return (
    <div className="hue-scope min-h-dvh bg-bg" style={{ '--hue': ATLAS.hue } as CSSProperties}>
      <div className="mx-auto max-w-[736px] space-y-6 px-4 pt-[calc(env(safe-area-inset-top)+24px)] pb-16 sm:px-6">
        <h1 className="text-title font-semibold tracking-[-0.02em]">Errors</h1>
        {[
          { label: 'A limit, with when it lifts', until: Date.now() + 65 * 60_000 },
          { label: 'A limit that lifts tomorrow', until: Date.now() + 20 * 3_600_000 },
          { label: 'A limit about to lift', until: Date.now() + 12 * 60_000 },
          { label: 'A limit that has lifted', until: Date.now() - 1000 },
        ].map(({ label, until }) => (
          <section key={label} className="space-y-2">
            <p className="font-mono text-caption text-ink-3">{label}</p>
            <ErrorNote
              item={{ kind: 'error', id: label, message: RESTING, retryable: true, restingUntil: until }}
              onRetry={() => toast('Trying again')}
              onAction={(a) => toast(ERROR_ACTION_LABEL[a])}
            />
          </section>
        ))}
        <section className="space-y-2">
          <p className="font-mono text-caption text-ink-3">A limit, where Murmur can ask again by itself (tap to keep, cancel)</p>
          <HeldDemo />
        </section>
        <section className="space-y-2">
          <p className="font-mono text-caption text-ink-3">A limit Murmur is waiting out</p>
          <HeldDemo held />
        </section>
        <section className="space-y-2">
          <p className="font-mono text-caption text-ink-3">Hermes holding the reply to try again by itself</p>
          <Work
            live
            hue={ATLAS.hue}
            seed={ATLAS.id}
            items={[{ kind: 'tool', id: 'wait', name: LIMIT_WAIT, label: WAITING_ON_LIMIT, detail: 'until 9:52 PM', status: 'running', startedAt: Date.now() }]}
          />
          <Work
            live={false}
            hue={ATLAS.hue}
            seed={ATLAS.id}
            items={[{ kind: 'tool', id: 'waited', name: LIMIT_WAIT, label: WAITING_ON_LIMIT, status: 'done', startedAt: Date.now() - 1_207_000, endedAt: Date.now() }]}
          />
        </section>
        {RAW_ERRORS.map((raw) => {
          const { text, action } = explainError(raw)
          return (
            <section key={raw} className="space-y-2">
              <p className="font-mono text-caption break-words text-ink-3">
                {raw.split('\n')[0]}
                <span className="ml-2 font-sans font-medium text-ink-2">→ {action ? ERROR_ACTION_LABEL[action] : 'no action'}</span>
              </p>
              <ErrorNote
                item={{ kind: 'error', id: raw, message: text, retryable: true }}
                onRetry={() => toast('Trying again')}
                onAction={(a) => toast(ERROR_ACTION_LABEL[a])}
              />
            </section>
          )
        })}
      </div>
      <Toaster position="top-center" toastOptions={{ className: 'murmur-toast' }} />
    </div>
  )
}

export function Playground() {
  const [scene, setScene] = useState<Scene>(() => {
    const s = new URLSearchParams(location.search).get('scene')
    return SCENES.some((o) => o.value === s) ? (s as Scene) : 'live'
  })
  const pick = (s: Scene) => {
    history.replaceState(null, '', `?scene=${s}`)
    setScene(s)
  }
  return (
    <>
      {scene === 'errors' ? <ErrorsGallery /> : <Chat key={scene} scene={scene} />}
      {!new URLSearchParams(location.search).has('bare') && (
        <div className="fixed top-[calc(env(safe-area-inset-top)+10px)] right-3 z-30 hidden sm:block">
          <Segmented value={scene} options={SCENES} onChange={pick} className="glass shadow-float" />
        </div>
      )}
    </>
  )
}
