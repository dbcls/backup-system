import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { actualDailyChange } from "./actual"

const DAY = 24 * 60 * 60 * 1000
const NOW = new Date("2026-12-29T00:00:00Z")
const ago = (days: number): Date => new Date(NOW.getTime() - days * DAY)

describe("actualDailyChange", () => {
  it.each([
    [0, null],
    [6.999, null],
    [7, 100],
    [31, 700 / 31],
    [400, 700 / 31],
  ])("with the first result %f days ago is %s for 700 bytes", (days, expected) => {
    expect(actualDailyChange({ firstAt: ago(days), runsInWindow: 3, bytesInWindow: 700 }, NOW)).toBe(expected)
  })

  it("is null for a first result in the future", () => {
    expect(actualDailyChange({ firstAt: ago(-10), runsInWindow: 3, bytesInWindow: 700 }, NOW)).toBeNull()
  })

  it("is null when no run of the last 31 days says anything, however old the first result is", () => {
    expect(actualDailyChange({ firstAt: ago(400), runsInWindow: 0, bytesInWindow: 0 }, NOW)).toBeNull()
    expect(actualDailyChange({ firstAt: ago(400), runsInWindow: 1, bytesInWindow: 0 }, NOW)).toBe(0)
  })

  it("is between a 31st and a 7th of the bytes, whenever it is a number", () => {
    fc.assert(fc.property(fc.double({ min: -100, max: 1000, noNaN: true }), fc.nat(), (days, bytes) => {
      const value = actualDailyChange({ firstAt: ago(days), runsInWindow: 1, bytesInWindow: bytes }, NOW)
      if (value === null) return
      expect(value).toBeGreaterThanOrEqual(bytes / 31)
      expect(value).toBeLessThanOrEqual(bytes / 7)
    }))
  })
})
