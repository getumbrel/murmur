// The apps you can text an agent from, and how to ask Hermes how the agent is doing in one.

export type Messenger = 'telegram' | 'whatsapp' | 'matrix'

/** What Hermes finds there: how it's doing, in a word of its own, and why when that isn't well. */
export type Look = { state?: string | null; message?: string }

/**
 * Asks about one alone, as the Test button in Hermes's dashboard does: a POST, though all it does is look. Hermes's
 * list of them all says the same, but goes through every add-on it could install for each answer, and chats wait
 * while it does (docs/hermes/workarounds.md).
 */
export const lookPath = (on: Messenger, profile: string) => `/api/messaging/platforms/${on}/test?profile=${encodeURIComponent(profile)}`

/** Whether a request is one of those, which does no harm twice. */
export const onlyLooks = (path: string) => /^\/api\/messaging\/platforms\/\w+\/test\?/.test(path)

/**
 * Whether it's set up there: switched on, with what it needs to sign in. Hermes calls one that isn't "disabled", and
 * also a WhatsApp that is but has no phone linked to it any more. Only its words tell the two apart.
 */
export const isSetUp = ({ state, message = '' }: Look) => state !== 'not_configured' && (state !== 'disabled' || /not paired/i.test(message))
