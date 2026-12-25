/**
 * The owners of a service, and how a person becomes one.
 *
 * An owner is added by the name of their DDBJ account. The row has no `sub`
 * until somebody with that account name is signed in; from then on only the
 * `sub` is compared, so a later rename of the account keeps them an owner.
 */

import { and, eq, isNull } from "drizzle-orm"

import type { Executor } from "~/db/client.server"
import { serviceOwner } from "~/db/schema"

import { normalizeAccountName } from "./names"

/**
 * Gives the `sub` to the owner rows that were made with only the account name
 * of the person who is signed in. Called for every request of a signed-in
 * person, so that somebody added as an owner sees the service without signing
 * in again. Nothing is written when no such row waits.
 */
export async function bindOwnerRows(db: Executor, person: { sub: string, accountName: string }): Promise<void> {
  const accountName = normalizeAccountName(person.accountName)
  if (accountName === "") return
  const waiting = await db
    .select({ id: serviceOwner.id })
    .from(serviceOwner)
    .where(and(eq(serviceOwner.accountName, accountName), isNull(serviceOwner.keycloakSub)))
    .limit(1)
  if (waiting.length === 0) return
  await db
    .update(serviceOwner)
    .set({ keycloakSub: person.sub })
    .where(and(eq(serviceOwner.accountName, accountName), isNull(serviceOwner.keycloakSub)))
}
