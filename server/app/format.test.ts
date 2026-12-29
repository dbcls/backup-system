import fc from "fast-check"
import { afterEach, describe, expect, it, vi } from "vitest"

import { durationSeconds, formatDay, formatDuration, formatInstant, formatNumber, formatSignedSize, formatSize, formatUsd, formatYen, snapshotInstant } from "./format"

describe("formatInstant", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it("writes a time in Japan time, in 24 hours", () => {
    expect(formatInstant("2026-12-24T03:15:00Z")).toBe("2026/12/24 12:15")
    expect(formatInstant("2026-12-24T15:00:00Z")).toBe("2026/12/25 00:00")
    expect(formatInstant("2026-12-31T14:59:59Z")).toBe("2026/12/31 23:59")
  })

  it("writes the same text whatever the time zone of the process is", () => {
    vi.stubEnv("TZ", "America/New_York")

    expect(formatInstant("2026-12-24T03:15:00Z")).toBe("2026/12/24 12:15")
  })
})

describe("formatNumber", () => {
  it.each([
    [0, "0"],
    [999, "999"],
    [1000, "1,000"],
    [2_870_000_000_000, "2,870,000,000,000"],
    [Number.MAX_SAFE_INTEGER, "9,007,199,254,740,991"],
  ])("writes %d as %s", (value, text) => {
    expect(formatNumber(value)).toBe(text)
  })
})

describe("formatSize", () => {
  it.each([
    [0, "0 B"],
    [1, "1 B"],
    [999, "999 B"],
    [1000, "0.98 KiB"],
    [1024, "1.00 KiB"],
    [1536, "1.50 KiB"],
    [10 * 1024, "10.0 KiB"],
    [100 * 1024, "100 KiB"],
    [1023 * 1024, "1.00 MiB"],
    [84 * 1024 ** 3, "84.0 GiB"],
    [2_870_000_000_000, "2.61 TiB"],
    [Number.MAX_SAFE_INTEGER, "8.00 PiB"],
  ])("writes %d as %s", (bytes, text) => {
    expect(formatSize(bytes)).toBe(text)
  })

  it("never writes more than three digits before the point", () => {
    expect(formatSize(1024 * 999.4)).toBe("999 KiB")
    expect(formatSize(1024 * 999.5)).toBe("0.98 MiB")
  })

  it("writes a number that is within one percent of the size, with a unit of 1,024", () => {
    const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"]
    fc.assert(fc.property(fc.nat(Number.MAX_SAFE_INTEGER), (bytes) => {
      const [number = "", unit = ""] = formatSize(bytes).split(" ")
      const written = Number(number) * 1024 ** units.indexOf(unit)

      expect(units).toContain(unit)
      expect(Number(number)).toBeLessThan(1000)
      expect(Math.abs(written - bytes)).toBeLessThanOrEqual(bytes * 0.01)
    }))
  })
})

describe("formatSignedSize", () => {
  it.each([
    [0, "0 B"],
    [-0, "0 B"],
    [-0.4, "0 B"],
    [0.4, "0 B"],
    [-0.6, "\u22121 B"],
    [999.6, "0.98 KiB"],
    [1536, "1.50 KiB"],
    [-1536, "\u22121.50 KiB"],
    [-2.31 * 1024 ** 3, "\u22122.31 GiB"],
  ])("writes %d as %s", (bytes, text) => {
    expect(formatSignedSize(bytes)).toBe(text)
  })

  it("writes a loss as the size with a minus sign before it, and no hyphen", () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }), (bytes) => {
      expect(formatSignedSize(-bytes)).toBe(`\u2212${formatSignedSize(bytes)}`)
      expect(formatSignedSize(bytes)).toBe(formatSize(bytes))
    }))
  })
})

describe("durationSeconds", () => {
  it.each([
    ["30s", 30],
    ["5m", 300],
    ["1h", 3600],
    ["1d", 86_400],
    ["3d", 259_200],
    ["1h30m", 5400],
    ["0s", 0],
  ])("reads %s as %d seconds", (text, seconds) => {
    expect(durationSeconds(text)).toBe(seconds)
  })

  it.each(["", "1", "d", "1w", "1.5h", "-1d", " 1d", "1d ", "1D", "99999999999999999999d"])("reads %j as no duration", (text) => {
    expect(durationSeconds(text)).toBeNull()
  })
})

describe("formatDuration", () => {
  it.each([
    [0, "0 秒"],
    [59, "59 秒"],
    [60, "1 分"],
    [61, "1 分 1 秒"],
    [36 * 60, "36 分"],
    [3600, "1 時間"],
    [3661, "1 時間 1 分"],
    [86_400, "1 日"],
    [86_400 + 5, "1 日"],
    [30 * 86_400, "30 日"],
    [90_000, "1 日 1 時間"],
    [1000 * 86_400, "1,000 日"],
    [0.9, "0 秒"],
    [-5, "0 秒"],
  ])("writes %d seconds as %s", (seconds, text) => {
    expect(formatDuration(seconds)).toBe(text)
  })
})

describe("snapshotInstant", () => {
  it("reads the time of the name of a snapshot", () => {
    expect(snapshotInstant("20261224T031500Z")).toBe("2026-12-24T03:15:00Z")
    expect(formatInstant(snapshotInstant("20261224T031500Z") ?? "")).toBe("2026/12/24 12:15")
  })

  it.each(["", "2026-12-24T03:15:00Z", "20261224T031500", "20261224T0315Z", "20261324T031500Z", "20261224T256000Z", "x20261224T031500Z"])("reads %j as no time", (name) => {
    expect(snapshotInstant(name)).toBeNull()
  })
})

describe("formatDay", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it.each([
    ["2026-12-24", "2026/12/24"],
    ["2026-01-01", "2026/01/01"],
    ["2026-12-14T23:07:27Z", "2026/12/15"],
    ["2026-12-14T14:59:59Z", "2026/12/14"],
    ["2026-12-14T15:00:00Z", "2026/12/15"],
    ["2026-12-31T15:00:00.000Z", "2027/01/01"],
  ])("writes %s as %s", (value, text) => {
    expect(formatDay(value)).toBe(text)
  })

  it("writes the same day whatever the time zone of the process is", () => {
    vi.stubEnv("TZ", "America/New_York")

    expect(formatDay("2026-12-24")).toBe("2026/12/24")
    expect(formatDay("2026-12-14T23:07:27Z")).toBe("2026/12/15")
  })
})

describe("formatYen", () => {
  it.each([
    [0, "0"],
    [0.004, "0"],
    [0.7, "0.7"],
    [0.76, "0.76"],
    [3, "3"],
    [9.994, "9.99"],
    [9.995, "10"],
    [9.996, "10"],
    [16.24, "16.2"],
    [50, "50"],
    [50.5, "50.5"],
    [99.94, "99.9"],
    [99.95, "100"],
    [99.96, "100"],
    [829.03, "829"],
    [23876.1, "23,876"],
    [1234567.8, "1,234,568"],
  ])("writes %d yen as %s", (value, text) => {
    expect(formatYen(value)).toBe(text)
  })

  it("writes a number that is within half of its last digit", () => {
    fc.assert(fc.property(fc.double({ min: 0, max: 1e12, noNaN: true }), (value) => {
      const written = Number(formatYen(value).replaceAll(",", ""))
      const half = value >= 99.95 ? 0.5 : value >= 9.995 ? 0.05 : 0.005

      expect(Math.abs(written - value)).toBeLessThanOrEqual(half + 1e-9)
    }))
  })
})

describe("formatUsd", () => {
  it.each([
    [0, "0"],
    [0.025, "0.025"],
    [0.0138, "0.0138"],
    [0.114, "0.114"],
    [0.00037, "0.00037"],
    [0.0000047, "0.0000047"],
    [10, "10"],
    [100, "100"],
    [0.1 + 0.2, "0.3"],
  ])("writes %d dollars as %s", (value, text) => {
    expect(formatUsd(value)).toBe(text)
  })

  it("writes a number with up to seven places and no zero at the end of them", () => {
    fc.assert(fc.property(fc.double({ min: 0, max: 1e9, noNaN: true }), (value) => {
      const text = formatUsd(value)

      expect(text).toMatch(/^\d+(\.\d{0,6}[1-9])?$/)
      expect(Math.abs(Number(text) - value)).toBeLessThanOrEqual(5e-8 + value * 1e-15)
    }))
  })
})
