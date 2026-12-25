/**
 * Signed-in sessions.
 *
 * The cookie has one unguessable value and nothing else. Everything about
 * the session is a row, so signing out takes effect at once and no part of the
 * cookie can be read as a statement about what its holder may do.
 *
 * **The row stores a hash of the cookie value.** Reading this table is not the
 * same as being able to impersonate the people in it.
 *
 * Two limits apply: the session ends after `IDLE_DAYS` without use and after
 * `ABSOLUTE_DAYS` whatever happens. The cookie is given the absolute limit as
 * its lifetime and the idle limit is enforced here, so reading a page never has
 * to re-issue the cookie. `last_seen_at` is written at most once an hour, so
 * reading a page is not a write either.
 *
 * Every deadline is Postgres's `now()`. There is then one clock, and a session
 * cannot outlive its row because the two disagree.
 */

import { createHash, randomBytes } from "node:crypto"

import { parseCookie, stringifySetCookie } from "cookie"
import { and, desc, eq, gt, lt, or, sql } from "drizzle-orm"

import { cookieName } from "~/auth/cookie"
import { cookiesAreSecure, loadConfig } from "~/config.server"
import type { Executor } from "~/db/client.server"
import { session } from "~/db/schema"

const IDLE_DAYS = 7
const ABSOLUTE_DAYS = 30
const TOUCH_MINUTES = 60
const TOKEN_BYTES = 32

export interface SessionRecord {
  id: string
  sub: string
  /** Empty when the realm gave none. */
  accountName: string
  name: string
  /** Whether this read moved the last access forward, which it does at most once in `TOUCH_MINUTES`. */
  touched: boolean
}

/** 32 bytes from the CSPRNG. base64url so it needs no cookie escaping. */
export function newSessionToken(): string {
  return randomBytes(TOKEN_BYTES).toString("base64url")
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex")
}

const idleCutoff = sql`now() - make_interval(days => ${IDLE_DAYS})`

/** A session that neither limit has ended. */
const live = and(gt(session.expiresAt, sql`now()`), gt(session.lastSeenAt, idleCutoff))

export async function createSession(
  db: Executor,
  fields: { sub: string, accountName: string, name: string, idToken: string },
): Promise<string> {
  // Signing in is rare, which makes it the one place where clearing out dead
  // rows is both bounded in size and certain to happen.
  await deleteDeadSessions(db)

  const token = newSessionToken()
  await db.insert(session).values({
    tokenHash: hashSessionToken(token),
    keycloakSub: fields.sub,
    accountName: fields.accountName,
    displayName: fields.name,
    idToken: fields.idToken,
    expiresAt: sql`now() + make_interval(days => ${ABSOLUTE_DAYS})`,
  })
  return token
}

export async function readSession(db: Executor, token: string): Promise<SessionRecord | null> {
  const rows = await db
    .select({
      id: session.id,
      sub: session.keycloakSub,
      accountName: session.accountName,
      name: session.displayName,
      stale: sql<boolean>`${session.lastSeenAt} < now() - make_interval(mins => ${TOUCH_MINUTES})`,
    })
    .from(session)
    .where(and(eq(session.tokenHash, hashSessionToken(token)), live))

  const row = rows[0]
  if (row === undefined) return null

  if (row.stale) {
    await db.update(session).set({ lastSeenAt: sql`now()` }).where(eq(session.id, row.id))
  }
  return { id: row.id, sub: row.sub, accountName: row.accountName, name: row.name, touched: row.stale }
}

/**
 * Deletes the session and the person's others, and hands back this one's ID
 * token, which logout needs as a hint.
 *
 * **Every row of the person goes.** A sign-out that left another of their
 * sessions standing would leave it open for up to a week on a terminal somebody
 * believes they left.
 */
export async function endSession(db: Executor, token: string): Promise<string | null> {
  const [found] = await db
    .select({ sub: session.keycloakSub, idToken: session.idToken })
    .from(session)
    .where(eq(session.tokenHash, hashSessionToken(token)))
    .limit(1)
  if (found === undefined) return null
  await db.delete(session).where(eq(session.keycloakSub, found.sub))
  return found.idToken
}

/**
 * Who is signed in under an account name, one entry per `sub`, each with the
 * display name of the session used last. An account name can pass from one
 * account to another, so there can be more than one.
 */
export async function signedInAs(db: Executor, accountName: string): Promise<{ sub: string, name: string }[]> {
  return db
    .selectDistinctOn([session.keycloakSub], { sub: session.keycloakSub, name: session.displayName })
    .from(session)
    .where(and(eq(session.accountName, accountName), live))
    .orderBy(session.keycloakSub, desc(session.lastSeenAt))
}

async function deleteDeadSessions(db: Executor): Promise<void> {
  await db.delete(session).where(or(
    lt(session.expiresAt, sql`now()`),
    lt(session.lastSeenAt, idleCutoff),
  ))
}

export function sessionCookie(token: string): string {
  return stringifySetCookie({
    ...cookieAttributes(),
    value: token,
    maxAge: ABSOLUTE_DAYS * 24 * 60 * 60,
  })
}

export function clearedSessionCookie(): string {
  return stringifySetCookie({ ...cookieAttributes(), value: "", maxAge: 0 })
}

export function tokenFromRequest(request: Request): string | null {
  const header = request.headers.get("cookie")
  if (header === null) return null
  const value = parseCookie(header)[sessionCookieName()]
  return value === undefined || value === "" ? null : value
}

function sessionCookieName(): string {
  return cookieName("session", cookiesAreSecure(loadConfig(process.env)))
}

/** `__Host-` in the name requires `Path=/` and no `Domain` (`auth/cookie.ts`). */
function cookieAttributes() {
  const secure = cookiesAreSecure(loadConfig(process.env))
  return {
    name: cookieName("session", secure),
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    secure,
  }
}
