import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { bearerToken, newServiceToken } from "./token.server"

describe("newServiceToken", () => {
  it("makes a different token of 43 URL-safe characters each time", () => {
    const tokens = new Set(Array.from({ length: 200 }, () => newServiceToken()))

    expect(tokens.size).toBe(200)
    for (const token of tokens) expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })
})

describe("bearerToken", () => {
  const token = newServiceToken()

  it("returns the token of a Bearer header", () => {
    expect(bearerToken(`Bearer ${token}`)).toBe(token)
  })

  it.each(["bearer", "BEARER", "BeArEr"])("reads the scheme %s in any case", (scheme) => {
    expect(bearerToken(`${scheme} ${token}`)).toBe(token)
  })

  it("allows spaces around the header and after the scheme", () => {
    expect(bearerToken(`  Bearer   ${token}  `)).toBe(token)
  })

  it.each([
    ["no header", null],
    ["an empty header", ""],
    ["the scheme alone", "Bearer"],
    ["the scheme and a space", "Bearer "],
    ["another scheme", `Basic ${token}`],
    ["no scheme", token],
    ["two tokens", `Bearer ${token} ${token}`],
    ["a token that is too short", `Bearer ${token.slice(1)}`],
    ["a token that is too long", `Bearer ${token}a`],
    ["a token with another character", `Bearer ${token.slice(1)}+`],
  ])("returns nothing for %s", (_what, header) => {
    expect(bearerToken(header)).toBeNull()
  })

  it("returns nothing or a token of the form that the Zuke server makes, for any header", () => {
    fc.assert(fc.property(fc.string({ unit: "binary" }), (header) => {
      const read = bearerToken(header)
      if (read !== null) expect(read).toMatch(/^[A-Za-z0-9_-]{43}$/)
    }))
  })
})
