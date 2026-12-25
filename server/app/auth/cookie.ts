/**
 * The names the signed-in session and the sign-in flow are kept under.
 *
 * Over https the names start with `__Host-`. A browser accepts a cookie of
 * such a name only with `Secure`, with `Path=/` and with no `Domain`, so another
 * host under the same registrable domain cannot set a cookie of the same name
 * for this host to read: a sibling subdomain that could would be able to hand a
 * reader its own session, and make an invitation link grant its own `sub`.
 * The prefix requires `Secure`, which a browser does not set over plain http,
 * so over http the names are the same without it.
 *
 * It is on its own so that code outside the application can read it without
 * loading the database and the configuration.
 */

const NAMES = { session: "zuke_session", login: "zuke_login" } as const

export type CookieKind = keyof typeof NAMES

/** `secure` is whether the cookie is set with `Secure` (`cookiesAreSecure`). */
export function cookieName(kind: CookieKind, secure: boolean): string {
  return secure ? `__Host-${NAMES[kind]}` : NAMES[kind]
}
