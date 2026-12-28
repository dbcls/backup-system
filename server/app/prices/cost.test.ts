import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { DEFAULT_AWS_PRICES, type Tier } from "./aws"
import { tierAt, tieredCost } from "./cost"

const TIERS: Tier[] = [{ from: 0, usd: 3 }, { from: 10, usd: 2 }, { from: 30, usd: 1 }]

/** Steps with whole numbers, so that the sums are exact. The prices go down. */
const decreasingTiers = fc.record({
  widths: fc.array(fc.integer({ min: 1, max: 10_000 }), { maxLength: 4 }),
  prices: fc.array(fc.integer({ min: 0, max: 1000 }), { minLength: 5, maxLength: 5 }),
}).map(({ widths, prices }) => {
  const sorted = [...prices].sort((a, b) => b - a)
  let from = 0
  return [0, ...widths].map((width, i) => {
    from += width
    return { from, usd: sorted[i] ?? 0 }
  })
})

const amount = fc.integer({ min: 0, max: 100_000 })

describe("tierAt", () => {
  it.each([
    [0, 3],
    [9.999, 3],
    [10, 2],
    [29.999, 2],
    [30, 1],
    [1e12, 1],
  ])("puts %d GiB in the step of %d USD", (gib, usd) => {
    expect(tierAt(TIERS, gib).usd).toBe(usd)
  })

  it("refuses a price with no steps", () => {
    expect(() => tierAt([], 1)).toThrow()
  })
})

describe("tieredCost", () => {
  it.each([
    [0, 0],
    [1, 3],
    [10, 30],
    [11, 32],
    [30, 70],
    [31, 71],
  ])("charges %d GiB as %d USD", (gib, cost) => {
    expect(tieredCost(TIERS, gib)).toBe(cost)
  })

  it("charges the Tokyo transfer out of 20 TiB as two steps", () => {
    expect(tieredCost(DEFAULT_AWS_PRICES.transferOut, 20_480)).toBeCloseTo(10_240 * 0.114 + 10_240 * 0.089, 8)
  })

  it("refuses a price with no steps", () => {
    expect(() => tieredCost([], 0)).toThrow()
  })

  it("never goes down when the amount goes up", () => {
    fc.assert(fc.property(decreasingTiers, amount, amount, (tiers, a, b) => {
      expect(tieredCost(tiers, Math.min(a, b))).toBeLessThanOrEqual(tieredCost(tiers, Math.max(a, b)))
    }))
  })

  it("is the price times the amount for one step", () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 1000 }), amount, (usd, gib) => {
      expect(tieredCost([{ from: 0, usd }], gib)).toBe(usd * gib)
    }))
  })

  it("charges one more GiB at a border at the price of the step it falls in", () => {
    fc.assert(fc.property(decreasingTiers, (tiers) => {
      for (const [i, tier] of tiers.entries()) {
        if (i === 0) continue
        const at = tieredCost(tiers, tier.from)
        expect(at - tieredCost(tiers, tier.from - 1)).toBe(tiers[i - 1]?.usd)
        expect(tieredCost(tiers, tier.from + 1) - at).toBe(tierAt(tiers, tier.from).usd)
      }
    }))
  })

  it("is between the amount at the last price and the amount at the first price", () => {
    fc.assert(fc.property(decreasingTiers, amount, (tiers, gib) => {
      expect(tieredCost(tiers, gib)).toBeGreaterThanOrEqual(gib * (tiers.at(-1)?.usd ?? 0))
      expect(tieredCost(tiers, gib)).toBeLessThanOrEqual(gib * (tiers[0]?.usd ?? 0))
    }))
  })
})
