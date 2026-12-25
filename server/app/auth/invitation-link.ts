/**
 * What the invitation screen does with the value of an invitation link.
 *
 * The value is in the fragment (`/admins/invite#<value>`). A browser never
 * sends the fragment, so the value is in no request line, no access log and no
 * `Referer`, and a link preview that reads the address gets nothing it can
 * spend. The screen's script reads it and sends it in the body of a POST.
 *
 * The fragment does not survive signing in. The login cookie keeps the path
 * to return to, and Keycloak's login form drops the fragment, so the screen keeps
 * the value in `sessionStorage` before it sends the reader to sign in and puts it
 * back into the address when they return. `sessionStorage` belongs to the tab,
 * and a tab that signs in keeps it across the round trip.
 */

/** The `sessionStorage` key the value waits under while the reader signs in. */
export const KEPT_INVITATION = "zuke.invitation"

/** The path of the link for a value, to be put after the public address. */
export function invitationPath(token: string): string {
  return `/admins/invite#${token}`
}

/** 32 bytes in base64url, as `newSessionToken` makes it. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/

/** The value in a fragment (`#…` or without the `#`), or null when it is not one. */
export function invitationTokenOf(fragment: string): string | null {
  const value = fragment.startsWith("#") ? fragment.slice(1) : fragment
  return TOKEN.test(value) ? value : null
}

export type InvitationStep =
/** Keep `keep` and go to sign in. */
  | { step: "sign-in", keep: string }
  /** Send `token`. `restore` is whether to put it back into the address first. */
  | { step: "accept", token: string, restore: boolean }
  /** There is no value to send. */
  | { step: "none" }

/**
 * What to do on opening the screen, from whether the reader is signed in, the
 * value in the address and the value kept before signing in. The address wins
 * over what was kept: a link opened later in the same tab is the one meant.
 *
 * Signing in is started only from a value in the address. A reader who comes
 * back still not signed in (a browser that refuses the session cookie) has no
 * value in the address any more, so the screen does not send them round again.
 */
export function invitationStep(signedIn: boolean, fragment: string, kept: string | null): InvitationStep {
  const inAddress = invitationTokenOf(fragment)
  if (!signedIn) return inAddress === null ? { step: "none" } : { step: "sign-in", keep: inAddress }
  if (inAddress !== null) return { step: "accept", token: inAddress, restore: false }
  const waiting = kept === null ? null : invitationTokenOf(kept)
  return waiting === null ? { step: "none" } : { step: "accept", token: waiting, restore: true }
}
