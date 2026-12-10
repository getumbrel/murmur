import { APP_POLICY_LINKS } from '@shared/native-app'
import { agreeWords } from './words'

// What going on agrees to, under Meet Murmur's button: one quiet sentence, in
// the signature's size and ink and balanced over two short lines, with the terms and the privacy policy as links
// that open in the phone's browser (Safari's view over the app on an iPhone, a
// Custom Tab on Android: any link with a target of its own does). Nothing to
// tick and no step of its own.

// (Underlined, so they're links by more than their colour; padded up and down, so a thumb finds them without the line growing.)
const LINK = 'py-2 font-medium text-ink-2 underline decoration-ink-3 decoration-1 underline-offset-[3px]'

export function Agreement() {
  return (
    <p className="mx-auto mt-3 max-w-[19rem] text-center text-caption text-balance text-ink-3">
      {agreeWords.before}{' '}
      <a href={APP_POLICY_LINKS.terms} target="_blank" rel="noopener noreferrer" className={LINK}>
        {agreeWords.terms}
      </a>{' '}
      {agreeWords.and}{' '}
      <a href={APP_POLICY_LINKS.privacy} target="_blank" rel="noopener noreferrer" className={LINK}>
        {agreeWords.privacy}
      </a>
      {agreeWords.after}
    </p>
  )
}
