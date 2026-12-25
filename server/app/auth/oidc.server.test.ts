/**
 * `beginLogin` / `completeLogin` / `endSessionUrl` against a stubbed Keycloak.
 *
 * Keycloak is the mock-able boundary, so `openid-client`'s
 * two functions that reach the network — `discovery` and
 * `authorizationCodeGrant` — are replaced. Everything else (`buildAuthorizationUrl`,
 * `calculatePKCECodeChallenge`, `buildEndSessionUrl`, `Configuration`) runs for
 * real against a `Configuration` built from fake server metadata, so the URLs
 * this file asserts on are the ones the real code path produces.
 */

import { parseCookie } from "cookie"
import * as oidc from "openid-client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("openid-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("openid-client")>()
  return { ...actual, discovery: vi.fn(), authorizationCodeGrant: vi.fn() }
})

import { cookieName } from "./cookie"
import { beginLogin, clearedFlowCookie, completeLogin, endSessionUrl } from "./oidc.server"

/** The environment below serves over http, so the name has no `__Host-`. */
const FLOW_COOKIE = cookieName("login", false)

const ENV = {
  ZUKE_PUBLIC_URL: "http://localhost:5173",
  ZUKE_AUTH_ISSUER_URL: "https://idp.example/realms/zuke-test",
  ZUKE_AUTH_CLIENT_ID: "zuke-test",
} as const

const REDIRECT_URI = `${ENV.ZUKE_PUBLIC_URL}/auth/callback`

const SERVER_METADATA: oidc.ServerMetadata = {
  issuer: ENV.ZUKE_AUTH_ISSUER_URL,
  authorization_endpoint: `${ENV.ZUKE_AUTH_ISSUER_URL}/protocol/openid-connect/auth`,
  token_endpoint: `${ENV.ZUKE_AUTH_ISSUER_URL}/protocol/openid-connect/token`,
  end_session_endpoint: `${ENV.ZUKE_AUTH_ISSUER_URL}/protocol/openid-connect/logout`,
}

type GrantCall = [oidc.Configuration, URL, { pkceCodeVerifier: string, expectedState: string, expectedNonce: string }]

/** What the grant resolves to, read off the library so that a field it adds to the type does not break the fake. */
type GrantedTokens = Awaited<ReturnType<typeof oidc.authorizationCodeGrant>>

function fakeTokens(
  claims: { sub: string, preferred_username?: string, name?: string },
): GrantedTokens {
  return {
    claims: () => claims,
    id_token: "an-id-token",
  } as unknown as GrantedTokens
}

/** The `Cookie` header a browser would send back for a given `Set-Cookie`. */
function requestWithCookie(setCookie: string, url = "http://localhost:5173/"): Request {
  const pair = setCookie.split(";")[0] ?? ""
  return new Request(url, { headers: { cookie: pair } })
}

function flowField(setCookie: string, key: string): string {
  const header = requestWithCookie(setCookie).headers.get("cookie") ?? ""
  const raw = parseCookie(header)[FLOW_COOKIE] ?? ""
  return new URLSearchParams(raw).get(key) ?? ""
}

beforeEach(() => {
  for (const [key, value] of Object.entries(ENV)) vi.stubEnv(key, value)
  vi.mocked(oidc.discovery).mockResolvedValue(new oidc.Configuration(SERVER_METADATA, ENV.ZUKE_AUTH_CLIENT_ID))
  vi.mocked(oidc.authorizationCodeGrant).mockReset()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("beginLogin: PKCE", () => {
  it("uses S256 as the code challenge method", async () => {
    const { authorizationUrl } = await beginLogin(null)

    expect(new URL(authorizationUrl).searchParams.get("code_challenge_method")).toBe("S256")
  })

  it("sends a code_challenge that is the S256 hash of the verifier held in the cookie", async () => {
    const { authorizationUrl, cookie } = await beginLogin(null)
    const verifier = flowField(cookie, "verifier")

    const expected = await oidc.calculatePKCECodeChallenge(verifier)
    expect(new URL(authorizationUrl).searchParams.get("code_challenge")).toBe(expected)
  })

  it("never puts the PKCE verifier itself in the authorization URL", async () => {
    const { authorizationUrl, cookie } = await beginLogin(null)
    const verifier = flowField(cookie, "verifier")

    expect(new URL(authorizationUrl).search).not.toContain(verifier)
  })
})

describe("beginLogin: the flow cookie", () => {
  it("is HttpOnly, SameSite=Lax and expires after 10 minutes", async () => {
    const { cookie } = await beginLogin(null)

    expect(cookie).toContain("HttpOnly")
    expect(cookie).toContain("SameSite=Lax")
    expect(cookie).toContain("Max-Age=600")
  })

  it("has no Secure attribute when the public address is http", async () => {
    vi.stubEnv("ZUKE_PUBLIC_URL", "http://localhost:5173")

    const { cookie } = await beginLogin(null)

    expect(cookie).not.toContain("Secure")
  })

  it("has Secure when the public address is https, with no separate flag to disagree", async () => {
    vi.stubEnv("ZUKE_PUBLIC_URL", "https://zuke.example.jp")

    const { cookie } = await beginLogin(null)

    expect(cookie).toContain("Secure")
  })

  /**
   * A cookie under `__Host-` cannot be set by a sibling subdomain, which could
   * otherwise make the reader complete a sign-in it started for itself.
   */
  it("is named with __Host-, with Path=/ and no Domain, when the public address is https", async () => {
    vi.stubEnv("ZUKE_PUBLIC_URL", "https://zuke.example.jp")

    const { cookie } = await beginLogin(null)

    expect(cookie.startsWith("__Host-zuke_login=")).toBe(true)
    expect(cookie).toContain("Path=/")
    expect(cookie).toContain("Secure")
    expect(cookie).not.toMatch(/domain=/i)
    expect(clearedFlowCookie().startsWith("__Host-zuke_login=")).toBe(true)
  })

  it("is named without __Host- over http, which a browser would refuse the prefix on", async () => {
    const { cookie } = await beginLogin(null)

    expect(cookie.startsWith("zuke_login=")).toBe(true)
  })

  it("is read back under the https name only, so one set under the plain name by another host is not", async () => {
    vi.stubEnv("ZUKE_PUBLIC_URL", "https://zuke.example.jp")
    const { cookie } = await beginLogin(null)
    vi.mocked(oidc.authorizationCodeGrant).mockResolvedValue(fakeTokens({ sub: "u1" }))
    const value = cookie.split(";")[0]?.split("=").slice(1).join("=") ?? ""
    const state = new URLSearchParams(parseCookie(`${FLOW_COOKIE}=${value}`)[FLOW_COOKIE] ?? "").get("state") ?? ""
    const callback = `https://zuke.example.jp/auth/callback?code=abc&state=${state}`

    const plain = new Request(callback, { headers: { cookie: `zuke_login=${value}` } })
    expect(await completeLogin(plain)).toEqual({ ok: false, reason: "no-flow" })
    const prefixed = new Request(callback, { headers: { cookie: `__Host-zuke_login=${value}` } })
    expect((await completeLogin(prefixed)).ok).toBe(true)
  })

  it("clearedFlowCookie expires immediately", () => {
    expect(clearedFlowCookie()).toContain("Max-Age=0")
  })
})

describe("beginLogin: state and the return address are defined in the cookie, not in state", () => {
  it("puts state in both the URL and the cookie, and they match", async () => {
    const { authorizationUrl, cookie } = await beginLogin("/services/abc")

    expect(new URL(authorizationUrl).searchParams.get("state")).toBe(flowField(cookie, "state"))
  })

  it("does not encode the return address into state or anywhere else in the URL", async () => {
    const { authorizationUrl } = await beginLogin("/services/abc")

    expect(new URL(authorizationUrl).search).not.toContain("services")
  })

  it("stores the return address in the cookie", async () => {
    const { cookie } = await beginLogin("/services/abc")

    expect(flowField(cookie, "redirect")).toBe("/services/abc")
  })

  it("normalizes an off-site return address before writing it to the cookie", async () => {
    const { cookie } = await beginLogin("https://evil.example/")

    expect(flowField(cookie, "redirect")).toBe("/")
  })
})

describe("beginLogin: redirect_uri comes from configuration", () => {
  it("puts the configured redirect URI in the authorization URL", async () => {
    const { authorizationUrl } = await beginLogin(null)

    expect(new URL(authorizationUrl).searchParams.get("redirect_uri")).toBe(REDIRECT_URI)
  })
})

describe("completeLogin: no flow to complete", () => {
  it("reports no-flow when there is no flow cookie at all", async () => {
    const request = new Request("http://localhost:5173/auth/callback?code=abc&state=xyz")

    expect(await completeLogin(request)).toEqual({ ok: false, reason: "no-flow" })
  })

  it("reports no-flow when the cookie is present but missing state, nonce or verifier", async () => {
    const request = new Request("http://localhost:5173/auth/callback", {
      headers: { cookie: `${FLOW_COOKIE}=redirect=%2Fadmins` },
    })

    expect(await completeLogin(request)).toEqual({ ok: false, reason: "no-flow" })
  })
})

describe("completeLogin: redirect_uri comes from configuration, not request.url", () => {
  it("builds the token-exchange URL from the configured redirect URI and only the query string of request.url", async () => {
    const { cookie } = await beginLogin(null)
    vi.mocked(oidc.authorizationCodeGrant).mockResolvedValue(fakeTokens({ sub: "u1" }))

    // Behind the proxy the request lands on an internal host and path that
    // disagree with the registered redirect URI.
    const request = requestWithCookie(
      cookie,
      `http://internal-app:3000/some/other/path?code=abc&state=${flowField(cookie, "state")}`,
    )

    await completeLogin(request)

    const [, currentUrl] = vi.mocked(oidc.authorizationCodeGrant).mock.calls[0] as GrantCall
    expect(currentUrl.origin + currentUrl.pathname).toBe(REDIRECT_URI)
    expect(currentUrl.search).toBe(`?code=abc&state=${flowField(cookie, "state")}`)
  })
})

describe("completeLogin: state is checked against the cookie, not trusted from the URL", () => {
  it("passes the cookie's state as expectedState", async () => {
    const { cookie } = await beginLogin(null)
    vi.mocked(oidc.authorizationCodeGrant).mockResolvedValue(fakeTokens({ sub: "u1" }))

    await completeLogin(requestWithCookie(cookie, `http://localhost:5173/auth/callback?code=abc&state=${flowField(cookie, "state")}`))

    const [, , checks] = vi.mocked(oidc.authorizationCodeGrant).mock.calls[0] as GrantCall
    expect(checks.expectedState).toBe(flowField(cookie, "state"))
  })

  /** Two tabs sent to sign in at once: the later one's cookie replaced the earlier one's flow. */
  it("reports no-flow without exchanging the code when the URL's state is not the cookie's", async () => {
    const { cookie } = await beginLogin(null)
    vi.mocked(oidc.authorizationCodeGrant).mockResolvedValue(fakeTokens({ sub: "u1" }))

    const request = requestWithCookie(
      cookie,
      "http://localhost:5173/auth/callback?code=abc&state=something-else-entirely",
    )

    expect(await completeLogin(request)).toEqual({ ok: false, reason: "no-flow" })
    expect(oidc.authorizationCodeGrant).not.toHaveBeenCalled()
  })

  it("leaves a callback with no state at all to the exchange, which refuses it", async () => {
    const { cookie } = await beginLogin(null)
    vi.mocked(oidc.authorizationCodeGrant).mockRejectedValue(new Error("state missing"))
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined)

    expect(await completeLogin(requestWithCookie(cookie, "http://localhost:5173/auth/callback?code=abc")))
      .toEqual({ ok: false, reason: "rejected" })
    logged.mockRestore()
  })
})

describe("completeLogin: outcomes", () => {
  it("returns the sub, display name, id token and the return address from the cookie on success", async () => {
    const { cookie } = await beginLogin("/admins")
    vi.mocked(oidc.authorizationCodeGrant).mockResolvedValue(
      fakeTokens({ sub: "abc-def", preferred_username: "curator" }),
    )
    const request = requestWithCookie(
      cookie,
      `http://localhost:5173/auth/callback?code=abc&state=${flowField(cookie, "state")}`,
    )

    expect(await completeLogin(request)).toEqual({
      ok: true,
      login: { sub: "abc-def", accountName: "curator", name: "curator", idToken: "an-id-token", redirectTo: "/admins" },
    })
  })

  /** The header and the list of administrators are read by someone who wants to know who it was, and an account id does not tell them. */
  it("names the person by their own name, not their account id, when the realm gives both", async () => {
    const { cookie } = await beginLogin(null)
    vi.mocked(oidc.authorizationCodeGrant).mockResolvedValue(
      fakeTokens({ sub: "abc-def", preferred_username: "ts-suecharo", name: "Hirotaka Suetake" }),
    )
    const request = requestWithCookie(
      cookie,
      `http://localhost:5173/auth/callback?code=abc&state=${flowField(cookie, "state")}`,
    )
    const outcome = await completeLogin(request)
    expect(outcome.ok && outcome.login.name).toBe("Hirotaka Suetake")
  })

  it.each([
    [{ sub: "s1", preferred_username: "ts-suecharo", name: "" }, "ts-suecharo"],
    [{ sub: "s1", preferred_username: "ts-suecharo", name: "   " }, "ts-suecharo"],
    [{ sub: "s1", preferred_username: "ts-suecharo", name: "  Hirotaka Suetake " }, "Hirotaka Suetake"],
    [{ sub: "s1", name: "" }, "s1"],
    [{ sub: "s1" }, "s1"],
  ])("falls back from the name to the account id, and from that to the subject: %o", async (claims, expected) => {
    const { cookie } = await beginLogin(null)
    vi.mocked(oidc.authorizationCodeGrant).mockResolvedValue(fakeTokens(claims))
    const request = requestWithCookie(
      cookie,
      `http://localhost:5173/auth/callback?code=abc&state=${flowField(cookie, "state")}`,
    )
    const outcome = await completeLogin(request)
    expect(outcome.ok && outcome.login.name).toBe(expected)
  })

  it("reports rejected when the token exchange itself is refused", async () => {
    const { cookie } = await beginLogin(null)
    vi.mocked(oidc.authorizationCodeGrant).mockRejectedValue(new Error("invalid_grant"))
    const request = requestWithCookie(
      cookie,
      `http://localhost:5173/auth/callback?code=abc&state=${flowField(cookie, "state")}`,
    )

    expect(await completeLogin(request)).toEqual({ ok: false, reason: "rejected" })
  })

  it("logs why the exchange failed, with the kind, code and cause but not the code or the verifier", async () => {
    const { cookie } = await beginLogin(null)
    const secretCode = "authorization-code-abc"
    const failure = Object.assign(new Error("invalid_grant (Code not valid)"), {
      code: "OAUTH_RESPONSE_BODY_ERROR",
      cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
      request: `code=${secretCode}`,
    })
    vi.mocked(oidc.authorizationCodeGrant).mockRejectedValue(failure)
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const request = requestWithCookie(
      cookie,
      `http://localhost:5173/auth/callback?code=${secretCode}&state=${flowField(cookie, "state")}`,
    )

    expect(await completeLogin(request)).toEqual({ ok: false, reason: "rejected" })
    expect(logged).toHaveBeenCalledTimes(1)
    const text = JSON.stringify(logged.mock.calls)
    expect(text).toContain("invalid_grant (Code not valid)")
    expect(text).toContain("OAUTH_RESPONSE_BODY_ERROR")
    expect(text).toContain("ECONNREFUSED")
    expect(text).not.toContain(secretCode)
    expect(text).not.toContain(flowField(cookie, "verifier"))
    logged.mockRestore()
  })

  it("logs the OAuth error and the status the token endpoint returned, but not the code, the verifier or the secret", async () => {
    const { cookie } = await beginLogin(null)
    const secretCode = "authorization-code-abc"
    const clientSecret = "client-secret-xyz"
    const failure = new oidc.ResponseBodyError("server responded with an error in the response body", {
      cause: { error: "invalid_client", error_description: "Invalid client or Invalid client credentials" },
      response: new Response(`code=${secretCode}&client_secret=${clientSecret}`, { status: 401 }),
    })
    vi.mocked(oidc.authorizationCodeGrant).mockRejectedValue(failure)
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const request = requestWithCookie(
      cookie,
      `http://localhost:5173/auth/callback?code=${secretCode}&state=${flowField(cookie, "state")}`,
    )

    expect(await completeLogin(request)).toEqual({ ok: false, reason: "rejected" })
    expect(logged).toHaveBeenCalledTimes(1)
    expect(logged.mock.calls[0]?.[1]).toMatchObject({
      name: "ResponseBodyError",
      code: "OAUTH_RESPONSE_BODY_ERROR",
      error: "invalid_client",
      error_description: "Invalid client or Invalid client credentials",
      status: 401,
    })
    const text = JSON.stringify(logged.mock.calls)
    expect(text).not.toContain(secretCode)
    expect(text).not.toContain(clientSecret)
    expect(text).not.toContain(flowField(cookie, "verifier"))
    logged.mockRestore()
  })

  it("reports rejected when the response has no claims or no ID token", async () => {
    const { cookie } = await beginLogin(null)
    vi.mocked(oidc.authorizationCodeGrant).mockResolvedValue(
      { claims: () => undefined, id_token: undefined } as unknown as ReturnType<typeof fakeTokens>,
    )
    const request = requestWithCookie(
      cookie,
      `http://localhost:5173/auth/callback?code=abc&state=${flowField(cookie, "state")}`,
    )

    expect(await completeLogin(request)).toEqual({ ok: false, reason: "rejected" })
  })
})

describe("discovery", () => {
  /**
   * Keycloak unreachable for a moment (a deploy, its maintenance) must not
   * leave sign-in broken until the process restarts.
   */
  it("reads the metadata again on the next sign-in after a read failed", async () => {
    vi.resetModules()
    const freshOidc = await import("openid-client")
    vi.mocked(freshOidc.discovery).mockReset()
    vi.mocked(freshOidc.discovery)
      .mockRejectedValueOnce(new Error("ECONNREFUSED"))
      .mockResolvedValueOnce(new freshOidc.Configuration(SERVER_METADATA, ENV.ZUKE_AUTH_CLIENT_ID))
    const fresh = await import("./oidc.server")

    await expect(fresh.beginLogin(null)).rejects.toThrow("ECONNREFUSED")
    const { authorizationUrl } = await fresh.beginLogin(null)

    expect(new URL(authorizationUrl).origin + new URL(authorizationUrl).pathname)
      .toBe(SERVER_METADATA.authorization_endpoint)
    expect(vi.mocked(freshOidc.discovery)).toHaveBeenCalledTimes(2)
  })

  it("keeps the metadata once it was read, and reads it once for sign-ins that start together", async () => {
    vi.resetModules()
    const freshOidc = await import("openid-client")
    vi.mocked(freshOidc.discovery).mockReset()
    vi.mocked(freshOidc.discovery)
      .mockResolvedValue(new freshOidc.Configuration(SERVER_METADATA, ENV.ZUKE_AUTH_CLIENT_ID))
    const fresh = await import("./oidc.server")

    await Promise.all([fresh.beginLogin(null), fresh.beginLogin(null)])
    await fresh.beginLogin(null)

    expect(vi.mocked(freshOidc.discovery)).toHaveBeenCalledTimes(1)
  })
})

describe("completeLogin: the account name", () => {
  async function accountNameFor(claims: Record<string, unknown>): Promise<string> {
    const { cookie } = await beginLogin(null)
    vi.mocked(oidc.authorizationCodeGrant).mockResolvedValue(fakeTokens(claims as { sub: string }))
    const outcome = await completeLogin(requestWithCookie(
      cookie,
      `http://localhost:5173/auth/callback?code=abc&state=${flowField(cookie, "state")}`,
    ))
    if (!outcome.ok) throw new Error("the sign-in failed")
    return outcome.login.accountName
  }

  it.each([
    [{ sub: "s1", preferred_username: "  TS-Suecharo " }, "ts-suecharo"],
    [{ sub: "s1", preferred_username: "" }, ""],
    [{ sub: "s1", name: "Somebody" }, ""],
    [{ sub: "s1", preferred_username: 42 }, ""],
    [{ sub: "s1", preferred_username: null }, ""],
    [{ sub: "s1", preferred_username: ["a"] }, ""],
  ])("is preferred_username in lower case, or empty: %o", async (claims, expected) => {
    expect(await accountNameFor(claims)).toBe(expected)
  })
})

describe("discovery: plain http", () => {
  async function optionsFor(issuer: string): Promise<oidc.DiscoveryRequestOptions | undefined> {
    vi.stubEnv("ZUKE_AUTH_ISSUER_URL", issuer)
    vi.resetModules()
    const freshOidc = await import("openid-client")
    vi.mocked(freshOidc.discovery).mockReset()
    vi.mocked(freshOidc.discovery).mockResolvedValue(new freshOidc.Configuration(SERVER_METADATA, ENV.ZUKE_AUTH_CLIENT_ID))
    const fresh = await import("./oidc.server")
    await fresh.beginLogin(null)
    return vi.mocked(freshOidc.discovery).mock.calls[0]?.[4]
  }

  it("is allowed for an issuer that is configured as http", async () => {
    expect((await optionsFor("http://keycloak.localhost:8180/realms/zuke-dev"))?.execute).toHaveLength(1)
  })

  it("is not allowed for an https issuer", async () => {
    expect((await optionsFor("https://idp.example/realms/zuke"))?.execute).toBeUndefined()
  })
})

describe("endSessionUrl", () => {
  it("has the id token as id_token_hint and points back at this site's origin", async () => {
    const url = await endSessionUrl("the-id-token")

    expect(url).not.toBeNull()
    const parsed = new URL(url ?? "")
    expect(parsed.origin + parsed.pathname).toBe(
      `${ENV.ZUKE_AUTH_ISSUER_URL}/protocol/openid-connect/logout`,
    )
    expect(parsed.searchParams.get("id_token_hint")).toBe("the-id-token")
    expect(parsed.searchParams.get("post_logout_redirect_uri"))
      .toBe(`${ENV.ZUKE_PUBLIC_URL}/`)
  })

  it("is null when the realm does not advertise an end_session_endpoint", async () => {
    // Isolated from the module-level discovery cache the other cases share:
    // `configuration()` memoizes its result for the lifetime of the module, so
    // this case gets its own fresh module instance rather than a second
    // resolved value racing the first.
    vi.resetModules()
    const freshOidc = await import("openid-client")
    vi.mocked(freshOidc.discovery).mockResolvedValue(
      new freshOidc.Configuration({ issuer: ENV.ZUKE_AUTH_ISSUER_URL }, ENV.ZUKE_AUTH_CLIENT_ID),
    )
    const fresh = await import("./oidc.server")

    expect(await fresh.endSessionUrl("the-id-token")).toBeNull()
  })
})
