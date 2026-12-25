/**
 * Inviting an administrator by a link rather than by their `sub`.
 *
 * An administrator makes a link and hands it over; whoever signs in and opens
 * it becomes an administrator, with the `sub` and the names Keycloak gives. Nobody
 * copies a `sub` from one screen to another.
 *
 * Spent by the invitation screen's POST while signed in. The value is in
 * the link's fragment, which a browser sends in no request, so a link preview
 * in a chat and the access logs never see it (`invitation-link.ts`).
 * Somebody who is already an administrator does not spend it: it is still
 * there for the person it was made for.
 *
 * Removing an administrator deletes the invitations they made and nobody
 * has used (`removeAdmin`).
 *
 * **One use, seven days, stored as a hash.** The value is shown once, when it
 * is made, and cannot be read back — the same reasoning as the session's.
 */

import { and, desc, eq, gt, isNull, sql } from "drizzle-orm"

import type { Db, Executor } from "~/db/client.server"
import { adminInvitation, adminUser } from "~/db/schema"

import { grantAdmin } from "./admins.server"
import { hashSessionToken, newSessionToken } from "./session.server"

const INVITATION_DAYS = 7

/** Postgres refuses to compare a uuid column with any other text. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The value to put into the link. It is not kept, only its hash. */
export async function createInvitation(db: Executor, maker: { sub: string, name: string }): Promise<string> {
  const token = newSessionToken()
  await db.insert(adminInvitation).values({
    tokenHash: hashSessionToken(token),
    createdBySub: maker.sub,
    createdByName: maker.name,
    expiresAt: sql`now() + make_interval(days => ${INVITATION_DAYS})`,
  })
  return token
}

export interface OpenInvitation {
  id: string
  createdByName: string
  createdAt: Date
  expiresAt: Date
}

/** The invitations that can still be used, newest first. */
export async function openInvitations(db: Executor): Promise<OpenInvitation[]> {
  return db
    .select({
      id: adminInvitation.id,
      createdByName: adminInvitation.createdByName,
      createdAt: adminInvitation.createdAt,
      expiresAt: adminInvitation.expiresAt,
    })
    .from(adminInvitation)
    .where(and(isNull(adminInvitation.usedAt), gt(adminInvitation.expiresAt, sql`now()`)))
    .orderBy(desc(adminInvitation.createdAt))
}

/** False when there is no unused invitation by that id. */
export async function cancelInvitation(db: Executor, id: string): Promise<boolean> {
  if (!UUID.test(id)) return false
  const removed = await db
    .delete(adminInvitation)
    .where(and(eq(adminInvitation.id, id), isNull(adminInvitation.usedAt)))
    .returning({ id: adminInvitation.id })
  return removed.length > 0
}

export type InvitationOutcome = "granted" | "already" | "expired" | "used" | "unknown"

/**
 * Spending an invitation on the person signed in. The row is locked, so a link
 * opened twice at once makes one administrator and reports the other as used.
 *
 * The maker's row is locked first, in the order a removal takes the two
 * (`removeAdmin`), so an invitation opened while its maker is being removed
 * waits for the removal and is then refused.
 */
export async function acceptInvitation(
  db: Db,
  token: string,
  person: { sub: string, accountName: string, name: string },
): Promise<InvitationOutcome> {
  return db.transaction(async (tx) => {
    const [made] = await tx
      .select({ createdBySub: adminInvitation.createdBySub })
      .from(adminInvitation)
      .where(eq(adminInvitation.tokenHash, hashSessionToken(token)))
    if (made === undefined) return "unknown"
    const [maker] = await tx
      .select({ sub: adminUser.keycloakSub, accountName: adminUser.accountName, name: adminUser.displayName })
      .from(adminUser)
      .where(eq(adminUser.keycloakSub, made.createdBySub))
      .for("key share")

    const [invitation] = await tx
      .select({
        id: adminInvitation.id,
        used: sql<boolean>`${adminInvitation.usedAt} IS NOT NULL`,
        usedBySub: adminInvitation.usedBySub,
        expired: sql<boolean>`${adminInvitation.expiresAt} <= now()`,
      })
      .from(adminInvitation)
      .where(eq(adminInvitation.tokenHash, hashSessionToken(token)))
      .for("update")
    if (invitation === undefined) return "unknown"
    const [held] = await tx.select({ sub: adminUser.keycloakSub }).from(adminUser).where(eq(adminUser.keycloakSub, person.sub))
    // The page opened again by the person it made an administrator (a reload)
    // is the same answer as the first time, while they are one still.
    if (invitation.used) return invitation.usedBySub === person.sub && held !== undefined ? "granted" : "used"
    if (invitation.expired) return "expired"

    // An invitation made after its maker was removed (the removal's cleanup
    // had already run) is as unusable as an expired one.
    if (maker === undefined) return "expired"

    if (held !== undefined) return "already"

    // The record names the maker of the invitation: they decided the grant,
    // and not the person who followed the link.
    await grantAdmin(tx, maker, person, { invitation: invitation.id })
    await tx
      .update(adminInvitation)
      .set({ usedAt: sql`now()`, usedBySub: person.sub })
      .where(eq(adminInvitation.id, invitation.id))
    // They are here now, which is what the list's last-seen shows.
    await tx.update(adminUser).set({ lastSeenAt: sql`now()` }).where(eq(adminUser.keycloakSub, person.sub))
    return "granted"
  })
}
