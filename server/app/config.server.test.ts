import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { cookiesAreSecure, loadConfig, priceFetchEnabled, redirectUriOf } from "./config.server"

const VALID = {
  ZUKE_DATABASE_URL: "postgres://user:secret-password@db:5432/zuke",
  ZUKE_PUBLIC_URL: "https://zuke.example.org",
  ZUKE_AUTH_ISSUER_URL: "https://idp.example.org/realms/master",
  ZUKE_AUTH_CLIENT_ID: "zuke",
}

function failure(env: Record<string, string | undefined>): string {
  try {
    loadConfig(env)
  } catch (error) {
    return error instanceof Error ? error.message : "not an Error"
  }
  throw new Error("loadConfig returned a configuration")
}

describe("loadConfig", () => {
  it("returns the values of a complete environment", () => {
    expect(loadConfig(VALID)).toStrictEqual({
      databaseUrl: VALID.ZUKE_DATABASE_URL,
      publicUrl: "https://zuke.example.org",
      auth: { issuerUrl: VALID.ZUKE_AUTH_ISSUER_URL, clientId: "zuke" },
      scanMaxDirectories: 1_000_000,
    })
  })

  it.each(Object.keys(VALID))("names %s when it is absent", (name) => {
    expect(failure({ ...VALID, [name]: undefined })).toBe(`${name} is required`)
  })

  it.each(Object.keys(VALID))("names %s when it is blank", (name) => {
    expect(failure({ ...VALID, [name]: "  " })).toBe(`${name} is required`)
  })

  it("drops the trailing slash of the public address", () => {
    expect(loadConfig({ ...VALID, ZUKE_PUBLIC_URL: "http://localhost:5173/" }).publicUrl).toBe("http://localhost:5173")
  })

  it.each([
    "zuke.example.org",
    "ftp://zuke.example.org",
    "https://zuke.example.org/zuke",
    "https://zuke.example.org/?a=1",
    "https://zuke.example.org/#a",
    "https://user:password@zuke.example.org",
  ])("refuses the public address %s", (value) => {
    expect(failure({ ...VALID, ZUKE_PUBLIC_URL: value })).toMatch(/^ZUKE_PUBLIC_URL must /)
  })

  it.each(["idp.example.org", "ldap://idp.example.org"])("refuses the issuer %s", (value) => {
    expect(failure({ ...VALID, ZUKE_AUTH_ISSUER_URL: value })).toMatch(/^ZUKE_AUTH_ISSUER_URL must /)
  })

  it("reads the limit of a scan result", () => {
    expect(loadConfig({ ...VALID, ZUKE_SCAN_MAX_DIRECTORIES: "250" }).scanMaxDirectories).toBe(250)
  })

  it.each(["0", "-1", "1.5", "1e3", "many", "99999999999999999999"])("refuses the limit %s", (value) => {
    expect(failure({ ...VALID, ZUKE_SCAN_MAX_DIRECTORIES: value })).toMatch(/^ZUKE_SCAN_MAX_DIRECTORIES /)
  })

  it("never puts a value into the message of an error", () => {
    fc.assert(fc.property(
      fc.constantFrom(...Object.keys(VALID), "ZUKE_SCAN_MAX_DIRECTORIES"),
      // The marker is in no message, so a match means that the value leaked.
      fc.string().map((value) => `zq9x7${value}`),
      (name, value) => {
        let message = ""
        try {
          loadConfig({ ...VALID, [name]: value })
        } catch (error) {
          message = error instanceof Error ? error.message : ""
        }
        expect(message).not.toContain(value.trim())
        expect(message).not.toContain("secret-password")
      },
    ))
  })
})

describe("the values that come from the public address", () => {
  it("builds the redirect URI", () => {
    expect(redirectUriOf(loadConfig(VALID))).toBe("https://zuke.example.org/auth/callback")
  })

  it("sets Secure over https and not over http", () => {
    expect(cookiesAreSecure(loadConfig(VALID))).toBe(true)
    expect(cookiesAreSecure(loadConfig({ ...VALID, ZUKE_PUBLIC_URL: "http://localhost:5173" }))).toBe(false)
  })
})

describe("priceFetchEnabled", () => {
  it.each([
    [{}, true],
    [{ ZUKE_PRICE_FETCH: "on" }, true],
    [{ ZUKE_PRICE_FETCH: "" }, true],
    [{ ZUKE_PRICE_FETCH: "off" }, false],
    [{ NODE_ENV: "production" }, true],
    [{ ZUKE_PRICE_FETCH: "OFF" }, true],
  ])("for %j is %s", (env, enabled) => {
    expect(priceFetchEnabled(env)).toBe(enabled)
  })
})
