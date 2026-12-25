import { afterEach, describe, expect, it, vi } from "vitest"

import { formatInstant, formatNumber } from "./format"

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
