import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { instant, isStorableText, text } from "./values"

describe("instant", () => {
  it.each([
    ["2026-12-24T03:15:00Z", "2026-12-24T03:15:00.000Z"],
    ["2026-12-24T12:15:00+09:00", "2026-12-24T03:15:00.000Z"],
    ["2026-12-24T03:15:00.123456789Z", "2026-12-24T03:15:00.123Z"],
    ["1970-01-01T00:00:00Z", "1970-01-01T00:00:00.000Z"],
    ["9998-12-31T23:59:59Z", "9998-12-31T23:59:59.000Z"],
  ])("reads %s", (value, time) => {
    expect(instant.parse(value).toISOString()).toBe(time)
  })

  it.each([
    ["before 1970", "1969-12-31T23:59:59Z"],
    ["the year 0", "0000-01-01T00:00:00Z"],
    ["the year 1 with an offset that puts it before the year 1", "0001-01-01T00:00:00+01:00"],
    ["the year 9999", "9999-01-01T00:00:00Z"],
    ["the year 9999 with an offset that puts it in the year 10000", "9999-12-31T23:59:59-23:59"],
    ["a day that the month does not have", "2026-02-30T00:00:00Z"],
    ["a second of 60", "2026-12-31T23:59:60Z"],
    ["no zone", "2026-12-24T03:15:00"],
    ["no seconds", "2026-12-24T03:15Z"],
    ["a date alone", "2026-12-24"],
    ["a number", 1798082100],
  ])("refuses %s", (_what, value) => {
    expect(instant.safeParse(value).success).toBe(false)
  })

  it("reads nothing but a time that Postgres stores, whatever the text", () => {
    fc.assert(fc.property(fc.oneof(fc.string(), fc.date({ noInvalidDate: true }).map((date) => date.toISOString())), (value) => {
      const parsed = instant.safeParse(value)
      if (!parsed.success) return
      expect(parsed.data.getTime()).toBeGreaterThanOrEqual(0)
      expect(parsed.data.getUTCFullYear()).toBeLessThan(9999)
    }))
  })
})

describe("isStorableText", () => {
  it.each(["", "text", "データ", "a\nb", "\uFEFF", "😀", "\ud83d\ude00"])("accepts %j", (value) => {
    expect(isStorableText(value)).toBe(true)
  })

  it.each([
    ["a NUL character", "a\u0000b"],
    ["the first half of a surrogate pair alone", "a\ud800"],
    ["the second half of a surrogate pair alone", "\udc00b"],
    ["the two halves in the wrong order", "\ude00\ud83d"],
  ])("refuses %s", (_what, value) => {
    expect(isStorableText(value)).toBe(false)
  })

  it("accepts exactly the texts that read back the same from UTF-8 and have no NUL character", () => {
    const anyText = fc.array(fc.oneof(fc.string({ unit: "binary" }), fc.constantFrom("\u0000", "\ud800", "\udfff")), { maxLength: 4 }).map((parts) => parts.join(""))
    fc.assert(fc.property(anyText, (value) => {
      const readsBack = new TextDecoder().decode(new TextEncoder().encode(value)) === value
      expect(isStorableText(value)).toBe(readsBack && !value.includes("\u0000"))
    }))
  })
})

describe("text", () => {
  it("accepts a text of exactly the longest length and refuses one more, and an empty one", () => {
    expect(text(5).safeParse("abcde").success).toBe(true)
    expect(text(5).safeParse("abcdef").success).toBe(false)
    expect(text(5).safeParse("").success).toBe(false)
  })

  it("refuses a text that the database does not store as it is", () => {
    expect(text(5).safeParse("a\u0000").success).toBe(false)
    expect(text(5).safeParse("a\ud800").success).toBe(false)
  })
})
