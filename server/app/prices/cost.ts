/**
 * The cost of an amount under a price that has steps.
 */

import type { Tier } from "./storage-classes"

/** The step that an amount of `gib` falls in. An amount at the start of a step is in that step. */
export function tierAt(tiers: Tier[], gib: number): Tier {
  const found = tiers.findLast((tier) => tier.from <= gib) ?? tiers[0]
  if (found === undefined) throw new Error("a price has no steps")
  return found
}

/** What `gib` costs in USD when each part of the amount is charged at the price of its step. */
export function tieredCost(tiers: Tier[], gib: number): number {
  if (tiers.length === 0) throw new Error("a price has no steps")
  return tiers.reduce((sum, tier, i) => {
    const end = tiers[i + 1]?.from ?? Infinity
    return sum + Math.max(0, Math.min(gib, end) - tier.from) * tier.usd
  }, 0)
}
