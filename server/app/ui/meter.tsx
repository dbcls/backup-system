import { cn } from "./cn"

interface MeterProps {
  /** How much is used, and how much there is. In the same unit. */
  value: number
  max: number
  /** What the bar shows, for a reader who does not see it. */
  label: string
}

/**
 * How full something is, as a bar. The numbers are written beside it by the
 * screen: the bar alone does not say them.
 *
 * The length is an attribute of an SVG shape and not a style: the Content
 * Security Policy of the Zuke server refuses inline styles.
 */
export function Meter({ value, max, label }: MeterProps) {
  const part = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0
  const over = value > max
  return (
    <svg role="img" aria-label={label} viewBox="0 0 100 4" preserveAspectRatio="none" className="block h-2 w-44 overflow-hidden rounded-pill border border-brand-tint bg-brand-soft">
      <rect x="0" y="0" height="4" width={part * 100} className={cn(over ? "fill-critical-fg" : "fill-brand")} />
    </svg>
  )
}
