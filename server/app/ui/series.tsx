import { cn } from "./cn"

/**
 * What a color of a figure stands for: a policy, by the number of its color
 * from 1, or one of the two things that are no policy of the plan.
 */
export type Series = number | "other" | "left"

/** The colors of the policies. A policy keeps the number of its color, so the order here is never changed. */
export const SERIES_COUNT = 8

const BG = ["bg-series-1", "bg-series-2", "bg-series-3", "bg-series-4", "bg-series-5", "bg-series-6", "bg-series-7", "bg-series-8"]
const FILL = ["fill-series-1", "fill-series-2", "fill-series-3", "fill-series-4", "fill-series-5", "fill-series-6", "fill-series-7", "fill-series-8"]

function classOf(series: Series, classes: string[], other: string, left: string): string {
  if (series === "other") return other
  if (series === "left") return left
  return classes[series - 1] ?? other
}

/** The class that fills an SVG shape with the color of a series. */
export function seriesFill(series: Series): string {
  return classOf(series, FILL, "fill-series-other", "fill-series-left")
}

interface SwatchProps {
  /** Null is a directory that is not copied: an empty square. */
  series: Series | null
}

/**
 * The square of the color of a series, before its name. The color alone never
 * says which series it is: the name is written beside it.
 */
export function Swatch({ series }: SwatchProps) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block size-2.5 shrink-0 rounded-[2px]",
        series === null ? "border border-dashed border-ink-softer" : classOf(series, BG, "bg-series-other", "bg-series-left"),
      )}
    />
  )
}
