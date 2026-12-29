import fc from "fast-check"
import { describe, expect, it } from "vitest"

import type { DirectoryNumbers } from "~/plan/model"

import { dailyChange, type PolicyUsage, policyUsage, SMALL_OBJECT_BYTES, totalBytes } from "./usage"

const GIB = 1024 ** 3

function numbers(over: Partial<DirectoryNumbers> = {}): DirectoryNumbers {
  return { files: 10, size: 100 * GIB, changed1d: 0, changed7d: 0, changed30d: 0, smallFiles: 0, smallBytes: 0, ...over }
}

/** Numbers as a scan gives them: the changed sizes grow with the days and stay within the size. */
const scanned: fc.Arbitrary<DirectoryNumbers> = fc.record({
  files: fc.nat(1_000_000),
  changed: fc.array(fc.nat(2 ** 40), { minLength: 4, maxLength: 4 }),
  small: fc.option(fc.record({ share: fc.nat(100), each: fc.nat(SMALL_OBJECT_BYTES - 1) })),
}).map(({ files, changed, small }) => {
  const [changed1d = 0, changed7d = 0, changed30d = 0, size = 0] = [...changed].sort((a, b) => a - b)
  const smallFiles = small === null ? null : Math.floor(files * small.share / 100)
  return { files, size, changed1d, changed7d, changed30d, smallFiles, smallBytes: small === null ? null : (smallFiles ?? 0) * small.each }
})

const terms = fc.record({ everyDays: fc.integer({ min: 1, max: 31 }), keepSnapshots: fc.integer({ min: 1, max: 3650 }) })

const sources = fc.array(fc.option(scanned).map((one) => ({ numbers: one })), { maxLength: 6 })

describe("dailyChange", () => {
  it.each([
    [10, 0, 0, 10],
    [1, 70, 0, 10],
    [1, 7, 300, 10],
    [0, 0, 0, 0],
  ])("of %d in a day, %d in 7 and %d in 30 is %d", (changed1d, changed7d, changed30d, expected) => {
    expect(dailyChange({ changed1d, changed7d, changed30d })).toBe(expected)
  })
})

describe("policyUsage", () => {
  it("follows the formulas of the docs for one source", () => {
    fc.assert(fc.property(terms, scanned, (t, one) => {
      const usage = policyUsage(t, [{ numbers: one }])
      const daily = Math.max(one.changed1d, one.changed7d / 7, one.changed30d / 30)
      const perRun = Math.min(daily * t.everyDays, one.size)

      expect(usage).toMatchObject({ files: one.files, latestBytes: one.size, dailyChangeBytes: daily, perRunBytes: perRun, historyBytes: perRun * t.keepSnapshots, unknownDirectories: 0 })
      expect(totalBytes(usage)).toBe(one.size + perRun * t.keepSnapshots)
      expect(usage.changedFilesPerRun).toBeGreaterThanOrEqual(0)
      expect(usage.changedFilesPerRun).toBeLessThanOrEqual(one.files)
      expect(usage.smallShortPerRunBytes).toBeLessThanOrEqual(usage.smallShortBytes)
    }))
  })

  it("puts no more than the size of a directory into history at each run", () => {
    const dump = numbers({ files: 1, size: 120 * GIB, changed1d: 120 * GIB, changed7d: 120 * GIB, changed30d: 120 * GIB })

    expect(policyUsage({ everyDays: 31, keepSnapshots: 12 }, [{ numbers: dump }])).toMatchObject({
      perRunBytes: 120 * GIB,
      historyBytes: 12 * 120 * GIB,
      changedFilesPerRun: 1,
    })
  })

  it("adds up the sources and counts the unknown ones without adding them", () => {
    fc.assert(fc.property(terms, sources, (t, all) => {
      const usage = policyUsage(t, all)
      const each = all.map((one) => policyUsage(t, [one]))

      for (const key of Object.keys(usage) as (keyof PolicyUsage)[]) {
        if (key === "smallIsUpperBound") expect(usage[key]).toBe(each.some((one) => one[key]))
        else expect(usage[key]).toBeCloseTo(each.reduce((total, one) => total + one[key], 0), -1)
      }
      expect(usage.unknownDirectories).toBe(all.filter((one) => one.numbers === null).length)
    }))
  })

  it("starts from nothing at every call", () => {
    policyUsage({ everyDays: 1, keepSnapshots: 1 }, [{ numbers: numbers() }, { numbers: null }])

    expect(Object.values(policyUsage({ everyDays: 1, keepSnapshots: 1 }, [])).every((value) => value === 0 || value === false)).toBe(true)
  })

  it("counts what the small files lack to 128 KiB", () => {
    const usage = policyUsage({ everyDays: 1, keepSnapshots: 1 }, [{ numbers: numbers({ smallFiles: 3, smallBytes: 1000 }) }])

    expect(usage).toMatchObject({ smallShortBytes: 3 * 131_072 - 1000, smallIsUpperBound: false })
  })

  it("never lacks less than nothing", () => {
    const usage = policyUsage({ everyDays: 1, keepSnapshots: 1 }, [{ numbers: numbers({ smallFiles: 1, smallBytes: 10 * GIB }) }])

    expect(usage.smallShortBytes).toBe(0)
  })

  it.each([
    [{ smallFiles: null, smallBytes: null }],
    [{ smallFiles: 3, smallBytes: null }],
    [{ smallFiles: null, smallBytes: 3 }],
  ])("takes every file as small for the upper bound when the scan has %j", (small) => {
    const usage = policyUsage({ everyDays: 1, keepSnapshots: 1 }, [{ numbers: numbers(small) }])

    expect(usage).toMatchObject({ smallShortBytes: 10 * 131_072, smallIsUpperBound: true })
  })

  it("is no upper bound for a directory with no files", () => {
    const usage = policyUsage({ everyDays: 1, keepSnapshots: 1 }, [{ numbers: numbers({ files: 0, size: 0, smallFiles: null, smallBytes: null }) }])

    expect(usage).toMatchObject({ smallShortBytes: 0, smallIsUpperBound: false, changedFilesPerRun: 0 })
  })
})
