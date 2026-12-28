import { describe, expect, it } from "vitest"

import { contentSecurityPolicy, newNonce } from "./csp"

const ISSUER = "https://idp.example.jp/realms/master"

function directives(policy: string): Map<string, string[]> {
  return new Map(policy.split("; ").map((directive) => {
    const [name = "", ...values] = directive.split(" ")
    return [name, values]
  }))
}

describe("newNonce", () => {
  it("makes 128 bits in base64, and another value each time", () => {
    const made = new Set(Array.from({ length: 100 }, () => newNonce()))

    expect(made.size).toBe(100)
    for (const nonce of made) expect(Buffer.from(nonce, "base64")).toHaveLength(16)
  })
})

describe("contentSecurityPolicy", () => {
  it("runs script from this origin and with the nonce of the response only", () => {
    const policy = directives(contentSecurityPolicy("bm9uY2U=", ISSUER))

    expect(policy.get("script-src")).toStrictEqual(["'self'", "'nonce-bm9uY2U='"])
    expect(policy.get("default-src")).toStrictEqual(["'self'"])
  })

  it("runs no inline script in a response that has no nonce", () => {
    expect(directives(contentSecurityPolicy(null, ISSUER)).get("script-src")).toStrictEqual(["'self'"])
  })

  it.each(["script-src", "style-src", "default-src"])("never allows inline code or eval in %s", (name) => {
    for (const nonce of ["bm9uY2U=", null]) {
      const values = directives(contentSecurityPolicy(nonce, ISSUER)).get(name) ?? []

      expect(values).not.toContain("'unsafe-inline'")
      expect(values).not.toContain("'unsafe-eval'")
      expect(values.some((value) => value === "*" || value.startsWith("http") || value === "data:")).toBe(false)
    }
  })

  it("sends a form to this origin and to the origin of Keycloak only", () => {
    expect(directives(contentSecurityPolicy(null, ISSUER)).get("form-action")).toStrictEqual(["'self'", "https://idp.example.jp"])
    expect(directives(contentSecurityPolicy(null, "http://keycloak.localhost:8180/realms/zuke-dev")).get("form-action")).toStrictEqual(["'self'", "http://keycloak.localhost:8180"])
  })

  it("lets no other site frame a screen, and frames nothing", () => {
    const policy = directives(contentSecurityPolicy(null, ISSUER))

    expect(policy.get("frame-ancestors")).toStrictEqual(["'none'"])
    expect(policy.get("frame-src")).toStrictEqual(["'none'"])
    expect(policy.get("object-src")).toStrictEqual(["'none'"])
    expect(policy.get("base-uri")).toStrictEqual(["'self'"])
  })
})
