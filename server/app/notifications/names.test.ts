import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { hasWebhookAddress, cleanSlackWebhookUrl } from "./names"

const URL_OK = "https://hooks.slack.com/services/T00000000/B00000000/abcDEF123"

/** A URL of the longest length that the form takes, and one more. */
const ofLength = (length: number) => `https://hooks.slack.com/services/${"a".repeat(length - "https://hooks.slack.com/services/".length)}`

describe("cleanSlackWebhookUrl", () => {
  it("accepts the address of a webhook, without the spaces around it", () => {
    expect(cleanSlackWebhookUrl(URL_OK)).toBe(URL_OK)
    expect(cleanSlackWebhookUrl(`  ${URL_OK}\n`)).toBe(URL_OK)
  })

  it("accepts 500 characters and refuses 501", () => {
    expect(cleanSlackWebhookUrl(ofLength(500))).toBe(ofLength(500))
    expect(cleanSlackWebhookUrl(ofLength(501))).toBeNull()
  })

  it("stores the host in lower case and no default port", () => {
    expect(cleanSlackWebhookUrl("HTTPS://HOOKS.SLACK.COM:443/services/x")).toBe("https://hooks.slack.com/services/x")
  })

  it.each([
    "",
    "   ",
    "hooks.slack.com/services/x",
    "http://hooks.slack.com/services/x",
    "https://example.jp/services/x",
    "https://slack.com/services/x",
    "https://hooks.slack.com.evil.example/services/x",
    "https://hooks.slack.com./services/x",
    "https://evil.example/hooks.slack.com/services/x",
    "https://hooks.slack.com@evil.example/services/x",
    "https://evil.example\\@hooks.slack.com.evil.example/services/x",
    "https://user:pw@hooks.slack.com/services/x",
    "https://user@hooks.slack.com/services/x",
    "https://hooks.slack.com:8443/services/x",
    "https://hooks.slack.com:80/services/x",
    "https://hooks.slack.com/services/x?a=1",
    "https://hooks.slack.com/services/x#a",
    "https://hooks.slack.com/",
    "https://hooks.slack.com/services",
    "https://hooks.slack.com/services/",
    "https://hooks.slack.com/services//",
    "https://hooks.slack.com/services/a//b",
    "https://hooks.slack.com/services/x/",
    "https://hooks.slack.com/services/x?",
    "https://hooks.slack.com/services/x#",
    "https://hooks.slack.com/Services/x",
    "https://hooks.slack.com/api/x",
    "https://hooks.slack.com/services/../api/x",
    "https://hooks.slack.com/services/%2e%2e/api",
    "https://hooks.slack.com/services/a b",
    "https://hooks.slack.com/services/a\nb",
    "https://hooks.slack.com/services/a\u0000b",
    "https://hooks.slack.com/services/日本",
  ])("refuses %j", (typed) => {
    expect(cleanSlackWebhookUrl(typed)).toBeNull()
  })

  it.each([`${URL_OK}?`, `${URL_OK}#`])("stores no empty query and no empty fragment: %s", (typed) => {
    const stored = cleanSlackWebhookUrl(typed)

    expect(stored ?? "").not.toMatch(/[?#]/)
  })

  it("never accepts an address of another host", () => {
    const piece = fc.constantFrom("https:", "http:", "//", "/", "\\", "@", ":", "?", "#", ".", "..", "%2e", "%2f", "%40", "hooks.slack.com", "evil.example", "services", "443", " ", "\t", "x", "。", "[", "]")
    const typed = fc.oneof(
      fc.string(),
      fc.webUrl({ withQueryParameters: true, withFragments: true }),
      fc.array(piece, { maxLength: 12 }).map((parts) => parts.join("")),
      fc.array(piece, { maxLength: 8 }).map((parts) => `https://${parts.join("")}`),
      fc.array(piece, { maxLength: 8 }).map((parts) => `https://hooks.slack.com${parts.join("")}`),
    )

    fc.assert(fc.property(typed, (text) => {
      const stored = cleanSlackWebhookUrl(text)
      if (stored === null) return
      expect(new URL(text.trim()).hostname).toBe("hooks.slack.com")
      const url = new URL(stored)
      expect(url.hostname).toBe("hooks.slack.com")
      expect(url.protocol).toBe("https:")
      expect(`${url.username}${url.password}${url.port}`).toBe("")
      expect(stored.startsWith("https://hooks.slack.com/services/")).toBe(true)
    }), { numRuns: 3000 })
  })
})

describe("hasWebhookAddress", () => {
  it.each([
    "https://hooks.slack.com/services/T00000000/B00000000/abcDEF123",
    "the channel at hooks.slack.com/services/T/B/x",
    "HOOKS.SLACK.COM",
  ])("finds the address in %j", (label) => {
    expect(hasWebhookAddress(label)).toBe(true)
  })

  it.each(["BSI Slack #zuke-alert", "slack.com", "hooks", ""])("finds none in %j", (label) => {
    expect(hasWebhookAddress(label)).toBe(false)
  })
})
