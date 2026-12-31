/**
 * The scale of the value axis of a figure of sizes: where it ends, and the
 * lines that it draws. The axis starts at nothing, so the height of a line
 * is in proportion to the size that it shows.
 *
 * The functions are pure.
 */

const UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"] as const

export interface ScaleTick {
  /** In bytes. */
  value: number
  /** `0`, `500 GiB`, `2.5 TiB`. */
  label: string
}

export interface SizeScale {
  /** The value at the top of the axis, in bytes. Never 0. */
  top: number
  /** From 0 to the top, evenly. */
  ticks: ScaleTick[]
}

/** The most steps that an axis has. */
const MOST_STEPS = 5

/**
 * The smallest step of 1, 2 or 5 times a power of ten that reaches `most` in
 * `MOST_STEPS` steps, and how many of the steps it takes. `least` is the
 * power of ten that the search starts at.
 */
function stepsFor(most: number, least: number): { step: number, steps: number } {
  for (let power = least; ; power++) {
    for (const base of [1, 2, 5]) {
      const step = base * 10 ** power
      // A quotient that is a hair over a whole number, as 0.6 / 0.2 is, takes no step more.
      let steps = Math.max(1, Math.ceil(most / step - 1e-9))
      if (steps * step < most) steps += 1
      if (steps <= MOST_STEPS) return { step, steps }
    }
  }
}

function numberText(value: number): string {
  // The steps have one decimal at most, and a sum of them is not exact.
  return String(Number(value.toFixed(2)))
}

/** The scale of an axis that reaches `most` bytes: the top is `most` or more, in five steps at most. */
export function sizeScale(most: number): SizeScale {
  const reach = Number.isFinite(most) && most > 0 ? most : 0
  let unit = 0
  while (unit < UNITS.length - 1 && reach / 1024 ** (unit + 1) >= 1) unit++
  // A power of two: dividing by it and multiplying with it again loses nothing.
  const size = 1024 ** unit
  const inUnit = reach / size
  // A step is never a part of a byte. In a larger unit, the value is 1 or more, and the smallest step that can be chosen is 0.2.
  const { step, steps } = inUnit === 0 ? { step: 1, steps: 1 } : stepsFor(inUnit, unit === 0 ? 0 : Math.floor(Math.log10(inUnit / MOST_STEPS)) - 1)
  const name = UNITS[unit] ?? "B"
  return {
    top: steps * step * size,
    ticks: Array.from({ length: steps + 1 }, (_, index) => ({
      value: index * step * size,
      label: index === 0 ? "0" : `${numberText(index * step)} ${name}`,
    })),
  }
}

/**
 * The positions on an axis of `count` values that get a label: `most` of
 * them at most, evenly, the first and the last among them.
 */
export function labelledPositions(count: number, most: number): number[] {
  if (count <= 0) return []
  if (count <= most) return Array.from({ length: count }, (_, index) => index)
  const gaps = Math.max(1, most - 1)
  return [...new Set(Array.from({ length: gaps + 1 }, (_, index) => Math.round((count - 1) * index / gaps)))]
}

/**
 * Moves texts that stand at `places` apart, so that two neighbors are `gap`
 * or more from each other. Each text stays in the order of its place, near
 * it, and between `least` and `most`. When the room is too short for all of
 * them, they are spread over it evenly.
 */
export function spreadApart(places: number[], gap: number, least: number, most: number): number[] {
  const order = places.map((_, index) => index).sort((a, b) => (places[a] ?? 0) - (places[b] ?? 0) || a - b)
  const step = Math.min(gap, order.length > 1 ? (most - least) / (order.length - 1) : gap)
  const moved = [...places]
  let next = least
  for (const index of order) {
    const place = Math.max(next, places[index] ?? 0)
    moved[index] = place
    next = place + step
  }
  // What was pushed over the end is pushed back from it.
  let last = most
  for (const index of order.reverse()) {
    const place = Math.min(last, moved[index] ?? 0)
    moved[index] = place
    last = place - step
  }
  return moved
}
