// The lane this file runs in (setup.ts): a Hermes, a fake model and a Murmur that no other file is using meanwhile.

import { beforeEach, inject } from 'vitest'

// Vitest numbers what runs at once from 1, and a file takes the lowest number that's free.
const number = Number(process.env.VITEST_POOL_ID)
const lane = inject('lanes')[number - 1]!

/** Murmur's server, which every test goes through. */
export const MURMUR = lane.murmur
/** The fake model: `local` from the tests, `forHermes` from inside its container. */
export const MODEL = lane.model
/** The Hermes container, directly (only the sign-in tests skip Murmur). */
export const HERMES = lane.hermes

beforeEach(({ onTestFailed }) => onTestFailed(() => console.error(`Hermes’s and Murmur’s logs will be in test-results/contract/${number}/`)))
