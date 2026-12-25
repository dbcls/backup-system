/**
 * The one check every write from a browser passes before a route sees it.
 *
 * The session cookie is `SameSite=Lax`, and Lax still sends it on a POST from
 * any subdomain of the same registrable domain, so without this a page on a
 * sibling subdomain could post to the Zuke server as whoever is signed in.
 *
 * **Same-origin is the bar, not same-site**, for that reason. A write is let
 * through when:
 *
 * - `Sec-Fetch-Site`, when the browser sends it, is `same-origin` or `none`
 *   (typed or bookmarked by the reader), and
 * - `Origin`, when sent, names this host. One naming `null` (a sandboxed or
 *   opaque document) or not a URL is refused.
 *
 * **A write with neither header is refused.** Every current browser sends
 * at least one of them on a non-GET request.
 *
 * The host is compared rather than the whole origin, because the scheme in
 * front of the application is the proxy's rather than the browser's.
 *
 * Paths under `/api/` are not held to this (`heldToSameOrigin`).
 */

const READS = new Set(["GET", "HEAD", "OPTIONS"])
const ALLOWED_FETCH_SITES = new Set(["same-origin", "none"])

/**
 * Whether a path is one that a browser with a session cookie writes to.
 * Requests under `/api/` come from the `zuke` command line tool, which
 * authenticates with a bearer token, has no cookie, and sends neither `Origin`
 * nor `Sec-Fetch-Site`. Nothing under `/api/` may read the session cookie.
 */
export function heldToSameOrigin(pathname: string): boolean {
  return !pathname.startsWith("/api/")
}

export function refusedAsCrossSite(request: Request): boolean {
  if (READS.has(request.method.toUpperCase())) return false
  return crossSite(request)
}

/** Whether a request, of any method, did not come from this origin by the rules above. */
export function crossSite(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site")
  if (site !== null && !ALLOWED_FETCH_SITES.has(site)) return true

  const origin = request.headers.get("origin")
  // A page cannot set `Sec-Fetch-Site` itself, so a browser indicating the request
  // is its own origin's is enough on its own.
  if (origin === null) return site === null
  if (origin === "null") return true
  try {
    return new URL(origin).host !== new URL(request.url).host
  } catch {
    return true
  }
}

/** The response to a refused write. It gives no reason. */
export function crossSiteRefusal(): Response {
  return new Response("Forbidden", { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } })
}
