/**
 * What a response of the Zuke server may load: the Content-Security-Policy.
 *
 * **Script runs only from this origin, or with the nonce of the response that
 * it arrived in.** React Router hydrates a screen from inline script, so a
 * screen has inline script of its own. The nonce is made for one response and
 * is written on those elements alone: an inline script that got into a screen
 * another way has none, and does not run.
 *
 * **A stylesheet comes only from this origin, and there is no inline style.**
 * The screens are styled by classes of one stylesheet.
 *
 * **A form is sent only to this origin and to Keycloak.** Signing out is a
 * form of the Zuke server that is answered with a redirect to Keycloak, and a
 * browser holds the redirect of a form to the same rule as the form.
 *
 * Nothing else is loaded from another origin, nothing is framed, and **no
 * screen may be framed by another site**, so that an operation of an owner
 * cannot be clicked through a transparent frame.
 */

import { randomBytes } from "node:crypto"

/** 128 bits from the CSPRNG, which is what a nonce has to have to be unguessable. */
export function newNonce(): string {
  return randomBytes(16).toString("base64")
}

/**
 * The policy of one response. `nonce` is the one of the response, or null for
 * a response with no inline script: JSON, a redirect, a file. `issuerUrl` is
 * the address of the realm of Keycloak.
 */
export function contentSecurityPolicy(nonce: string | null, issuerUrl: string): string {
  return [
    "default-src 'self'",
    nonce === null ? "script-src 'self'" : `script-src 'self' 'nonce-${nonce}'`,
    "style-src 'self'",
    "img-src 'self'",
    "font-src 'self'",
    "connect-src 'self'",
    `form-action 'self' ${new URL(issuerUrl).origin}`,
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
  ].join("; ")
}
