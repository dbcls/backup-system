import { index, pgTable, text } from "drizzle-orm/pg-core"

import { createdAt, instant, primaryId } from "./common"

/**
 * Who administers the Zuke server. This is not a Keycloak role: the realm
 * belongs to another organisation, so granting a role would be a request to
 * them, and a change of staff could not be handled the same day.
 *
 * The key is the Keycloak `sub`. The account name can change, and keying on it
 * would end the grant on a rename.
 */
export const adminUser = pgTable("admin_user", {
  id: primaryId(),
  keycloakSub: text().notNull().unique(),
  /** The name of the DDBJ account (`preferred_username`), as of the last time they were here. */
  accountName: text().notNull(),
  displayName: text().notNull(),
  createdAt: createdAt(),
  /**
   * When they last used the Zuke server, so that an account nobody uses any
   * more can be found. Null until they first sign in after the grant.
   */
  lastSeenAt: instant(),
})

/**
 * A link that makes whoever signs in through it an administrator.
 *
 * **The value of the link is stored as a hash**: being able to read this table
 * is not the same as being able to use an invitation in it.
 */
export const adminInvitation = pgTable("admin_invitation", {
  id: primaryId(),
  tokenHash: text().notNull().unique(),
  createdBySub: text().notNull(),
  createdByName: text().notNull(),
  createdAt: createdAt(),
  expiresAt: instant().notNull(),
  /** Set once, when somebody became an administrator through it. */
  usedAt: instant(),
  usedBySub: text(),
})

/**
 * One signed-in browser.
 *
 * The session is kept here and not in the cookie, and the cookie has nothing
 * but an unguessable value. Signing out deletes a row and takes effect at once,
 * and nothing in the cookie says what its holder may do: that is read from
 * `admin_user` and `service_owner` on every request.
 *
 * **The cookie value is stored as a hash.** Being able to read this table is
 * not the same as being able to impersonate the people in it.
 *
 * No access or refresh token is kept. The ID token is the exception, because
 * ending the session at Keycloak needs it as `id_token_hint`.
 *
 * The rows are disposable. Losing them signs everybody out and costs nothing
 * else.
 */
export const session = pgTable("session", {
  id: primaryId(),
  tokenHash: text().notNull().unique(),
  keycloakSub: text().notNull(),
  /** The name of the DDBJ account (`preferred_username`), in lower case. Empty when the realm gave none. */
  accountName: text().notNull(),
  displayName: text().notNull(),
  idToken: text().notNull(),
  /** Written at most once an hour, so reading a page is not a write. */
  lastSeenAt: instant().notNull().defaultNow(),
  /** The absolute limit, set when the session is created and never extended. */
  expiresAt: instant().notNull(),
}, (t) => [
  index().on(t.keycloakSub),
])
