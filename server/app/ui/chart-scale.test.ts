import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { labelledPositions, sizeScale, spreadApart } from "./chart-scale"

const KIB = 1024
const TIB = 1024 ** 4

const labels = (most: number) => sizeScale(most).ticks.map((tick) => tick.label)

describe("sizeScale", () => {
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])("has a top above nothing for %d", (most) => {
    const scale = sizeScale(most)

    expect(scale.top).toBeGreaterThan(0)
    expect(scale.ticks.map((tick) => tick.label)).toStrictEqual(["0", "1 B"])
  })

  it.each([
    [1023, ["0", "500 B", "1000 B", "1500 B"]],
    [KIB, ["0", "0.2 KiB", "0.4 KiB", "0.6 KiB", "0.8 KiB", "1 KiB"]],
    [5 * KIB, ["0", "1 KiB", "2 KiB", "3 KiB", "4 KiB", "5 KiB"]],
    [2.5 * TIB, ["0", "0.5 TiB", "1 TiB", "1.5 TiB", "2 TiB", "2.5 TiB"]],
    [1023 * KIB, ["0", "500 KiB", "1000 KiB", "1500 KiB"]],
    [1024 * KIB, ["0", "0.2 MiB", "0.4 MiB", "0.6 MiB", "0.8 MiB", "1 MiB"]],
  ])("labels an axis to %d bytes with units of 1,024", (most, expected) => {
    expect(labels(most)).toStrictEqual(expected)
  })

  it("starts at 0, goes up evenly to the top in at most 6 ticks, and reaches the value, up to 1,000 PiB", () => {
    fc.assert(fc.property(fc.double({ min: 1e-3, max: 1000 * 1024 ** 5, noNaN: true }), (most) => {
      const { top, ticks } = sizeScale(most)
      const step = ticks[1]?.value ?? 0

      expect(ticks.length).toBeLessThanOrEqual(6)
      expect(ticks[0]?.value).toBe(0)
      expect(step).toBeGreaterThan(0)
      ticks.forEach((tick, index) => {
        expect(tick.value / step).toBeCloseTo(index, 9)
      })
      expect(ticks.at(-1)?.value).toBeCloseTo(top, -Math.log10(top) + 9)
      // A part in a million: the case below says the exact rule.
      expect(top).toBeGreaterThanOrEqual(most * (1 - 1e-6))
    }), { numRuns: 1000 })
  })

  it("has a top that is at least a value that is just over a step", () => {
    const most = 2 * TIB + 1000

    expect(sizeScale(most).top).toBeGreaterThanOrEqual(most)
  })

  it("has at most 6 ticks for any finite value", () => {
    for (const most of [1e19, 1e21, Number.MAX_VALUE]) expect(sizeScale(most).ticks.length).toBeLessThanOrEqual(6)
  })
})

describe("labelledPositions", () => {
  it.each([
    [0, 6, []],
    [-1, 6, []],
    [1, 6, [0]],
    [6, 6, [0, 1, 2, 3, 4, 5]],
    [11, 6, [0, 2, 4, 6, 8, 10]],
    [30, 6, [0, 6, 12, 17, 23, 29]],
  ])("labels %d positions, %d at most, at %j", (count, most, expected) => {
    expect(labelledPositions(count, most)).toStrictEqual(expected)
  })

  it("has the first and the last, in order, no more than asked for", () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 1000 }), fc.integer({ min: 2, max: 20 }), (count, most) => {
      const found = labelledPositions(count, most)

      expect(found.length).toBeLessThanOrEqual(most)
      expect(found[0]).toBe(0)
      expect(found.at(-1)).toBe(count - 1)
      found.forEach((position, index) => {
        expect(Number.isInteger(position)).toBe(true)
        if (index > 0) expect(position).toBeGreaterThan(found[index - 1] ?? 0)
      })
    }))
  })
})

describe("spreadApart", () => {
  it.each([
    [[], 10, []],
    [[50], 10, [50]],
    [[-5], 10, [0]],
    [[500], 10, [100]],
    [[50, 50], 10, [50, 60]],
    [[100, 100], 10, [90, 100]],
    [[60, 20, 61], 10, [60, 20, 70]],
    [[5, 5, 5], 100, [0, 50, 100]],
  ])("moves %j with a gap of %d to %j", (places, gap, expected) => {
    expect(spreadApart(places, gap, 0, 100)).toStrictEqual(expected)
  })

  const places = fc.array(fc.double({ min: -100, max: 400, noNaN: true }), { maxLength: 12 })
  const gap = fc.double({ min: 0, max: 60, noNaN: true })

  it("keeps the order and the bounds, with neighbors a gap apart, or spread evenly when the room is short", () => {
    fc.assert(fc.property(places, gap, (from, apart) => {
      const before = [...from]
      const moved = spreadApart(from, apart, 0, 250)
      const order = from.map((_, index) => index).sort((a, b) => (from[a] ?? 0) - (from[b] ?? 0) || a - b)
      const sorted = order.map((index) => moved[index] ?? Number.NaN)
      const step = from.length > 1 ? Math.min(apart, 250 / (from.length - 1)) : apart

      expect(from).toStrictEqual(before)
      expect(moved).toHaveLength(from.length)
      for (const place of moved) {
        expect(place).toBeGreaterThanOrEqual(-1e-9)
        expect(place).toBeLessThanOrEqual(250 + 1e-9)
      }
      sorted.slice(1).forEach((place, index) => {
        expect(place - (sorted[index] ?? 0)).toBeGreaterThanOrEqual(step - 1e-9)
      })
    }), { numRuns: 1000 })
  })

  it("leaves places that are apart already where they are", () => {
    const apart = fc.array(fc.integer({ min: 10, max: 30 }), { maxLength: 8 }).map((gaps) => gaps.reduce<number[]>((found, one) => [...found, (found.at(-1) ?? -10) + one], []))
    fc.assert(fc.property(apart.chain((from) => fc.shuffledSubarray(from, { minLength: from.length })), (from) => {
      expect(spreadApart(from, 10, 0, 250)).toStrictEqual(from)
    }))
  })
})
