/**
 * The people of the end-to-end tests, and a browser that is signed in as one
 * of them.
 *
 * A test does not sign in at Keycloak: it writes the row of a session itself
 * and gives the browser the cookie. Signing in is what the `live` tests of
 * vitest cover. Everybody here has a `sub` that starts with `e2e-`, and
 * `removeEverythingOfTheTests` takes away what they made. A destination of the
 * tests has a name that starts with `e2e-`, and a notification target of the
 * tests has a label that starts with `e2e`.
 */

import type { BrowserContext } from "@playwright/test"
import { inArray, like, or } from "drizzle-orm"

import { grantAdmin } from "~/auth/admins.server"
import { cookieName } from "~/auth/cookie"
import { createSession } from "~/auth/session.server"
import { cookiesAreSecure, loadConfig } from "~/config.server"
import { closePool, getDb, getOwnerDb } from "~/db/client.server"
import { adminInvitation, adminUser, destination, event, notificationTarget, service, serviceOwner, session } from "~/db/schema"
import { COMMAND_LINE_ACTOR } from "~/events.server"

export interface Person {
  sub: string
  accountName: string
  name: string
}

export const OWNER_A: Person = { sub: "e2e-owner-a", accountName: "e2e-owner-a", name: "E2E Owner A" }
export const OWNER_B: Person = { sub: "e2e-owner-b", accountName: "e2e-owner-b", name: "E2E Owner B" }
export const ADMIN: Person = { sub: "e2e-admin", accountName: "e2e-admin", name: "E2E Admin" }

/** Gives the browser a session of the person, as signing in would. */
export async function signIn(context: BrowserContext, person: Person, baseURL: string): Promise<void> {
  const token = await createSession(getDb(), { ...person, idToken: "not a token of Keycloak" })
  const secure = cookiesAreSecure(loadConfig(process.env))
  await context.addCookies([{ name: cookieName("session", secure), value: token, url: baseURL, httpOnly: true, sameSite: "Lax" }])
}

export async function makeAdmin(person: Person): Promise<void> {
  await grantAdmin(getDb(), COMMAND_LINE_ACTOR, person)
}

/** Takes away the sessions, the administrators, the invitations, the services, the destinations, the notification targets and the records of the tests. */
export async function removeEverythingOfTheTests(): Promise<void> {
  const db = getDb()
  const mine = "e2e-%"
  const services = db.select({ id: serviceOwner.serviceId }).from(serviceOwner).where(like(serviceOwner.keycloakSub, mine))
  await db.delete(service).where(inArray(service.id, services))
  await db.delete(destination).where(like(destination.name, mine))
  await db.delete(notificationTarget).where(like(notificationTarget.label, "e2e%"))
  await db.delete(adminInvitation).where(or(like(adminInvitation.createdBySub, mine), like(adminInvitation.usedBySub, mine)))
  await db.delete(adminUser).where(like(adminUser.keycloakSub, mine))
  await db.delete(session).where(like(session.keycloakSub, mine))
  // The records of what the people of the tests did, and of what was done to
  // them. Only the owner of the schema can remove a record.
  await getOwnerDb().delete(event).where(or(like(event.actorSub, mine), like(event.subjectId, mine)))
}

export async function closeDatabase(): Promise<void> {
  await closePool()
}
