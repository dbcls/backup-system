/**
 * Signing in against the DDBJ Keycloak.
 *
 * The client is public and uses PKCE. A confidential client is what the IETF
 * recommends for this shape of application, but nothing long-lived is kept here
 * for a secret to protect: the code is exchanged on the server, the claims are
 * read out of the ID token, and the tokens are then dropped. Only the ID token
 * survives, in the session row, because ending the session at Keycloak needs it
 * as `id_token_hint`.
 *
 * `state`, the PKCE verifier, the nonce and where to return to travel in a short
 * cookie rather than inside `state`, so `state` stays an opaque value and the
 * return address cannot be rewritten by whoever holds the callback URL.
 *
 * The address the token exchange claims to have been called at is built from the
 * configured redirect URI, not from `request.url`: behind the proxy the request
 * arrives at an internal address, and the exchange has to present the same
 * `redirect_uri` the authorization request did.
 */

import { parseCookie, stringifySetCookie } from "cookie"
import * as oidc from "openid-client"

import { cookiesAreSecure, loadConfig, redirectUriOf } from "~/config.server"
import { normalizeAccountName } from "~/services/names"

import { cookieName } from "./cookie"
import { safeRedirectPath } from "./redirect"

const FLOW_MINUTES = 10
const SCOPE = "openid profile"

export interface LoginStart {
  authorizationUrl: string
  cookie: string
}

export interface LoginResult {
  sub: string
  /** `preferred_username` in the form names are compared in, or empty when the realm gave none. */
  accountName: string
  name: string
  idToken: string
  redirectTo: string
}

/**
 * The two ways completing a login can fail are kept apart because they call for
 * opposite responses. `no-flow` means there is nothing to complete — a tab left
 * open, a callback address opened by hand, a flow another tab replaced by
 * starting its own — and starting again fixes it.
 * `rejected` means the exchange itself was refused, and starting again would
 * arrive here a second time, so it has to stop.
 */
export type LoginOutcome =
  | { ok: true, login: LoginResult }
  | { ok: false, reason: "no-flow" | "rejected" }

let discovered: Promise<oidc.Configuration> | undefined

/**
 * The realm's metadata, read once and kept. A failed read is not kept: Keycloak
 * may be unreachable for a while (a deploy, its maintenance), and keeping the
 * failure would refuse every sign-in until the process restarts. The next
 * sign-in reads it again.
 */
function configuration(): Promise<oidc.Configuration> {
  if (discovered !== undefined) return discovered
  const { auth } = loadConfig(process.env)
  const options: oidc.DiscoveryRequestOptions = {}
  if (auth.issuerUrl.startsWith("http://")) {
    // The Keycloak of the development environment has no TLS. The function is
    // marked deprecated only so that its use stands out.
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    options.execute = [oidc.allowInsecureRequests]
  }
  const reading = oidc.discovery(new URL(auth.issuerUrl), auth.clientId, undefined, undefined, options)
  discovered = reading
  reading.catch(() => {
    if (discovered === reading) discovered = undefined
  })
  return reading
}

export async function beginLogin(redirectTo: string | null): Promise<LoginStart> {
  const app = loadConfig(process.env)
  const config = await configuration()

  const state = oidc.randomState()
  const nonce = oidc.randomNonce()
  const verifier = oidc.randomPKCECodeVerifier()

  const authorizationUrl = oidc.buildAuthorizationUrl(config, {
    redirect_uri: redirectUriOf(app),
    scope: SCOPE,
    state,
    nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: "S256",
  })

  const flow = new URLSearchParams({
    state,
    nonce,
    verifier,
    redirect: safeRedirectPath(redirectTo),
  })

  return { authorizationUrl: authorizationUrl.href, cookie: flowCookie(flow.toString()) }
}

/**
 * What of a failed exchange goes into the log: the kind, the library's code and
 * the message, the OAuth error (`error`, `error_description`) and HTTP status
 * the token endpoint returned, and the kind, code and message of the
 * cause. The error object itself is not logged, since its response and request
 * may carry the code or a token.
 */
function failureOf(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { message: "not an Error" }
  const failure: Record<string, unknown> = { name: error.name, message: error.message }
  if ("code" in error) failure.code = error.code
  if ("error" in error && typeof error.error === "string") failure.error = error.error
  if ("error_description" in error && typeof error.error_description === "string") {
    failure.error_description = error.error_description
  }
  if ("status" in error && typeof error.status === "number") failure.status = error.status
  if (error.cause instanceof Error) {
    failure.cause = { name: error.cause.name, message: error.cause.message, ...("code" in error.cause ? { code: error.cause.code } : {}) }
  }
  return failure
}

export async function completeLogin(request: Request): Promise<LoginOutcome> {
  const flow = readFlow(request)
  if (flow === null) return { ok: false, reason: "no-flow" }
  // A state that is not the cookie's is of a flow another tab replaced by
  // starting its own; the code is not exchanged, and starting again fixes it.
  // A callback with no state is left to the exchange, which refuses it.
  const returned = new URL(request.url).searchParams.get("state")
  if (returned !== null && returned !== flow.state) return { ok: false, reason: "no-flow" }

  const currentUrl = new URL(redirectUriOf(loadConfig(process.env)))
  currentUrl.search = new URL(request.url).search

  let tokens: oidc.TokenEndpointResponse & oidc.TokenEndpointResponseHelpers
  try {
    tokens = await oidc.authorizationCodeGrant(await configuration(), currentUrl, {
      pkceCodeVerifier: flow.verifier,
      expectedState: flow.state,
      // Requiring the nonce also requires an ID token to be part of the response.
      expectedNonce: flow.nonce,
    })
  } catch (error) {
    console.error("the sign-in exchange failed", failureOf(error))
    return { ok: false, reason: "rejected" }
  }

  const claims = tokens.claims()
  if (claims === undefined || tokens.id_token === undefined) {
    console.error("the sign-in response had no ID token or no claims")
    return { ok: false, reason: "rejected" }
  }

  return {
    ok: true,
    login: {
      sub: claims.sub,
      accountName: typeof claims.preferred_username === "string"
        ? normalizeAccountName(claims.preferred_username)
        : "",
      name: displayName(claims),
      idToken: tokens.id_token,
      redirectTo: flow.redirectTo,
    },
  }
}

/**
 * Where to send the browser to end the session at Keycloak as well. Null when
 * the realm does not advertise the endpoint, in which case clearing the session
 * here is all that signing out can do.
 */
export async function endSessionUrl(idToken: string): Promise<string | null> {
  const { publicUrl } = loadConfig(process.env)
  const config = await configuration()
  if (config.serverMetadata().end_session_endpoint === undefined) return null

  return oidc.buildEndSessionUrl(config, {
    id_token_hint: idToken,
    post_logout_redirect_uri: `${publicUrl}/`,
  }).href
}

export function clearedFlowCookie(): string {
  return flowCookie("", 0)
}

/**
 * **The person's own name** (`name`) is what the screens show: people who read
 * it want to know who it was, and an account id (`preferred_username`) does not
 * tell them. The account id is used where the realm has no name, and the
 * subject where it has neither. None of them is an identity — that is `sub` —
 * so falling back loses nothing.
 */
function displayName(claims: { sub: string, preferred_username?: unknown, name?: unknown }): string {
  if (typeof claims.name === "string" && claims.name.trim() !== "") return claims.name.trim()
  if (typeof claims.preferred_username === "string" && claims.preferred_username !== "") {
    return claims.preferred_username
  }
  return claims.sub
}

interface LoginFlow {
  state: string
  nonce: string
  verifier: string
  redirectTo: string
}

function readFlow(request: Request): LoginFlow | null {
  const header = request.headers.get("cookie")
  if (header === null) return null

  const raw = parseCookie(header)[flowCookieName()]
  if (raw === undefined || raw === "") return null

  const params = new URLSearchParams(raw)
  const state = params.get("state")
  const nonce = params.get("nonce")
  const verifier = params.get("verifier")
  if (state === null || nonce === null || verifier === null) return null

  return { state, nonce, verifier, redirectTo: safeRedirectPath(params.get("redirect")) }
}

function flowCookieName(): string {
  return cookieName("login", cookiesAreSecure(loadConfig(process.env)))
}

/** `__Host-` in the name requires `Path=/` and no `Domain` (`auth/cookie.ts`). */
function flowCookie(value: string, maxAge = FLOW_MINUTES * 60): string {
  const secure = cookiesAreSecure(loadConfig(process.env))
  return stringifySetCookie({
    name: cookieName("login", secure),
    value,
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure,
    maxAge,
  })
}
