import { Fragment, memo, useRef, useState, type ReactNode } from 'react'
import { motion } from 'motion/react'
import * as Popover from '@radix-ui/react-popover'
import { Ban, Check, Clock, Ellipsis, LockKeyhole } from 'lucide-react'
import { Buddy } from '@/ui/buddy'
import { Button, IconButton } from '@/ui/button'
import { BrowserIcon, IconChip, WriteIcon } from '@/ui/icons'
import { cn } from '@/lib/cn'
import { haptic } from '@/lib/haptics'
import { everySite, type BrowserApproval } from '@shared/browser-approval.ts'
import type { SendApproval } from '@shared/mail-approval.ts'
import { cardFromLabel } from '@/state/vault'
import { CardFace } from '@/features/vault/card-face'
import { SiteAddress, SiteIcon } from '@/features/vault/site-icon'
import { isOffer, keptOf, type RoutineApproval } from '@shared/routine-approval.ts'
import { placeOf, type FileChange, type WriteApproval } from '@shared/write-approval.ts'
import type { Suggesting } from '@/state/suggestions'
import { RoutinePreview, SetUp } from './routine-ask'
import type { ApprovalChoice, CardPayment, ChatItem } from './types'
import { Swap, arrive } from './collapse'
import { Folded } from './folded'

type Item = Extract<ChatItem, { kind: 'approval' }>

const RECEIPT = {
  once: 'Allowed',
  session: 'Allowed for this chat',
  always: 'Always allowed',
  deny: 'Not allowed',
} satisfies Record<ApprovalChoice, string>

/** An email's card asks Send or Don't send, and its receipt says which. */
const EMAIL = { once: 'Send', deny: 'Don’t send' } as const
const EMAIL_RECEIPT = { approved: 'Send approved', denied: 'Not sent' } as const
/** A saved card's asks Use card or Not now. */
const PAY = { once: 'Use card', deny: 'Not now' } as const
const PAY_RECEIPT = { approved: 'Card used', denied: 'Card not used' } as const
/** A routine's asks Set it up or Not now; one to change, Change it. */
const ROUTINE_RECEIPT = {
  new: { approved: 'Set up', denied: 'Not set up' },
  change: { approved: 'Changed', denied: 'Not changed' },
} as const

/** The answers a card takes. `kept`: with a yes to several routines, which of them, by their place on it. False: it couldn't be answered, and still waits. */
export type OnApprove = (requestId: string, choice: ApprovalChoice, key?: string, kept?: number[]) => unknown

/**
 * A card's answers, on a phone: side by side at equal width, the refusal on the left and the go-ahead on
 * the right, under the thumb. Each is half the row and never narrower than its words, so when the words
 * can't fit (a long language, large text) the row wraps instead, and it wraps upward: the go-ahead lands
 * on top, full width, as the stack always had it. A third answer leaves the go-ahead a line of its own
 * above the other two. (Half, less a pixel: halves that round up would wrap a row that fits.) In a roomy
 * card they're as wide as their words, at the card's right.
 */
export const ANSWERS = 'flex flex-wrap-reverse gap-2 @min-[26rem]/card:justify-end'
export const ANSWER = 'h-11 min-w-max flex-[1_1_calc(50%-0.25rem-1px)] whitespace-nowrap pointer-coarse:min-h-[44px] @min-[26rem]/card:h-10 @min-[26rem]/card:flex-none'

export const ApprovalCard = memo(function ApprovalCard({
  item,
  hue,
  seed,
  onApprove,
  onStopAsking,
  suggested = [],
  offers,
}: {
  item: Item
  hue: number
  seed?: string
  onApprove: OnApprove
  /** It's for routines the agent only suggested, by these steps: once they're set up, their cards take this one's place. */
  suggested?: Suggesting[]
  /** One it ran out on can still be set up. */
  offers?: boolean
  /** Where the chat can stop asking altogether, the card's "…" offers it. */
  onStopAsking?: (requestId: string, key?: string) => void
}) {
  const pending = item.status === 'pending'
  // Settled while you watched (not loaded that way): the receipt marks the moment.
  const watched = useRef(pending)
  return (
    <Swap id={pending ? 'card' : 'receipt'}>
      {pending ? (
        <Card key={item.ask?.key} item={item} hue={hue} seed={seed} onApprove={onApprove} onStopAsking={onStopAsking} />
      ) : (
        <Settled item={item} seed={suggested.length || isOffer(item.routine) ? seed : undefined} suggested={suggested} offers={offers}>
          <Receipt item={item} fresh={watched.current} />
        </Settled>
      )}
    </Swap>
  )
})

function Card({
  item,
  hue,
  seed,
  onApprove,
  onStopAsking,
}: {
  item: Item
  hue: number
  seed?: string
  onApprove: OnApprove
  onStopAsking?: (id: string, key?: string) => void
}) {
  const [sent, setSent] = useState<ApprovalChoice>()
  // Several routines: each is ticked to begin with, and a yes is for the ones still ticked.
  const several = item.routine?.kind === 'new' && item.routine.pick ? item.routine.routines.length : 0
  const [picked, setPicked] = useState(() => Array.from({ length: several }, (_, i) => i))
  const has = (c: ApprovalChoice) => item.choices.includes(c)
  const choose = async (c: ApprovalChoice) => {
    // Allowed (or sent, or the card used): a tap you can feel, as sending is.
    if (c !== 'deny') haptic()
    setSent(c)
    const took = await onApprove(item.requestId, c, item.ask?.key, several && c !== 'deny' ? picked : undefined)
    if (took === false) setSent(undefined)
  }
  // What "…" holds: this kind of thing for the rest of the chat, and (for a command, never an
  // email, a card or what an agent goes by, which are each looked at) not being asked in this chat at all.
  const forChat = has('session') && !item.email
  const stopAsking = onStopAsking && has('once') && !item.email && !item.payment && !item.routine && item.write?.kind !== 'instructions'
  const option = 'flex h-10 w-full items-center rounded-md px-3 text-subhead whitespace-nowrap hover:bg-fill-1'
  const button = (c: ApprovalChoice, label: string, variant: 'primary' | 'secondary') =>
    has(c) && (c === 'once' || c === 'deny' || !item.email) && (
      <Button
        variant={variant}
        className={ANSWER}
        disabled={(!!sent && sent !== c) || (c === 'once' && several > 0 && !picked.length)}
        loading={sent === c}
        onClick={() => choose(c)}
      >
        {label}
      </Button>
    )

  return (
    <motion.section
      {...arrive}
      aria-label={item.title}
      className="@container/card rounded-xl bg-elevated p-4 shadow-[inset_0_0_0_0.5px_var(--line-strong)]"
    >
      <div className="flex items-center gap-3">
        <Buddy hue={hue} size={28} state="waiting" seed={seed} />
        <h3 className="min-w-0 flex-1 text-subhead font-semibold tracking-[-0.01em]">{item.title}</h3>
        {(forChat || stopAsking) && (
          <Popover.Root>
            <Popover.Trigger asChild>
              <IconButton label="More options" size="sm" className="-my-1 -mr-1.5" disabled={!!sent}>
                <Ellipsis size={18} strokeWidth={2} />
              </IconButton>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                align="end"
                sideOffset={6}
                className="z-50 animate-fade rounded-lg bg-elevated p-1 shadow-float ring-[0.5px] ring-line-strong"
              >
                {forChat && (
                  <Popover.Close asChild>
                    <button type="button" onClick={() => choose('session')} className={option}>
                      Allow for this chat
                    </button>
                  </Popover.Close>
                )}
                {stopAsking && (
                  <Popover.Close asChild>
                    <button type="button" onClick={() => onStopAsking(item.requestId, item.ask?.key)} className={option}>
                      Stop asking in this chat…
                    </button>
                  </Popover.Close>
                )}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        )}
      </div>

      {item.email ? (
        <EmailPreview email={item.email} />
      ) : item.payment ? (
        <PaymentPreview payment={item.payment} />
      ) : item.routine ? (
        <RoutinePreview asked={item.routine} agentId={seed} picked={picked} onPick={setPicked} />
      ) : item.browser ? (
        <BrowserPreview browser={item.browser} />
      ) : item.write ? (
        <WritePreview write={item.write} />
      ) : (
        (item.price || item.command) && <Command text={[item.price, item.command].filter(Boolean).join('\n')} prose={item.prose} />
      )}

      {(item.payment || item.cut || item.choices.length > 0) && <div className="mt-4 flex flex-col gap-3 @min-[26rem]/card:flex-row @min-[26rem]/card:items-center">
        {item.payment && (
          <p className="flex min-w-0 flex-1 items-center gap-1.5 text-caption text-ink-3">
            <LockKeyhole size={12} strokeWidth={2} aria-hidden className="flex-none" />
            <span className="min-w-0">Goes only to this site, never into this chat.</span>
          </p>
        )}
        {item.cut && <p className="min-w-0 flex-1 text-caption text-ink-2">There’s more than can be shown here.</p>}
        <div className={cn(ANSWERS, '@min-[26rem]/card:ml-auto')}>
          {button('deny', item.email ? EMAIL.deny : item.payment ? PAY.deny : item.routine ? 'Not now' : 'Don’t allow', 'secondary')}
          {button('always', 'Always allow', 'secondary')}
          {button('once', item.email ? EMAIL.once : item.payment ? PAY.once : item.routine ? routineYes(item.routine, picked.length) : 'Allow', 'primary')}
        </div>
      </div>}
    </motion.section>
  )
}

const Command = ({ text, prose }: { text: string; prose?: boolean }) => (
  <div className="mt-3 rounded-sm bg-sunken px-3 py-2.5 ring-[0.5px] ring-line">
    <Folded as="pre" lines="line-clamp-2" className={prose ? SAID : CODE}>
      {text}
    </Folded>
  </div>
)

/** Words as they're said, and code as it's written. */
const SAID = 'font-sans text-subhead leading-5 wrap-break-word text-ink'
export const CODE = 'font-mono text-footnote leading-5 tracking-normal wrap-anywhere text-ink'

const routineYes = (asked: RoutineApproval, picked: number) =>
  asked.kind === 'change' ? 'Change it' : asked.routines.length === 1 ? 'Set it up' : picked === 2 && asked.routines.length === 2 ? 'Set up both' : picked ? `Set up ${picked}` : 'Set up'

/** What a card leaves behind: routines you said yes to are there themselves, one it ran out on can still be set up, and everything else has its receipt. */
function Settled({ item, seed, suggested, offers, children }: { item: Item; seed?: string; suggested: Suggesting[]; offers?: boolean; children: ReactNode }) {
  const late = item.status === 'expired' && suggested.length > 0
  const kept = late || item.status === 'approved' ? keptOf(item.routine, item.kept) : []
  if (!seed || !kept.length) return children
  return (
    <SetUp agentId={seed} names={kept.map((r) => r.name)} steps={late ? suggested : undefined} open={late && offers} settled={item.settled}>
      {children}
    </SetUp>
  )
}

function Receipt({ item, fresh }: { item: Item; fresh: boolean }) {
  const allowed = item.status === 'approved'
  const label =
    item.status === 'expired' && !item.routine
      ? 'Request timed out'
      : item.email
        ? EMAIL_RECEIPT[allowed ? 'approved' : 'denied']
        : item.payment
          ? PAY_RECEIPT[allowed ? 'approved' : 'denied']
          : item.routine
            ? ROUTINE_RECEIPT[item.routine.kind][allowed ? 'approved' : 'denied']
            : item.choice
              ? RECEIPT[item.choice]
              : allowed
                ? 'Allowed'
                : 'Not allowed'
  const Icon = item.status === 'expired' ? Clock : allowed ? Check : Ban
  return (
    <p
      className={cn(
        'flex h-8 min-w-0 items-center gap-2 text-footnote text-ink-3',
        fresh && allowed && 'receipt-tint -mx-2 px-2',
      )}
    >
      <Icon size={14} strokeWidth={2} aria-hidden className={cn('flex-none', allowed && 'text-success')} />
      <span className="flex-none text-ink-2">{label}</span>
      <span aria-hidden>·</span>
      <span className={cn('truncate', item.command && !item.prose && 'font-mono text-caption tracking-normal')}>
        {item.payment ? <SiteAddress host={item.payment.host} own={ownName(item.payment)} /> : receiptOf(item)}
      </span>
    </p>
  )
}

/** What it was about: of several routines, the ones a yes was for, and of a browser step its site or of a file its name, unless the yes was for every one from now on. */
function receiptOf({ title, command, prose, email, routine, kept, browser, write, choice }: Item) {
  if (routine?.kind === 'new' && kept) return keptOf(routine, kept).map((r) => r.name).join(', ')
  const lasts = choice === 'session' || choice === 'always'
  return ((!prose || email || routine || ((browser || write) && !lasts)) && command) || title
}

/** The name the site is registered under, as Hermes gives it, where its address ends in it. */
const ownName = ({ host, site }: CardPayment) => {
  const bare = host.replace(/:\d+$/, '')
  return site && `.${bare}`.endsWith(`.${site}`) ? host.slice(bare.length - site.length) : undefined
}

/**
 * The site the card goes to and the card. The name the site is registered
 * under is in full ink and what comes before it quieter ("www.", "checkout."),
 * so a look-alike such as "bestbuy.com.deals.shop" reads as the shop it is.
 */
function PaymentPreview({ payment }: { payment: CardPayment }) {
  const { brand } = cardFromLabel(payment.card)
  const own = ownName(payment)
  return (
    <div className="mt-3 overflow-hidden rounded-sm bg-sunken ring-[0.5px] ring-line">
      <div className="flex items-center gap-3 px-3 py-2.5">
        <SiteIcon host={payment.host} own={own} size={32} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-body font-semibold tracking-[-0.01em]">
            <SiteAddress host={payment.host} own={own} />
          </p>
          {payment.first !== undefined && (
            <p className={cn('text-footnote', payment.first ? 'text-warning' : 'text-ink-3')}>
              {payment.first ? 'First time here' : 'Used here before'}
            </p>
          )}
        </div>
      </div>
      <div className="hairline-t flex items-center gap-3 px-3 py-2.5">
        <span className="flex w-8 flex-none justify-center">
          <CardFace size="row" brand={brand} />
        </span>
        <p className="min-w-0 flex-1 truncate text-subhead text-ink">{payment.card}</p>
      </div>
    </div>
  )
}

/**
 * Which site the agent's browser is wanted on, whole however long it is, and
 * the step's code for whoever asks to see it. Beside the browser's own icon,
 * never the site's, which a look-alike could borrow. The address one borrows
 * is quieter than its own.
 */
function BrowserPreview({ browser }: { browser: BrowserApproval }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="mt-3 overflow-hidden rounded-sm bg-sunken ring-[0.5px] ring-line">
      <div className="flex items-center gap-3 px-3 py-2.5">
        <IconChip icon={BrowserIcon} size={32} />
        <div className="min-w-0 flex-1">
          {browser.sites.length ? (
            <p className="text-body font-semibold tracking-[-0.01em] wrap-anywhere">
              {everySite(browser)
                .split(/([, ]+)/)
                .map((word, i) => (
                  <SiteAddress key={i} host={word} whole />
                ))}
            </p>
          ) : (
            <p className="text-subhead text-ink-2">{browser.unnamed ? 'It doesn’t say which site' : 'The page it has open'}</p>
          )}
          {browser.more && <p className="text-footnote text-warning">Does more than browse</p>}
        </div>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="relative flex-none text-footnote font-medium text-ink-2 select-none hover:text-ink after:absolute after:-inset-x-3 after:-inset-y-3.5"
        >
          {open ? 'Hide code' : 'Show code'}
        </button>
      </div>
      {open && (
        <pre className="hairline-t px-3 py-2.5 font-mono text-footnote leading-5 tracking-normal wrap-anywhere whitespace-pre-wrap text-ink">
          {browser.code}
        </pre>
      )}
    </div>
  )
}

/** The files it wants to edit and what changes in each, as far as Hermes says (from 1.1.2). */
const WritePreview = ({ write }: { write: WriteApproval }) =>
  write.files.length > 0 && (
    <div className="mt-3 overflow-hidden rounded-sm bg-sunken ring-[0.5px] ring-line">
      {write.files.map((file, i) => (
        <div key={i} className={cn(i > 0 && 'hairline-t')}>
          <FileRow file={file} />
          {file.lines.length > 0 && (
            <div className="hairline-t px-3 pt-2 pb-2.5">
              <Folded as="pre" lines="line-clamp-8" className={write.kind === 'instructions' ? SAID : CODE}>
                <Change lines={file.lines} />
              </Folded>
            </div>
          )}
        </div>
      ))}
    </div>
  )

function FileRow({ file: { path, how, to } }: { file: FileChange }) {
  const { name, folder } = placeOf(path)
  const where =
    how === 'new' ? `New file${folder && ` in ${folder}`}` : how === 'gone' ? `Deletes it${folder && ` from ${folder}`}` : how === 'moved' ? `Moves to ${to}` : folder
  return (
    <div className="flex items-center gap-3 px-3 py-2.5">
      <IconChip icon={WriteIcon} size={32} />
      <div className="min-w-0 flex-1">
        <p className="text-body font-semibold tracking-[-0.01em] wrap-anywhere">{name}</p>
        {where && <p className={cn('text-footnote wrap-anywhere', how === 'gone' ? 'text-warning' : 'text-ink-3')}>{where}</p>}
      </div>
    </div>
  )
}

/** What goes, struck through, above what comes, with what stays around them quiet. */
export const Change = ({ lines }: { lines: FileChange['lines'] }) =>
  lines.map(({ is, text }, i) => (
    <Fragment key={i}>
      {i > 0 && '\n'}
      {is === 'goes' ? (
        // (Each line from where its words begin.)
        text.split(/^([ \t]+)/m).map((part, j) => (j % 2 ? part : <del key={j} className="text-ink-3 line-through decoration-ink-3/50">{part}</del>))
      ) : is === 'comes' ? (
        <ins className="no-underline">{text}</ins>
      ) : (
        <span className="text-ink-3">{text}</span>
      )}
    </Fragment>
  ))

/**
 * The email, as it will go: who it's to, from which account, its subject and
 * every word of it. Long ones fold after a few lines, with Show more.
 */
function EmailPreview({ email }: { email: SendApproval }) {
  const line = (label: string, people: string[]) =>
    people.length > 0 && (
      <>
        <dt className="text-ink-3">{label}</dt>
        <dd className="min-w-0 wrap-break-word text-ink">
          {people.map((p, i) => {
            const { name, address } = recipient(p)
            return (
              <span key={i}>
                {i > 0 && ', '}
                {name ? (
                  <>
                    {name} <span className="text-ink-3">{address}</span>
                  </>
                ) : (
                  address
                )}
              </span>
            )
          })}
        </dd>
      </>
    )

  return (
    <div className="mt-3 overflow-hidden rounded-sm bg-sunken ring-[0.5px] ring-line">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 px-3 pt-2.5 pb-2 text-footnote">
        {line('To', email.to)}
        {line('Cc', email.cc)}
        {line('Bcc', email.bcc)}
        {line('From', [email.from])}
      </dl>
      <div className="hairline-t px-3 pt-2 pb-2.5">
        <p className={cn('text-subhead font-semibold tracking-[-0.01em]', !email.subject && 'text-ink-3')}>
          {email.subject || 'No subject'}
        </p>
        <Folded lines="line-clamp-6" className={cn('mt-1 text-subhead leading-5 wrap-break-word', email.body ? 'text-ink-2' : 'text-ink-3')}>
          {email.body || 'No text'}
        </Folded>
      </div>
    </div>
  )
}

/** "Priya Raman <priya@example.org>" → its name and address apart. */
function recipient(text: string) {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(text)
  return m && m[1].trim() ? { name: m[1].trim(), address: m[2].trim() } : { name: '', address: text.trim() }
}
