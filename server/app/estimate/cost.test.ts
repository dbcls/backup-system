import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { tieredCost } from "~/prices/cost"

import { DAYS_PER_MONTH, destinationCost, type PolicyAtDestination, type Pricing } from "./cost"
import { policyUsage, type Terms } from "./usage"

const GIB = 1024 ** 3
const TIB = 1024 ** 4
const PART = 64 * 1024 * 1024

type Aws = Extract<Pricing, { source: "aws" }>

const GLACIER_IR: Aws = {
  source: "aws",
  prices: { storage: [{ from: 0, usd: 0.005 }], retrievalUsd: 0.03, writeUsd: 0.00002, readUsd: 0.00001 },
  transferOut: [{ from: 0, usd: 0.114 }, { from: 10_240, usd: 0.089 }],
  minStorageDays: 90,
  minObjectBytes: 131_072,
  yenPerUsd: 161.92,
}

function policy(terms: Terms, size: number, over: { files?: number, changed?: number, smallFiles?: number | null, smallBytes?: number | null } = {}): PolicyAtDestination {
  const changed = over.changed ?? size
  const numbers = {
    files: over.files ?? 30,
    size,
    changed1d: changed,
    changed7d: changed,
    changed30d: changed,
    smallFiles: over.smallFiles === undefined ? 0 : over.smallFiles,
    smallBytes: over.smallBytes === undefined ? 0 : over.smallBytes,
  }
  return { terms, usage: policyUsage(terms, [{ numbers }]) }
}

const DAILY: Terms = { everyDays: 1, keepSnapshots: 30 }

/** A price in steps of a millionth, as the price list has them: none is so small that rounding decides. */
const usd = fc.integer({ min: 0, max: 1_000_000 }).map((millionths) => millionths / 1e6)

/** Steps whose prices go down, or stay. */
const tiers = fc.tuple(
  fc.uniqueArray(fc.integer({ min: 1, max: 1_000_000 }), { maxLength: 3 }),
  fc.array(usd, { minLength: 4, maxLength: 4 }),
).map(([borders, prices]) => {
  const sorted = [...prices].sort((a, b) => b - a)
  return [0, ...borders.sort((a, b) => a - b)].map((from, i) => ({ from, usd: sorted[i] ?? 0 }))
})

const aws: fc.Arbitrary<Aws> = fc.record({
  source: fc.constant("aws" as const),
  prices: fc.record({ storage: tiers, retrievalUsd: usd, writeUsd: usd, readUsd: usd }),
  transferOut: tiers,
  minStorageDays: fc.constantFrom(0, 30, 90),
  minObjectBytes: fc.constantFrom(0, 131_072),
  yenPerUsd: fc.double({ min: 1, max: 1000, noNaN: true }),
})

const manual: fc.Arbitrary<Pricing> = fc.record({
  source: fc.constant("manual" as const),
  storageYenPerTibMonth: fc.double({ min: 0, max: 1e6, noNaN: true }),
  restoreYenPerTib: fc.double({ min: 0, max: 1e6, noNaN: true }),
})

const bytes = fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 2 ** 50 }))

const drawn = fc.record({
  everyDays: fc.integer({ min: 1, max: 31 }),
  keepSnapshots: fc.integer({ min: 1, max: 3650 }),
  size: bytes,
  files: fc.nat(10_000_000),
  share: fc.double({ min: 0, max: 1, noNaN: true }),
  small: fc.boolean(),
})

function build(all: { everyDays: number, keepSnapshots: number, size: number, files: number, share: number, small: boolean }): PolicyAtDestination {
  return policy(all, all.size, {
    files: all.files,
    changed: Math.floor(all.size * all.share),
    smallFiles: all.small ? Math.floor(all.files / 2) : null,
    smallBytes: all.small ? Math.floor(all.files / 2) * 100 : null,
  })
}

const policies = fc.array(drawn.map(build), { maxLength: 8 })

function every(value: unknown): number[] {
  if (typeof value === "number") return [value]
  return typeof value === "object" && value !== null ? Object.values(value).flatMap(every) : []
}

describe("destinationCost with typed prices", () => {
  it("charges what is held by the month and the latest copy for a restore", () => {
    const cost = destinationCost({ source: "manual", storageYenPerTibMonth: 100, restoreYenPerTib: 1000 }, [policy(DAILY, TIB)], 500 * TIB)

    expect(cost).toStrictEqual({ monthlyYen: 3100, monthly: null, firstRunYen: null, restoreYen: 1000, restore: null })
  })
})

describe("destinationCost with prices of AWS", () => {
  it("gives the worked example of a dump that is written over every day", () => {
    const one = policy(DAILY, 120 * GIB)
    const cost = destinationCost(GLACIER_IR, [one], 0)

    expect(one.usage).toMatchObject({ latestBytes: 120 * GIB, perRunBytes: 120 * GIB, historyBytes: 3600 * GIB })
    expect(cost.monthly?.storageYen).toBeCloseTo(3720 * 0.005 * 161.92, 6)
    expect(cost.monthly?.minDurationYen).toBeCloseTo(17_880 * 0.005 * 161.92, 6)
    expect(cost.monthly?.smallObjectYen).toBe(0)
    // COPY and PUT for 30 files, the parts of 120 GiB, 5 requests of the run, and one LIST.
    const requests = (60 + 120 * GIB / PART + 5 + 1) * DAYS_PER_MONTH
    expect(cost.monthly?.requestYen).toBeCloseTo(requests * 0.00002 * 161.92, 6)
    expect(cost.restore?.retrievalYen).toBeCloseTo(120 * 0.03 * 161.92, 8)
    expect(cost.restore?.transferYen).toBeCloseTo(120 * 0.114 * 161.92, 8)
    expect(cost.restore?.requestYen).toBeCloseTo(30 * 0.00001 * 161.92, 10)
    expect(cost.firstRunYen).toBeCloseTo((30 + 120 * GIB / PART) * 0.00002 * 161.92, 8)
  })

  it("charges history for the minimum days when that is longer than it is kept, and not when it is shorter", () => {
    const short = destinationCost(GLACIER_IR, [policy({ everyDays: 31, keepSnapshots: 12 }, GIB)], 0)
    // Kept for 372 days, and the latest copy stays for 31 of 90 days.
    expect(short.monthly?.minDurationYen).toBeCloseTo((59 / 31) * 0.005 * 161.92, 8)

    const long = destinationCost(GLACIER_IR, [policy({ everyDays: 1, keepSnapshots: 90 }, GIB)], 0)
    expect(long.monthly?.minDurationYen).toBeCloseTo(89 * 0.005 * 161.92, 8)
  })

  it("charges nothing for early deletion or small objects in a class like STANDARD", () => {
    fc.assert(fc.property(policies, aws, (all, pricing) => {
      const cost = destinationCost({ ...pricing, minStorageDays: 0, minObjectBytes: 0 }, all, 0)

      expect(cost.monthly).toMatchObject({ minDurationYen: 0, smallObjectYen: 0, smallIsUpperBound: false })
    }))
  })

  it("charges the held GiB times the price for one step", () => {
    fc.assert(fc.property(policies, usd, (all, price) => {
      const pricing = { ...GLACIER_IR, prices: { ...GLACIER_IR.prices, storage: [{ from: 0, usd: price }] }, minStorageDays: 0, minObjectBytes: 0 }
      const held = all.reduce((total, one) => total + one.usage.latestBytes + one.usage.historyBytes, 0) / GIB
      const expected = held * price * 161.92

      expect(Math.abs((destinationCost(pricing, all, 0).monthly?.storageYen ?? Number.NaN) - expected)).toBeLessThanOrEqual(expected * 1e-9)
    }))
  })

  it("charges the storage as what the destination costs with the service less what it costs without", () => {
    fc.assert(fc.property(policies, aws, bytes, (all, pricing, base) => {
      const cost = destinationCost(pricing, all, base).monthly
      const parts = (cost?.storageYen ?? 0) + (cost?.minDurationYen ?? 0) + (cost?.smallObjectYen ?? 0)
      // With one price of 1 USD per GiB-month and a rate of 1, the parts are the GiB that are charged.
      const unit = destinationCost({ ...pricing, prices: { ...pricing.prices, storage: [{ from: 0, usd: 1 }] }, yenPerUsd: 1 }, all, 0).monthly
      const charged = (unit?.storageYen ?? 0) + (unit?.minDurationYen ?? 0) + (unit?.smallObjectYen ?? 0)
      const storage = pricing.prices.storage
      const before = tieredCost(storage, base / GIB)
      const expected = (tieredCost(storage, base / GIB + charged) - before) * pricing.yenPerUsd

      expect(Math.abs(parts - expected)).toBeLessThanOrEqual(1e-6 + (Math.abs(expected) + before * pricing.yenPerUsd) * 1e-9)
    }))
  })

  it("charges the service at the step that the other usage puts the destination in", () => {
    const pricing = { ...GLACIER_IR, prices: { ...GLACIER_IR.prices, storage: [{ from: 0, usd: 0.025 }, { from: 51_200, usd: 0.024 }] }, minStorageDays: 0, minObjectBytes: 0 }
    const one = policy({ everyDays: 1, keepSnapshots: 1 }, 100 * GIB, { changed: 0 })

    expect(destinationCost(pricing, [one], 51_200 * GIB).monthly?.storageYen).toBeCloseTo(100 * 0.024 * 161.92, 8)
    expect(destinationCost(pricing, [one], 51_150 * GIB).monthly?.storageYen).toBeCloseTo((50 * 0.025 + 50 * 0.024) * 161.92, 8)
  })

  it("adds up its parts, and all of them are finite and not negative", () => {
    fc.assert(fc.property(policies, fc.oneof(aws, manual), bytes, (all, pricing, base) => {
      const cost = destinationCost(pricing, all, base)

      expect(every(cost).filter((value) => !Number.isFinite(value) || value < 0)).toStrictEqual([])
      if (cost.monthly !== null && cost.restore !== null) {
        const { storageYen, minDurationYen, smallObjectYen, requestYen } = cost.monthly
        const month = storageYen + minDurationYen + smallObjectYen + requestYen
        expect(Math.abs(cost.monthlyYen - month)).toBeLessThanOrEqual(month * 1e-9)
        expect(cost.restoreYen).toBe(cost.restore.retrievalYen + cost.restore.transferYen + cost.restore.requestYen)
      }
    }), { numRuns: 300 })
  })

  it("never costs less when more snapshots are kept", () => {
    fc.assert(fc.property(drawn, fc.nat(100), fc.oneof(aws, manual), bytes, (one, more, pricing, base) => {
      const fewer = destinationCost(pricing, [build(one)], base).monthlyYen
      const kept = destinationCost(pricing, [build({ ...one, keepSnapshots: one.keepSnapshots + more })], base).monthlyYen
      const slack = pricing.source === "aws" ? tieredCost(pricing.prices.storage, base / GIB) * pricing.yenPerUsd : 0

      expect(kept).toBeGreaterThanOrEqual(fewer - (fewer + slack) * 1e-9)
    }), { numRuns: 300 })
  })

  it("costs nothing with no policies", () => {
    const cost = destinationCost(GLACIER_IR, [], 1000 * TIB)

    expect(every(cost).filter((value) => value !== 0)).toStrictEqual([])
  })

  it("is an upper bound for the small objects only in a class that has a least size", () => {
    const unknown = policy(DAILY, GIB, { smallFiles: null, smallBytes: null })

    expect(destinationCost(GLACIER_IR, [unknown], 0).monthly?.smallIsUpperBound).toBe(true)
    expect(destinationCost({ ...GLACIER_IR, minObjectBytes: 0 }, [unknown], 0).monthly?.smallIsUpperBound).toBe(false)
  })

  it("pads the small files of the latest copy and of every charged run", () => {
    const one = policy(DAILY, GIB, { files: 8, smallFiles: 8, smallBytes: 0 })
    const cost = destinationCost(GLACIER_IR, [one], 0)

    // 1 MiB short: once for the latest copy, 90 charged runs of history and 89 runs written over.
    expect(cost.monthly?.smallObjectYen).toBeCloseTo((1 + 90 + 89) / 1024 * 0.005 * 161.92, 10)
  })
})
