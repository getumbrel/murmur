import { cn } from '@/lib/cn'

/**
 * Matrix's [m] in a round chip, for rows, tiles and badges. Matrix's mark is
 * plain ink, so the chip takes the page's: dark in light mode, light in dark.
 * The brackets are drawn a touch heavier than the logo's so they still read at 18px.
 */
export function MatrixGlyph({ size = 28, className, ring }: { size?: number; className?: string; ring?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden
      className={cn('block flex-none rounded-full', ring && 'ring-[3px] ring-elevated', className)}
    >
      <circle cx="12" cy="12" r="12" className="fill-ink" />
      <g className="fill-bg">
        <path d="M5.2 6.1h2.3v1.05H6.35v9.7H7.5v1.05H5.2z" />
        <path d="M18.8 6.1h-2.3v1.05h1.15v9.7H16.5v1.05h2.3z" />
        <path
          transform="translate(5.4 5.4) scale(0.55)"
          d="M7.675 7.81v1.157h.033c.309-.443.683-.784 1.117-1.024.433-.245.936-.365 1.5-.365.54 0 1.033.107 1.481.314.448.208.785.582 1.02 1.108.254-.374.6-.706 1.034-.992.434-.287.95-.43 1.546-.43.453 0 .872.056 1.26.167.388.11.716.286.993.53.276.245.489.559.646.951.152.392.23.863.23 1.417v5.728h-2.349V11.52c0-.286-.01-.559-.032-.812a1.755 1.755 0 0 0-.18-.66 1.106 1.106 0 0 0-.438-.448c-.194-.11-.457-.166-.785-.166-.332 0-.6.064-.803.189a1.38 1.38 0 0 0-.48.499 1.946 1.946 0 0 0-.231.696 5.56 5.56 0 0 0-.06.785v4.768h-2.35v-4.8c0-.254-.004-.503-.018-.752a2.074 2.074 0 0 0-.143-.688 1.052 1.052 0 0 0-.415-.503c-.194-.125-.476-.19-.854-.19-.111 0-.259.024-.439.074-.18.051-.36.143-.53.282-.171.138-.319.337-.439.595-.12.259-.18.6-.18 1.02v4.966H5.46V7.81z"
        />
      </g>
    </svg>
  )
}
