/**
 * The lines of the figure of the sizes of a service (`docs/screens.md`, the
 * overview): one for each policy of the plan, one for everything else, and
 * one for the sum.
 *
 * **A policy has the color that it has on the screen of the policies.** A
 * pair of a host and a policy that the plan does not have (a policy that was
 * renamed, a host whose file was written by hand) has no color of its own:
 * all of them are one line, since there can be any number of them. A single
 * one keeps its name.
 *
 * The functions are pure.
 */

import type { ChartLine } from "~/ui"

import type { DailySizes } from "./sizes"

/** A policy of the plan on the host whose directories it copies, with the number of its color. */
export interface PlannedPair {
  host: string
  policy: string
  slot: number
}

export const TOTAL_LINE = "合計"
export const UNPLANNED_LINE = "その他のポリシー"

function sum(rows: (number | null)[][], days: number): (number | null)[] {
  return Array.from({ length: days }, (_, day) => {
    const held = rows.flatMap((row) => row[day] ?? [])
    return held.length === 0 ? null : held.reduce((total, bytes) => total + bytes, 0)
  })
}

/**
 * The lines, the sum first. A service whose sizes are all of one line has
 * the sum only: the two lines would lie on each other.
 */
export function sizeLines(sizes: DailySizes, planned: PlannedPair[]): ChartLine[] {
  const days = sizes.total.length
  const slotOf = new Map(planned.map((one) => [JSON.stringify([one.host, one.policy]), one.slot]))
  const hosts = new Set(sizes.pairs.map((pair) => pair.host))

  // The name of a policy is one of a kind in a plan; the host says more only when there are two.
  const nameOf = (pair: { host: string, policy: string }) => hosts.size > 1 ? `${pair.policy} (${pair.host})` : pair.policy

  const ofPlan = sizes.pairs
    .flatMap((pair) => {
      const slot = slotOf.get(JSON.stringify([pair.host, pair.policy]))
      return slot === undefined ? [] : [{ pair, slot }]
    })
    .sort((a, b) => a.slot - b.slot)
    .map(({ pair, slot }): ChartLine => ({
      key: JSON.stringify([pair.host, pair.policy]),
      name: nameOf(pair),
      of: slot,
      values: pair.bytes,
    }))
  const others = sizes.pairs.filter((pair) => !slotOf.has(JSON.stringify([pair.host, pair.policy])))

  const [only] = others

  const total: ChartLine = { key: "total", name: TOTAL_LINE, of: "total", values: sizes.total }
  const parts: ChartLine[] = [
    ...ofPlan,
    ...(others.length === 0 ? [] : [{ key: "unplanned", name: only !== undefined && others.length === 1 ? nameOf(only) : UNPLANNED_LINE, of: "left", values: sum(others.map((pair) => pair.bytes), days) } satisfies ChartLine]),
  ]
  return parts.length <= 1 ? [total] : [total, ...parts]
}
