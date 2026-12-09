import type { ReactNode } from 'react'

/**
 * A bar's buttons. They sit in the bar's row, as written, on every screen but
 * one: an iPhone that folds keeps its camera and clock down the side of the
 * screen and stands an app's buttons under them (styles.css, "The shape of
 * the window"). There these leave the row for that side, top to bottom in the
 * order they're in. `lead` is the way back, which stands first; `foot` is
 * what keeps to the bottom corner, out of the way of the rest.
 */
export function Rail({ lead, foot, children }: { lead?: boolean; foot?: boolean; children: ReactNode }) {
  return <div data-rail-items={lead ? 'lead' : foot ? 'foot' : ''}>{children}</div>
}
