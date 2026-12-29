import { cn } from "./cn"
import { type Series, seriesFill } from "./series"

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

export interface MeterPart {
  series: Series
  /** How much the part is, in the unit of `max`. */
  value: number
  /** The name of the part with its amount, for a reader who points at it. */
  title: string
}

interface PartsMeterProps {
  /** The parts, in the order of the list that names them beside the bar. */
  parts: MeterPart[]
  /** How much there is in all. The parts together can be more: the bar is then full. */
  max: number
  /** What the bar shows, for a reader who does not see it. */
  label: string
}

/**
 * How full something is, as a bar that is split into the parts that fill it.
 * The names and the amounts of the parts are written beside it by the screen,
 * each with the square of its color.
 *
 * The parts are shapes with a length in percent, and the gaps between them
 * are shapes of the color of the card, two pixels wide: a length cannot be a
 * style here.
 */
export function PartsMeter({ parts, max, label }: PartsMeterProps) {
  const total = parts.reduce((sum, part) => sum + Math.max(0, part.value), 0)
  const scale = Math.max(max, total)
  // In hundredths of a percent: a part too small to be seen is not drawn, and neither is a gap for it.
  const widthOf = (part: MeterPart): number => scale > 0 ? Math.round(Math.max(0, part.value) / scale * 10_000) / 100 : 0
  const drawn = parts
    .filter((part) => widthOf(part) > 0)
    .reduce<(MeterPart & { start: number, width: number })[]>((before, part) => {
      const last = before.at(-1)
      const start = last === undefined ? 0 : Math.round((last.start + last.width) * 100) / 100
      return [...before, { ...part, start, width: Math.min(widthOf(part), 100 - start) }]
    }, [])
    .filter((part) => part.width > 0)
  return (
    <svg role="img" aria-label={label} width="100%" height="8" className="block overflow-hidden rounded-pill bg-brand-soft">
      {drawn.map((part) => (
        <rect key={`${part.series}-${part.start}`} x={`${part.start}%`} y="0" height="8" width={`${part.width}%`} className={seriesFill(part.series)}>
          <title>{part.title}</title>
        </rect>
      ))}
      {drawn.slice(1).map((part) => (
        <rect key={`gap-${part.start}`} x={`${part.start}%`} y="0" height="8" width="2" transform="translate(-1 0)" className="fill-surface" />
      ))}
    </svg>
  )
}
