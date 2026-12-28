import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { bojRateUrl, DEFAULT_YEN_PER_USD, parseBojRate, RateError } from "./boj"

function response(dates: unknown[], values: unknown[], more: Record<string, unknown> = {}, series = "FXERD04") {
  return {
    STATUS: 200,
    MESSAGEID: "M181000I",
    NEXTPOSITION: null,
    RESULTSET: [{ SERIES_CODE: series, VALUES: { SURVEY_DATES: dates, VALUES: values } }],
    ...more,
  }
}

describe("bojRateUrl", () => {
  it.each([
    ["2026-12-28T06:00:00Z", "202611"],
    ["2027-01-15T00:00:00Z", "202612"],
    // Already January in Japan.
    ["2026-12-31T15:00:00Z", "202612"],
    ["2026-12-31T14:59:59Z", "202611"],
    // The month before a day that the shorter month does not have.
    ["2027-03-31T00:00:00Z", "202702"],
    ["2026-10-31T00:00:00Z", "202609"],
  ])("asks at %s from the month %s", (now, month) => {
    expect(bojRateUrl(new Date(now))).toBe(`https://www.stat-search.boj.or.jp/api/v1/getDataCode?format=json&db=FM08&code=FXERD04&startDate=${month}`)
  })
})

describe("parseBojRate", () => {
  it("reads the newest value and its date", () => {
    const body = response([20261222, 20261223, 20261224], [161.53, 161.73, 161.92])

    expect(parseBojRate(body)).toEqual({ date: "2026-12-24", yenPerUsd: 161.92 })
  })

  it("skips the days with no value", () => {
    const body = response([20261224, 20261225, 20261226], [161.92, null, null])

    expect(parseBojRate(body)).toEqual({ date: "2026-12-24", yenPerUsd: 161.92 })
  })

  it.each([10, 1000])("takes the value %d", (value) => {
    expect(parseBojRate(response([20261224], [value])).yenPerUsd).toBe(value)
  })

  it("returns the last number whatever nulls surround it", () => {
    const value = fc.double({ min: 10, max: 1000, noNaN: true })
    const nulls = fc.array(fc.constant(null), { maxLength: 5 })
    fc.assert(fc.property(fc.array(fc.option(value), { maxLength: 10 }), value, nulls, (before, last, after) => {
      const values = [...before, last, ...after]
      const dates = values.map((_, i) => 20260101 + i)

      expect(parseBojRate(response(dates, values))).toEqual({
        date: `2026-01-${String(before.length + 1).padStart(2, "0")}`,
        yenPerUsd: last,
      })
    }))
  })

  it.each<[string, unknown]>([
    ["no data at the start of a month", response([null], [null], { MESSAGEID: "M181030I" })],
    ["empty arrays", response([], [])],
    ["a status of 400", response([20261224], [161.92], { STATUS: 400 })],
    ["a status as a text", response([20261224], [161.92], { STATUS: "200" })],
    ["another series", response([20261224], [161.92], {}, "FXERD01")],
    ["more dates than values", response([20261223, 20261224], [161.92])],
    ["more values than dates", response([20261224], [161.73, 161.92])],
    ["a value as a text", response([20261223, 20261224], [161.73, "161.92"])],
    ["a value of NaN", response([20261224], [NaN])],
    ["a value below 10", response([20261224], [9.99])],
    ["a value above 1000", response([20261224], [1000.01])],
    ["a negative value", response([20261224], [-161.92])],
    ["a newest value out of range after a good one", response([20261223, 20261224], [161.73, 0])],
    ["no date at the newest value", response([null], [161.92])],
    ["a month 13", response([20261324], [161.92])],
    ["the 30th of February", response([20260230], [161.92])],
    ["a date of 6 digits", response([202612], [161.92])],
    ["no result set", response([20261224], [161.92], { RESULTSET: [] })],
    ["null", null],
    ["a text", "Service Unavailable"],
    ["an empty object", {}],
  ])("refuses %s", (_, body) => {
    expect(() => parseBojRate(body)).toThrow(RateError)
  })
})

describe("DEFAULT_YEN_PER_USD", () => {
  it("is a rate that the parser accepts", () => {
    expect(parseBojRate(response([20261224], [DEFAULT_YEN_PER_USD])).yenPerUsd).toBe(DEFAULT_YEN_PER_USD)
  })
})
