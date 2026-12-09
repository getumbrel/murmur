import { useEffect, type RefObject } from 'react'
import { ScanLine } from 'lucide-react'
import { Label } from '@/ui/field'
import { Field, Note } from '@/features/connection/fields'
import type { Device, Problem } from './relay'
import { ADDRESS_EXAMPLE, GET_MURMUR_URL, addressProblem, scanWords } from './words'

// "Enter an address": for a Murmur the app can't find by looking (it's on
// the internet, or the app isn't allowed to look). One field, typed the way
// it's typed into a browser, and the keyboard's Go connects. What's wrong with
// an address is said under the field, which takes a red ring, the way Apps
// says it; typing again takes the complaint away. Where the app can scan a
// code, a small scan glyph at the field's end opens the camera for one.

export type AddressFieldProps = {
  field: RefObject<HTMLInputElement | null>
  value: string
  onChange: (value: string) => void
  /** Being checked, or opening: what's typed meanwhile isn't taken. */
  busy?: boolean
  /** Why the address as it was sent didn't work; 'unknown' when the app itself didn't answer. */
  problem?: Problem | 'unknown'
  device?: Device
  /** Opens the device's Settings on Murmur's page, where the app has a way to. */
  onSettings?: () => void
  /** Opens the camera for a code, where the app can scan one. */
  onScan?: () => void
}

export function AddressField({ field, value, onChange, busy, problem, device, onSettings, onScan }: AddressFieldProps) {
  // The screen is for typing: the keyboard comes up with it. (Not when it opens already on its way, with a code the camera saw.)
  useEffect(() => {
    if (!busy) field.current?.focus({ preventScroll: true })
  }, [field])

  return (
    <div className="animate-rise [animation-delay:120ms]">
      <Label htmlFor="address">Address</Label>
      <div className="relative">
        <Field
          id="address"
          ref={field}
          value={value}
          // (Not read-only while it's checked: iOS puts the keyboard away for that, and it's wanted again if the address is wrong.)
          onChange={(e) => busy || onChange(e.target.value)}
          placeholder={ADDRESS_EXAMPLE}
          type="url"
          inputMode="url"
          enterKeyHint="go"
          autoComplete="url"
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
      <Note tone="danger">
        {problem && (
          <>
            {addressProblem(problem === 'unknown' ? undefined : problem, device)}
            {problem === 'hermes' && (
              <>
                {' '}
                <a href={GET_MURMUR_URL} target="_blank" rel="noopener" className={more}>
                  How to get Murmur
                </a>
              </>
            )}
            {problem === 'local-network-denied' && onSettings && (
              <>
                {' '}
                <button type="button" onClick={onSettings} className={more}>
                  Open Settings
                </button>
              </>
            )}
          </>
        )}
      </Note>
    </div>
  )
}

/** The way on from a complaint, in the accent so it isn't read as part of what went wrong. */
const more = 'font-medium whitespace-nowrap text-accent underline-offset-2 hover:underline'
