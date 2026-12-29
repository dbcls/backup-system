import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { cleanLinks, httpUrl, type Link, linkName, MAX_LINK_NAME, MAX_LINK_URL, MAX_LINKS, shownLinks } from "./links"

const urlOfLength = (length: number) => `https://example.jp/${"a".repeat(length - "https://example.jp/".length)}`

describe("httpUrl", () => {
  it.each([
    "http://example.jp",
    "https://example.jp/a/b?c=d#e",
    "HTTPS://EXAMPLE.JP",
    "http://localhost:5175/x",
    "https://[::1]/",
    "https://日本.jp/手順",
  ])("takes %j as it was typed", (url) => {
    expect(httpUrl(url)).toBe(url)
  })

  it("drops the spaces around an address", () => {
    expect(httpUrl("  https://example.jp/ \n")).toBe("https://example.jp/")
  })

  it.each([
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "JavaScript://example.jp/%0Aalert(1)",
    " javascript:alert(1)",
    "\tjavascript:alert(1)",
    "\u0001javascript:alert(1)",
    "\u0001https://example.jp",
    "\u0000https://example.jp",
    "java\nscript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "ftp://example.jp",
    "mailto:a@example.jp",
    "//example.jp",
    "/services/x",
    "example.jp",
    "http:example.com",
    "https:/example.jp",
    "http:\\\\example.jp",
    "http://",
    "https://?q",
    "http://exa mple.jp",
    "https://example.jp/a\nb",
    "https://example.jp/a\tb",
    "https://example.jp/a\rb",
    "https://exa\u007fmple.jp",
    "https://example.jp/a\u0000",
    "https://example.jp/a b",
    "https://example.jp/a\u3000b",
    "https://example.jp:99999",
    "",
    "   ",
  ])("refuses %j", (url) => {
    expect(httpUrl(url)).toBeNull()
  })

  it("takes an address of 2048 characters and refuses one of 2049", () => {
    expect(MAX_LINK_URL).toBe(2048)
    expect(httpUrl(urlOfLength(2048))).toBe(urlOfLength(2048))
    expect(httpUrl(urlOfLength(2049))).toBeNull()
    expect(httpUrl(` ${urlOfLength(2048)} `)).toBe(urlOfLength(2048))
  })

  it("never takes an address of another scheme", () => {
    const typed = fc.tuple(fc.constantFrom("", " ", "\t", "\u0001", "\ufeff", "javascript:", "data:", "http:", "https://", "HtTp://"), fc.string({ unit: "binary" })).map(([a, b]) => a + b)
    fc.assert(fc.property(typed, (value) => {
      const url = httpUrl(value)
      if (url === null) return
      expect(url).toMatch(/^https?:\/\//i)
      expect(["http:", "https:"]).toContain(new URL(url).protocol)
    }), { numRuns: 1000 })
  })
})

describe("linkName", () => {
  it.each([
    ["docs", "docs"],
    ["  戻す手順  ", "戻す手順"],
    ["a".repeat(MAX_LINK_NAME), "a".repeat(MAX_LINK_NAME)],
    ["a".repeat(MAX_LINK_NAME + 1), null],
    ["", null],
    ["  \n ", null],
    ["a\nb", null],
    ["a\u0000", null],
    ["a\u007fb", null],
    ["<img src=x>", "<img src=x>"],
  ])("reads %j as %j", (typed, name) => {
    expect(linkName(typed)).toBe(name)
  })
})

const row = (name: string, url = "https://example.jp"): Link => ({ name, url })

describe("cleanLinks", () => {
  it("keeps the order of the rows, and leaves out the rows with both boxes empty", () => {
    expect(cleanLinks([row("", ""), row(" b "), row("  ", " \t"), row("a", " http://a.example.jp ")])).toStrictEqual({
      ok: true,
      links: [row("b"), row("a", "http://a.example.jp")],
    })
    expect(cleanLinks([])).toStrictEqual({ ok: true, links: [] })
  })

  it("says each wrong box with the row as the form has it", () => {
    expect(cleanLinks([row("", ""), row("", "https://example.jp"), row("x", ""), row("", "javascript:alert(1)")])).toStrictEqual({
      ok: false,
      reason: "rows",
      problems: [{ index: 1, field: "name" }, { index: 2, field: "url" }, { index: 3, field: "name" }, { index: 3, field: "url" }],
    })
  })

  it("takes 20 links with empty rows among them, and refuses 21", () => {
    const rows = (count: number) => Array.from({ length: count }, (_, i) => row(`link ${i}`))

    expect(MAX_LINKS).toBe(20)
    expect(cleanLinks([...rows(20), row("", "")])).toMatchObject({ ok: true })
    expect(cleanLinks(rows(21))).toStrictEqual({ ok: false, reason: "too-many" })
  })

  it("accepts only what is shown unchanged, with an address of HTTP or HTTPS", () => {
    const name = fc.oneof(fc.string({ unit: "binary", maxLength: 120 }), fc.constantFrom("", "docs", " x "))
    const url = fc.oneof(fc.webUrl({ withQueryParameters: true, withFragments: true }), fc.string({ unit: "binary" }), fc.constantFrom("", "javascript:alert(1)", " HTTP://a.jp "))
    fc.assert(fc.property(fc.array(fc.record({ name, url }), { maxLength: 8 }), (rows) => {
      const cleaned = cleanLinks(rows)
      if (!cleaned.ok) return
      expect(shownLinks(cleaned.links)).toStrictEqual(cleaned.links)
      for (const link of cleaned.links) expect(link.url).toMatch(/^https?:\/\//i)
    }), { numRuns: 500 })
  })
})

describe("shownLinks", () => {
  it.each([null, undefined, "links", 5, { name: "a", url: "https://a.jp" }])("shows nothing for %j", (stored) => {
    expect(shownLinks(stored)).toStrictEqual([])
  })

  it("leaves out what is no link, and keeps the rest", () => {
    expect(shownLinks([
      null,
      "https://example.jp",
      [],
      { name: "a" },
      { url: "https://example.jp" },
      { name: 1, url: "https://example.jp" },
      { name: "a", url: ["https://example.jp"] },
      { name: "bad", url: "javascript:alert(1)" },
      { name: "bad", url: "data:text/html,x" },
      { name: "", url: "https://example.jp" },
      { name: "good", url: "https://example.jp", extra: "x" },
    ])).toStrictEqual([row("good")])
  })
})
