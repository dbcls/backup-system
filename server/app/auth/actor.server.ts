/**
 * Who is making the request, and whether they are an administrator.
 *
 * Derived per request: the cookie names a session, the session names a `sub`,
 * and whether that `sub` administers the Zuke server is read from Postgres every
 * time. Nothing about authorisation is held in the cookie, so removing
 * somebody's access takes effect on their next request.
 *
 * A request with no cookie makes no database query.
 *
 * Deriving also gives the person's `sub` to the owner rows that wait under
 * their account name (`bindOwnerRows`), so somebody added as an owner sees the
 * service without signing in again.
 *
 * **One request derives it once.** The root's loader and the route's own guard
 * each ask, in parallel, and two reads of the same rows would also be two
 * updates of the session's last access. The root's middleware runs the rest of
 * the request inside `withinOneRequest`, and the first read is what the others
 * get. **A request that writes derives it every time**: its action may end a
 * session or remove an administrator, and the loaders that run after it in the
 * same request have to see that.
 */

import { AsyncLocalStorage } from "node:async_hooks"

import { redirect } from "react-router"

import { getDb } from "~/db/client.server"
import { bindOwnerRows } from "~/services/owners.server"

import { isAdmin, recordAdminSeen } from "./admins.server"
import { readSession, tokenFromRequest } from "./session.server"

export interface Actor {
  sessionId: string
  sub: string
  /** Empty when the realm gave none. */
  accountName: string
  name: string
  isAdmin: boolean
}

const oneRequest = new AsyncLocalStorage<{ actor?: Promise<Actor | null> }>()

/** Runs what one request does, so that the reads in it share the first derivation. */
export function withinOneRequest<T>(work: () => Promise<T>): Promise<T> {
  return oneRequest.run({}, work)
}

export function readActor(request: Request): Promise<Actor | null> {
  const held = request.method === "GET" || request.method === "HEAD" ? oneRequest.getStore() : undefined
  if (held === undefined) return deriveActor(request)
  held.actor ??= deriveActor(request)
  return held.actor
}

async function deriveActor(request: Request): Promise<Actor | null> {
  const token = tokenFromRequest(request)
  if (token === null) return null

  const db = getDb()
  const record = await readSession(db, token)
  if (record === null) return null

  await bindOwnerRows(db, { sub: record.sub, accountName: record.accountName })
  const admin = await isAdmin(db, record.sub)
  // As often as the session's own last access moves, and no more: the list of
  // administrators shows when each was last here, and who they are called now.
  if (admin && record.touched) await recordAdminSeen(db, record.sub, record)
  return {
    sessionId: record.id,
    sub: record.sub,
    accountName: record.accountName,
    name: record.name,
    isAdmin: admin,
  }
}

/**
 * The path and query to come back to. A client navigation asks for
 * `<path>.data`, and the request keeps that suffix and the `_routes` query that
 * can come with it; no page is served at such an address.
 */
function askedAddress(url: URL): string {
  const path = url.pathname.endsWith("/_.data")
    ? url.pathname.slice(0, -"_.data".length)
    : url.pathname.replace(/\.data$/, "")
  const query = new URLSearchParams(url.search)
  if (!query.has("_routes")) return `${path}${url.search}`
  query.delete("_routes")
  return query.size === 0 ? path : `${path}?${query.toString()}`
}

/** Sends an unauthenticated request to sign in and come back to where it was. */
export async function requireActor(request: Request): Promise<Actor> {
  const actor = await readActor(request)
  if (actor !== null) return actor

  const query = new URLSearchParams({ redirect: askedAddress(new URL(request.url)) })
  throw redirect(`/auth/login?${query.toString()}`)
}

/**
 * The guard of what only administrators may see or do. Signed in but not an
 * administrator is 403 rather than a redirect: signing in again would not
 * change the answer.
 */
export async function requireAdmin(request: Request): Promise<Actor> {
  const actor = await requireActor(request)
  if (!actor.isAdmin) {
    throw new Response(null, { status: 403, statusText: "Forbidden" })
  }
  return actor
}
