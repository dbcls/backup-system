import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { heldToSameOrigin, refusedAsCrossSite } from "./csrf"

const AT = "https://zuke.example.jp/admins"

function request(method: string, headers: Record<string, string>): Request {
  return new Request(AT, { method, headers })
}

const WRITES = ["POST", "PUT", "PATCH", "DELETE"] as const
const READS = ["GET", "HEAD", "OPTIONS"] as const

describe("refusedAsCrossSite", () => {
  it("lets a write from the Zuke server's own pages through", () => {
    for (const method of WRITES) {
      expect(refusedAsCrossSite(request(method, { "origin": "https://zuke.example.jp", "sec-fetch-site": "same-origin" })), method).toBe(false)
      expect(refusedAsCrossSite(request(method, { origin: "https://zuke.example.jp" })), method).toBe(false)
      expect(refusedAsCrossSite(request(method, { "sec-fetch-site": "same-origin" })), method).toBe(false)
    }
  })

  it("refuses a write from a sibling subdomain, which SameSite=Lax would still send the cookie for", () => {
    expect(refusedAsCrossSite(request("POST", { "origin": "https://evil.example.jp", "sec-fetch-site": "same-site" }))).toBe(true)
    expect(refusedAsCrossSite(request("POST", { origin: "https://evil.example.jp" }))).toBe(true)
    expect(refusedAsCrossSite(request("POST", { "sec-fetch-site": "same-site" }))).toBe(true)
  })

  it("refuses a write from another site, a sandboxed document or with an unreadable origin", () => {
    expect(refusedAsCrossSite(request("POST", { "origin": "https://evil.example", "sec-fetch-site": "cross-site" }))).toBe(true)
    expect(refusedAsCrossSite(request("POST", { origin: "null" }))).toBe(true)
    expect(refusedAsCrossSite(request("DELETE", { origin: "not a url" }))).toBe(true)
    // Another port on the same host is another origin.
    expect(refusedAsCrossSite(request("POST", { origin: "https://zuke.example.jp:8443" }))).toBe(true)
  })

  it("lets a write through when the browser used https and the proxy hands the application http", () => {
    const behindProxy = new Request(AT.replace("https:", "http:"), {
      method: "POST",
      headers: { "origin": "https://zuke.example.jp", "sec-fetch-site": "same-origin" },
    })
    expect(refusedAsCrossSite(behindProxy)).toBe(false)
  })

  it("refuses a write whose two headers disagree", () => {
    expect(refusedAsCrossSite(request("POST", { "origin": "https://zuke.example.jp", "sec-fetch-site": "cross-site" }))).toBe(true)
  })

  it("refuses a write that identifies no origin at all, which no current browser sends", () => {
    expect(refusedAsCrossSite(request("POST", {}))).toBe(true)
  })

  it("never refuses a read, whatever it claims about where it came from", () => {
    const site = fc.constantFrom("same-origin", "same-site", "cross-site", "none", undefined)
    const origin = fc.constantFrom("https://zuke.example.jp", "https://evil.example", "null", "garbage", undefined)
    fc.assert(fc.property(fc.constantFrom(...READS), site, origin, (method, s, o) => {
      const headers: Record<string, string> = {}
      if (s !== undefined) headers["sec-fetch-site"] = s
      if (o !== undefined) headers.origin = o
      expect(refusedAsCrossSite(request(method, headers))).toBe(false)
    }))
  })

  it("refuses every write whose origin names another host, in any case of the method", () => {
    const host = fc.domain().filter((one) => one !== "zuke.example.jp")
    const method = fc.constantFrom(...WRITES).chain((one) => fc.constantFrom(one, one.toLowerCase()))
    fc.assert(fc.property(method, host, (m, h) => {
      expect(refusedAsCrossSite(request(m, { origin: `https://${h}` }))).toBe(true)
    }))
  })
})

describe("heldToSameOrigin", () => {
  it.each(["/", "/admins", "/auth/logout", "/api", "/apis/x", "/API/v1/scans", "//api/v1/scans", "/api%2Fv1", "/admins/api/"])("holds %s to the check", (path) => {
    expect(heldToSameOrigin(path)).toBe(true)
  })

  it.each(["/api/v1/scans", "/api/v1/runs/x", "/api/"])("leaves %s to the bearer token", (path) => {
    expect(heldToSameOrigin(path)).toBe(false)
  })

  it("holds a path that only reaches /api/ before it is resolved", () => {
    for (const path of ["/api/../admins", "/api/%2e%2e/admins"]) {
      expect(heldToSameOrigin(new URL(path, "https://zuke.example.jp").pathname), path).toBe(true)
    }
  })
})
