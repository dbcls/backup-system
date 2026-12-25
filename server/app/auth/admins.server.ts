/**
 * Who administers the Zuke server.
 *
 * The state is stored in Postgres rather than in a Keycloak role, because the realm
 * belongs to another organisation and a change of staff would otherwise be a
 * request to them. It is read on every request that needs it; nothing about it
 * is cached in a cookie.
 *
 * Granting and revoking are also reachable from the command line, which is what
 * makes the first administrator possible at all.
 */

import { and, asc, eq, isNull, sql } from "drizzle-orm"

import type { Db, Executor } from "~/db/client.server"
import { adminInvitation, adminUser } from "~/db/schema"
import { actorOf, COMMAND_LINE_ACTOR, type EventActor, recordEvent } from "~/events.server"
import { normalizeAccountName } from "~/services/names"

import { signedInAs } from "./session.server"

export interface AdminRecord {
  sub: string
  accountName: string
  name: string
  since: Date
  /** When they last used the Zuke server; null until they sign in after being granted. */
  lastSeen: Date | null
}

export async function isAdmin(db: Executor, sub: string): Promise<boolean> {
  const rows = await db
    .select({ sub: adminUser.keycloakSub })
    .from(adminUser)
    .where(eq(adminUser.keycloakSub, sub))
  return rows.length > 0
}

export async function listAdmins(db: Executor): Promise<AdminRecord[]> {
  return db
    .select({
      sub: adminUser.keycloakSub,
      accountName: adminUser.accountName,
      name: adminUser.displayName,
      since: adminUser.createdAt,
      lastSeen: adminUser.lastSeenAt,
    })
    .from(adminUser)
    .orderBy(asc(adminUser.createdAt))
}

/**
 * Makes the subject an administrator and records who decided it, in one
 * transaction. False when the subject was already an administrator; nothing
 * changes and nothing is recorded then.
 *
 * `detail` is what else the record says: the invitation that the grant came
 * through, for one.
 */
export async function grantAdmin(
  db: Executor,
  actor: EventActor,
  subject: { sub: string, accountName: string, name: string },
  detail: Record<string, unknown> = {},
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(adminUser)
      .values({ keycloakSub: subject.sub, accountName: subject.accountName, displayName: subject.name })
      .onConflictDoNothing({ target: adminUser.keycloakSub })
      .returning({ sub: adminUser.keycloakSub })
    if (inserted.length === 0) return false
    await recordEvent(tx, {
      actor,
      action: "grant-admin",
      subjectType: "admin",
      subjectId: subject.sub,
      detail: { accountName: subject.accountName, name: subject.name, ...detail },
    })
    return true
  })
}

/** False when the subject was not an administrator; nothing changes then. */
export async function revokeAdmin(db: Db, actor: EventActor, sub: string): Promise<boolean> {
  return db.transaction((tx) => removeAdmin(tx, actor, sub))
}

/**
 * The removal itself, inside a transaction that the caller holds, with its
 * record.
 *
 * The invitations the removed administrator made and nobody has used are
 * deleted with them. An invitation grants what its maker could grant, and
 * somebody removed could otherwise keep a link and use it to come back.
 */
async function removeAdmin(tx: Executor, actor: EventActor, sub: string): Promise<boolean> {
  const [removed] = await tx
    .delete(adminUser)
    .where(eq(adminUser.keycloakSub, sub))
    .returning({ accountName: adminUser.accountName, name: adminUser.displayName })

  if (removed === undefined) return false

  await tx
    .delete(adminInvitation)
    .where(and(eq(adminInvitation.createdBySub, sub), isNull(adminInvitation.usedAt)))
  await recordEvent(tx, {
    actor,
    action: "revoke-admin",
    subjectType: "admin",
    subjectId: sub,
    detail: { accountName: removed.accountName, name: removed.name },
  })
  return true
}

/**
 * Taking an administrator away from the screen.
 *
 * **Not yourself, and not the last one.** Taking yourself away ends what you
 * can do on the screen you pressed it on, and taking the last one away leaves
 * nobody who can grant anybody from the screen again. Both stay possible from
 * the command line (`revokeAdmin`), which answers to the database's credentials
 * rather than to a session.
 */
export async function revokeAdminOnScreen(
  db: Db,
  actor: EventActor,
  sub: string,
): Promise<"revoked" | "absent" | "self" | "last"> {
  if (sub === actor.sub) return "self"
  return db.transaction(async (tx) => {
    // Every row is locked, so two administrators taking each other away at the
    // same moment cannot both still see the other one there.
    const held = await tx.select({ sub: adminUser.keycloakSub }).from(adminUser).for("update")
    if (!held.some((row) => row.sub === sub)) return "absent"
    if (held.length <= 1) return "last"
    await removeAdmin(tx, actorOf(actor), sub)
    return "revoked"
  })
}

/**
 * What a sign-in, or a session in use, tells the list of administrators: the
 * names Keycloak gave at sign-in, and that they are here now.
 *
 * The names are shown, never used to identify anybody, so following a rename
 * costs nothing and leaving it behind would put an old name in front of whoever
 * manages access. The time is how an account nobody uses any more is found.
 * Somebody who is not an administrator changes nothing.
 */
export async function recordAdminSeen(
  db: Executor,
  sub: string,
  names: { accountName: string, name: string },
): Promise<void> {
  await db
    .update(adminUser)
    .set({ accountName: names.accountName, displayName: names.name, lastSeenAt: sql`now()` })
    .where(eq(adminUser.keycloakSub, sub))
}

export type GrantByNameOutcome =
  | { outcome: "granted", sub: string }
  | { outcome: "already", sub: string }
  /** Nobody is signed in under the name, so there is no `sub` to grant. */
  | { outcome: "not-signed-in" }
  /** Sessions of more than one account have the name. */
  | { outcome: "ambiguous", subs: string[] }

/**
 * The grant of the command line, which is given an account name. The `sub`
 * comes from a session of the person, so they have to be signed in.
 */
export async function grantAdminByAccountName(db: Executor, typed: string): Promise<GrantByNameOutcome> {
  const accountName = normalizeAccountName(typed)
  // Empty is what a session has when the realm gave no name, and names nobody.
  if (accountName === "") return { outcome: "not-signed-in" }
  const people = await signedInAs(db, accountName)
  const [person] = people
  if (person === undefined) return { outcome: "not-signed-in" }
  if (people.length > 1) return { outcome: "ambiguous", subs: people.map((one) => one.sub) }
  const granted = await grantAdmin(db, COMMAND_LINE_ACTOR, { sub: person.sub, accountName, name: person.name })
  return { outcome: granted ? "granted" : "already", sub: person.sub }
}

/**
 * Removes every administrator listed under an account name, and responds with
 * their `sub`s. More than one has the name when it passed from one account to
 * another, and the command line has no other way to name them.
 */
export async function revokeAdminByAccountName(db: Db, typed: string): Promise<string[]> {
  const accountName = normalizeAccountName(typed)
  if (accountName === "") return []
  return db.transaction(async (tx) => {
    const found = await tx
      .select({ sub: adminUser.keycloakSub })
      .from(adminUser)
      .where(eq(adminUser.accountName, accountName))
      .for("update")
    for (const row of found) await removeAdmin(tx, COMMAND_LINE_ACTOR, row.sub)
    return found.map((row) => row.sub)
  })
}
