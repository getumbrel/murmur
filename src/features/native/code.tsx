import { Fragment, useEffect, type RefObject } from 'react'
import { MotionConfig } from 'motion/react'
import { ScanLine } from 'lucide-react'
import { Label } from '@/ui/field'
import { Field, Note } from '@/features/connection/fields'
import type { Device, Problem } from './relay'
import { codeProblem, scanWords } from './words'

// "Enter the code": for a code that's copied rather than scanned (Murmur open
// in this same device's browser, or a camera that can't be used). One field,
// and the keyboard's Go connects. What's wrong with a code is said under the
// field, which takes a red ring, the way Apps says it; typing again takes the
// complaint away. A Murmur that's slow to answer is said in the same place,
// quietly, until it answers. Where the app can scan a code, a small scan glyph
// at the field's end opens the camera for one.

export type CodeFieldProps = {
  field: RefObject<HTMLInputElement | null>
  value: string
  onChange: (value: string) => void
  /** Being shown to its Murmur, or opening: what's typed meanwhile isn't taken. */
  busy?: boolean
  /** Why the code as it was sent didn't work; 'unknown' when the app itself didn't answer. */
  problem?: Problem | 'unknown'
  /** Its Murmur has been a while answering: said quietly where a problem would be, which takes its place if there's one. */
  slow?: boolean
  device?: Device
  /** Opens the camera for a code, where the app can scan one. */
  onScan?: () => void
  /** A code from a link is about to be sent from here: no keyboard for it (it comes up if the code doesn't work). */
  arriving?: boolean
}

/** Each sentence kept whole where it fits, so a line breaks between them rather than leaving a word or two alone. */
const sentences = (text: string) =>
  text.split(/(?<=\.) /).map((sentence, i) => (
    <Fragment key={i}>
      {i > 0 && ' '}
      <span className="inline-block">{sentence}</span>
    </Fragment>
  ))

export function CodeField({ field, value, onChange, busy, problem, slow, device, onScan, arriving }: CodeFieldProps) {
  // The screen is for typing: the keyboard comes up with it. (Not when it opens already on its way, with a code the camera
  // saw or a link brought: that one is sent before anything could be typed.)
  useEffect(() => {
    if (!busy && !arriving) field.current?.focus({ preventScroll: true })
  }, [field])

  return (
    <div className="animate-rise [animation-delay:120ms]">
      <Label htmlFor="code">Code</Label>
      <div className="relative">
        <Field
          id="code"
          ref={field}
          value={value}
          // (Not read-only while it's checked: iOS puts the keyboard away for that, and it's wanted again if the code is wrong.)
          onChange={(e) => busy || onChange(e.target.value)}
          placeholder="murmur://anywhere/…"
          type="url"
          inputMode="url"
          enterKeyHint="go"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          invalid={!!problem}
          className={onScan ? 'pr-12' : undefined}
        />
        {onScan && (
          <button
            type="button"
            onClick={onScan}
            disabled={busy}
            aria-label={scanWords.offer}
            className="absolute top-0 right-0 grid size-12 place-items-center rounded-xl text-accent transition-[color,opacity] select-none hover:brightness-110 focus-visible:-outline-offset-2 active:opacity-70 disabled:opacity-40"
          >
            <ScanLine size={20} strokeWidth={2} />
          </button>
        )}
      </div>
      {/* (Only a fade where motion is reduced, as everywhere in Murmur.) */}
      <MotionConfig reducedMotion="user">
        <Note tone={problem ? 'danger' : 'quiet'}>
          {problem
            ? codeProblem(problem === 'unknown' ? undefined : problem, device)
            : slow && sentences(scanWords.still)}
        </Note>
      </MotionConfig>
    </div>
  )
}
