import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { dailyGrowth, dailySizes, dayOf, dayText, DEFAULT_SIZE_PERIOD, type PairGrowth, SIZE_PERIODS, sizePeriodOf, type SizePoint, startOfDay } from "./sizes"

const DAY = 24 * 60 * 60 * 1000
const TODAY = dayOf(new Date("2026-12-29T03:00:00Z"))

/** A point at noon in Japan of the day that is `ago` days before `TODAY`. */
function point(ago: number, bytes: number, policy = "daily", host = "host-a"): SizePoint {
  return { host, policy, bytes, at: new Date(startOfDay(TODAY - ago).getTime() + DAY / 2) }
}

describe("a day in Japan", () => {
  it.each([
    ["2026-12-28T14:59:59.999Z", "2026-12-28"],
    ["2026-12-28T15:00:00.000Z", "2026-12-29"],
    ["2026-12-31T15:00:00.000Z", "2027-01-01"],
    ["2028-02-28T15:00:00.000Z", "2028-02-29"],
    ["1970-01-01T00:00:00.000Z", "1970-01-01"],
    ["1969-12-31T14:59:59.999Z", "1969-12-31"],
  ])("puts %s on %s", (time, day) => {
    expect(dayText(dayOf(new Date(time)))).toBe(day)
  })

  it("starts 9 hours before the day starts in UTC", () => {
    expect(startOfDay(dayOf(new Date("2026-12-29T00:00:00Z"))).toISOString()).toBe("2026-12-28T15:00:00.000Z")
  })

  it("holds every moment from its start to the start of the next day", () => {
    fc.assert(fc.property(fc.date({ min: new Date("1900-01-01T00:00:00Z"), max: new Date("2200-01-01T00:00:00Z"), noInvalidDate: true }), (time) => {
      const day = dayOf(time)

      expect(startOfDay(day).getTime()).toBeLessThanOrEqual(time.getTime())
      expect(startOfDay(day + 1).getTime()).toBeGreaterThan(time.getTime())
      expect(dayOf(startOfDay(day))).toBe(day)
    }))
  })
})

describe("sizePeriodOf", () => {
  it("offers 30, 90 and 365 days, and opens with 90", () => {
    expect(SIZE_PERIODS).toStrictEqual([30, 90, 365])
    expect(DEFAULT_SIZE_PERIOD).toBe(90)
  })

  it.each(["30", "90", "365"])("reads %j as that period", (asked) => {
    expect(sizePeriodOf(asked)).toBe(Number(asked))
  })

  it.each([null, "", "0", "31", "-30", "030", "30.0", " 30", "30 ", "3e1", "0x1e", "365d", "__proto__"])("reads %j as the default", (asked) => {
    expect(sizePeriodOf(asked)).toBe(90)
  })
})

describe("dailySizes", () => {
  it("carries a size forward over the days with no run, and has nothing before the first", () => {
    const sizes = dailySizes([point(3, 10), point(1, 20)], TODAY, 5)

    expect(sizes.firstDay).toBe(TODAY - 4)
    expect(sizes.pairs).toStrictEqual([{ host: "host-a", policy: "daily", bytes: [null, 10, 10, 20, 20] }])
    expect(sizes.total).toStrictEqual([null, 10, 10, 20, 20])
  })

  it("starts a pair with the newest size of the days before the first day", () => {
    expect(dailySizes([point(40, 2), point(100, 1)], TODAY, 3).total).toStrictEqual([2, 2, 2])
    expect(dailySizes([point(3, 3)], TODAY, 3).total).toStrictEqual([3, 3, 3])
  })

  it("counts a point of a day after the last one on the last day, the newest of them", () => {
    expect(dailySizes([point(1, 10), point(-5, 30), point(-1, 20)], TODAY, 2).total).toStrictEqual([10, 20 + 10])
  })

  it("takes the newest run of a day, whatever order the points are given in", () => {
    const early = { host: "h", policy: "p", bytes: 1, at: startOfDay(TODAY) }
    const late = { host: "h", policy: "p", bytes: 2, at: new Date(startOfDay(TODAY + 1).getTime() - 1) }

    expect(dailySizes([late, early], TODAY, 1).total).toStrictEqual([2])
    expect(dailySizes([early, late], TODAY, 1).total).toStrictEqual([2])
  })

  it("takes the later in the list of two points of one moment", () => {
    expect(dailySizes([point(0, 5), point(0, 7)], TODAY, 1).total).toStrictEqual([7])
  })

  it("keeps a size of nothing apart from no size", () => {
    expect(dailySizes([point(0, 0)], TODAY, 2).total).toStrictEqual([null, 0])
  })

  it("adds the pairs, and sorts them by the host and then the policy by their bytes", () => {
    const sizes = dailySizes([point(0, 1, "weekly", "b"), point(1, 2, "daily", "b"), point(2, 4, "z", "a"), point(0, 8, "a", "B")], TODAY, 3)

    expect(sizes.pairs.map((pair) => [pair.host, pair.policy])).toStrictEqual([["B", "a"], ["a", "z"], ["b", "daily"], ["b", "weekly"]])
    expect(sizes.total).toStrictEqual([4, 6, 15])
  })

  it("does not mix up two pairs whose names run together", () => {
    expect(dailySizes([point(0, 1, "b c", "a"), point(0, 2, "c", "a b")], TODAY, 1).pairs).toHaveLength(2)
  })

  it("has a value of null for each day when there is no point, and none for no day", () => {
    expect(dailySizes([], TODAY, 3)).toStrictEqual({ firstDay: TODAY - 2, pairs: [], total: [null, null, null] })
    expect(dailySizes([point(0, 1)], TODAY, 0).total).toStrictEqual([])
  })

  it("has the sum of the pairs on each day, and never loses a size that a pair had", () => {
    const made = fc.record({
      ago: fc.integer({ min: -5, max: 50 }),
      bytes: fc.nat(1_000_000_000),
      policy: fc.constantFrom("daily", "weekly", "monthly"),
      host: fc.constantFrom("a", "b"),
    })
    fc.assert(fc.property(fc.array(made, { maxLength: 30 }), fc.integer({ min: 1, max: 40 }), (rows, days) => {
      const sizes = dailySizes(rows.map((one) => point(one.ago, one.bytes, one.policy, one.host)), TODAY, days)

      expect(sizes.total).toHaveLength(days)
      sizes.total.forEach((total, day) => {
        const held = sizes.pairs.flatMap((pair) => pair.bytes[day] ?? [])
        expect(total).toBe(held.length === 0 ? null : held.reduce((a, b) => a + b, 0))
      })
      for (const pair of sizes.pairs) {
        expect(pair.bytes).toHaveLength(days)
        const first = pair.bytes.findIndex((bytes) => bytes !== null)
        if (first >= 0) expect(pair.bytes.slice(first)).not.toContain(null)
        // Every pair has a point on or before the last day, as a later one counts on it.
        expect(pair.bytes[days - 1]).not.toBeNull()
      }
    }))
  })
})

describe("dailyGrowth", () => {
  const NOW = new Date("2026-12-29T00:00:00Z")
  const pair = (ago: number, firstBytes: number, baseBytes: number | null, bytes: number): PairGrowth =>
    ({ firstAt: new Date(NOW.getTime() - ago * DAY), firstBytes, baseBytes, bytes })

  it("divides what a pair grew by from its size of 31 days ago by 31", () => {
    expect(dailyGrowth([pair(100, 1, 1000, 1000 + 310)], NOW)).toBe(10)
  })

  it("measures a younger pair from its first result, by the days since it", () => {
    expect(dailyGrowth([pair(10, 1000, null, 1500)], NOW)).toBe(50)
  })

  it.each([
    [0, null],
    [6.999, null],
    [7, 10],
    [-1, null],
  ])("counts a pair with its first result %f days ago as %s", (ago, expected) => {
    expect(dailyGrowth([pair(ago, 0, null, 70)], NOW)).toBe(expected)
  })

  it("leaves out a pair that is too young, and does not take it for no growth of the others", () => {
    expect(dailyGrowth([pair(1, 0, null, 1e12), pair(40, 0, 310, 620)], NOW)).toBe(10)
  })

  it("is null with no pair", () => {
    expect(dailyGrowth([], NOW)).toBeNull()
  })

  it("is 0, not null, for a pair that did not change", () => {
    expect(dailyGrowth([pair(100, 5, 5, 5)], NOW)).toBe(0)
  })

  it("is less than nothing for a service that shrank", () => {
    expect(dailyGrowth([pair(100, 0, 620, 0), pair(14, 0, null, 70)], NOW)).toBe(-20 + 5)
  })
})
