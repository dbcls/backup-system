/**
 * The services: who may see one, registering one, its token, its owners, and
 * the first configuration file.
 *
 * **Who may see a service is read from Postgres on every request.** An
 * administrator sees every service. Anybody else sees the services that have
 * an owner row with their `sub`. To somebody who may not see it, a service
 * does not exist: the answer is the same as for an id that nothing has, so the
 * ids of the services of other people cannot be found by trying them.
 *
 * **Only an owner changes a service.** An administrator who is not an owner
 * reads it and does not get its token.
 *
 * **A change of who sees a service or of what may send for it is recorded**
 * (`events.server.ts`), in the transaction that makes it: registering, adding
 * and removing an owner, a new token. So is ending a service and taking the
 * end back: an administrator removes the data of a service that ended. A new
 * name and new links change none of these, and are not recorded.
 */

import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm"

import { newServiceToken } from "~/api/token.server"
import type { Actor } from "~/auth/actor.server"
import type { Db, Executor } from "~/db/client.server"
import { run, scan, scanDirectory, service, serviceOwner } from "~/db/schema"
import { actorOf, type EventActor, recordEvent } from "~/events.server"

import { type Link, shownLinks } from "./links"
import { cleanAccountName } from "./names"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Person = Pick<Actor, "sub" | "accountName" | "isAdmin">

export interface OwnerRecord {
  id: string
  accountName: string
  /** False until somebody with the account name was signed in. */
  signedIn: boolean
}

export interface ServiceRecord {
  id: string
  label: string
  backup: boolean
  endedAt: Date | null
  createdAt: Date
  owners: OwnerRecord[]
  /** Whether the person who asked is an owner. Only an owner changes the service and gets its token. */
  mine: boolean
}

function ownersOf(rows: { serviceId: string, id: string, accountName: string, keycloakSub: string | null }[]): Map<string, { owners: OwnerRecord[], subs: Set<string> }> {
  const byService = new Map<string, { owners: OwnerRecord[], subs: Set<string> }>()
  for (const row of rows) {
    const held = byService.get(row.serviceId) ?? { owners: [], subs: new Set<string>() }
    held.owners.push({ id: row.id, accountName: row.accountName, signedIn: row.keycloakSub !== null })
    if (row.keycloakSub !== null) held.subs.add(row.keycloakSub)
    byService.set(row.serviceId, held)
  }
  return byService
}

/** The services that the person may see, newest first. */
export async function listServices(db: Executor, person: Person): Promise<ServiceRecord[]> {
  const visible = person.isAdmin
    ? undefined
    : inArray(service.id, db.select({ id: serviceOwner.serviceId }).from(serviceOwner).where(eq(serviceOwner.keycloakSub, person.sub)))
  const services = await db
    .select({ id: service.id, label: service.label, backup: service.backup, endedAt: service.endedAt, createdAt: service.createdAt })
    .from(service)
    .where(visible)
    .orderBy(desc(service.createdAt), desc(service.id))
  if (services.length === 0) return []

  const owners = ownersOf(await db
    .select({ serviceId: serviceOwner.serviceId, id: serviceOwner.id, accountName: serviceOwner.accountName, keycloakSub: serviceOwner.keycloakSub })
    .from(serviceOwner)
    .where(inArray(serviceOwner.serviceId, services.map((one) => one.id)))
    .orderBy(asc(serviceOwner.createdAt), asc(serviceOwner.id)))
  return services.map((one) => ({
    ...one,
    owners: owners.get(one.id)?.owners ?? [],
    mine: owners.get(one.id)?.subs.has(person.sub) ?? false,
  }))
}

/** The service, or null when it does not exist or the person may not see it. */
export async function findService(db: Executor, person: Person, id: string): Promise<ServiceRecord | null> {
  if (!UUID.test(id)) return null
  const [found] = await db
    .select({ id: service.id, label: service.label, backup: service.backup, endedAt: service.endedAt, createdAt: service.createdAt })
    .from(service)
    .where(eq(service.id, id.toLowerCase()))
  if (found === undefined) return null

  const owners = ownersOf(await db
    .select({ serviceId: serviceOwner.serviceId, id: serviceOwner.id, accountName: serviceOwner.accountName, keycloakSub: serviceOwner.keycloakSub })
    .from(serviceOwner)
    .where(eq(serviceOwner.serviceId, found.id))
    .orderBy(asc(serviceOwner.createdAt), asc(serviceOwner.id))).get(found.id)
  const mine = owners?.subs.has(person.sub) ?? false
  if (!mine && !person.isAdmin) return null
  return { ...found, owners: owners?.owners ?? [], mine }
}

/** What a record says a service was called when the operation was done. */
interface ServiceName {
  id: string
  label: string
}

/**
 * Registers a service, with the person who registers it as its first owner.
 * The id and the token are made here and nowhere else.
 */
export async function createService(
  db: Db,
  person: EventActor,
  input: { label: string, backup: boolean },
): Promise<string> {
  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(service)
      .values({ label: input.label, backup: input.backup, token: newServiceToken() })
      .returning({ id: service.id })
    if (created === undefined) throw new Error("the service was not created")
    // The realm gives every account a name. Should one have none, the `sub`
    // stands in for it, so that the row is still one that a person can read.
    const accountName = cleanAccountName(person.accountName) ?? person.sub
    await tx.insert(serviceOwner).values({ serviceId: created.id, accountName, keycloakSub: person.sub })
    await recordEvent(tx, {
      actor: actorOf(person),
      action: "register-service",
      subjectType: "service",
      subjectId: created.id,
      detail: { label: input.label, backup: input.backup },
    })
    return created.id
  })
}

/**
 * Gives the service another name. The id stays, and so does everything that
 * is told by the id: the configuration files on the hosts and the place of
 * the service at every destination.
 */
export async function renameService(db: Executor, serviceId: string, label: string): Promise<void> {
  await db.update(service).set({ label }).where(eq(service.id, serviceId))
}

/** The links of a service, in the order that an owner put them in. */
export async function linksOf(db: Executor, serviceId: string): Promise<Link[]> {
  const [found] = await db.select({ links: service.links }).from(service).where(eq(service.id, serviceId))
  return shownLinks(found?.links)
}

/** Replaces the links of a service with `links`, which a form sent and `cleanLinks` checked. */
export async function saveLinks(db: Executor, serviceId: string, links: Link[]): Promise<void> {
  await db.update(service).set({ links }).where(eq(service.id, serviceId))
}

/**
 * Ends a service: its state is "ended" from now on, whatever its hosts send.
 * Nothing of it is removed, and its token goes on working: the Zuke server
 * cannot stop a host, and a result that is refused would hide that the data
 * at the destination still grows. False when the service had ended already.
 */
export async function endService(db: Db, actor: EventActor, one: ServiceName): Promise<boolean> {
  return db.transaction(async (tx) => {
    const ended = await tx
      .update(service)
      .set({ endedAt: sql`now()` })
      .where(and(eq(service.id, one.id), isNull(service.endedAt)))
      .returning({ id: service.id })
    if (ended.length === 0) return false
    await recordEvent(tx, { actor: actorOf(actor), action: "end-service", subjectType: "service", subjectId: one.id, detail: { label: one.label } })
    return true
  })
}

/**
 * Takes the end of a service back: its state is decided from its runs again.
 * False when the service had not ended.
 */
export async function reopenService(db: Db, actor: EventActor, one: ServiceName): Promise<boolean> {
  return db.transaction(async (tx) => {
    // The row is locked first, so that the record says the time of the end that is taken back.
    const [held] = await tx.select({ endedAt: service.endedAt }).from(service).where(eq(service.id, one.id)).for("update")
    if (held === undefined || held.endedAt === null) return false
    await tx.update(service).set({ endedAt: null }).where(eq(service.id, one.id))
    await recordEvent(tx, {
      actor: actorOf(actor),
      action: "reopen-service",
      subjectType: "service",
      subjectId: one.id,
      detail: { label: one.label, endedAt: held.endedAt.toISOString() },
    })
    return true
  })
}

/** The newest run that arrived after its service ended. */
export interface LateRun {
  host: string
  /** When the run started, by the clock of the host. */
  startedAt: Date
}

/**
 * The newest run of a service whose first request arrived after the service
 * ended, or null. A host whose crontab still has the line goes on sending.
 * The times that are compared are both by the clock of the Zuke server. A
 * run that was going on when the service ended is not one of them. Nothing
 * says whether the line is still there: the run stays the newest for ever.
 */
export async function lateRunOf(db: Executor, serviceId: string): Promise<LateRun | null> {
  const [found] = await db
    .select({ host: run.host, startedAt: run.startedAt })
    .from(run)
    .innerJoin(service, eq(service.id, run.serviceId))
    .where(and(eq(run.serviceId, serviceId), isNotNull(service.endedAt), gt(run.receivedAt, service.endedAt)))
    .orderBy(desc(run.receivedAt), desc(run.id))
    .limit(1)
  return found ?? null
}

/** The services among `serviceIds` that ended and sent a run after it that copies to the destination of the name. */
export async function lateServicesAt(db: Executor, destinationName: string, serviceIds: string[]): Promise<Set<string>> {
  if (serviceIds.length === 0) return new Set()
  const rows = await db
    .selectDistinct({ id: run.serviceId })
    .from(run)
    .innerJoin(service, eq(service.id, run.serviceId))
    .where(and(inArray(run.serviceId, serviceIds), eq(run.destination, destinationName), isNotNull(service.endedAt), gt(run.receivedAt, service.endedAt)))
  return new Set(rows.map((row) => row.id))
}

/** The token of a service, for an owner to put on a host. */
export async function tokenOf(db: Executor, serviceId: string): Promise<string> {
  const [found] = await db.select({ token: service.token }).from(service).where(eq(service.id, serviceId))
  if (found === undefined) throw new Error("the service has no row")
  return found.token
}

/**
 * Gives the service a new token. The one before stops working at once, and
 * every configuration file that has it has to be replaced. The record says
 * that it happened, and has neither token.
 */
export async function reissueToken(db: Db, actor: EventActor, one: ServiceName): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.update(service).set({ token: newServiceToken() }).where(eq(service.id, one.id))
    await recordEvent(tx, {
      actor: actorOf(actor),
      action: "reissue-token",
      subjectType: "service",
      subjectId: one.id,
      detail: { label: one.label },
    })
  })
}

export type OwnerOutcome = "added" | "already" | "removed" | "absent" | "last"

/**
 * Adds an owner by the name of their DDBJ account. The row has no `sub` until
 * they are signed in (`bindOwnerRows`).
 */
export async function addOwner(db: Db, actor: EventActor, one: ServiceName, accountName: string): Promise<OwnerOutcome> {
  return db.transaction(async (tx) => {
    const added = await tx
      .insert(serviceOwner)
      .values({ serviceId: one.id, accountName })
      .onConflictDoNothing({ target: [serviceOwner.serviceId, serviceOwner.accountName] })
      .returning({ id: serviceOwner.id })
    if (added.length === 0) return "already"
    await recordEvent(tx, {
      actor: actorOf(actor),
      action: "add-owner",
      subjectType: "service",
      subjectId: one.id,
      detail: { label: one.label, accountName },
    })
    return "added"
  })
}

/**
 * Removes an owner.
 *
 * **Not the last one who was signed in.** Only an owner changes a service, so
 * a service with no owner who can sign in could be changed by nobody. A row
 * that still waits for its person does not count: nobody may ever sign in
 * under that name.
 */
export async function removeOwner(db: Db, actor: EventActor, one: ServiceName, ownerId: string): Promise<OwnerOutcome> {
  if (!UUID.test(ownerId)) return "absent"
  return db.transaction(async (tx) => {
    // Every owner row of the service is locked, so two owners removing each
    // other at the same moment cannot both still see the other one there.
    const owners = await tx
      .select({ id: serviceOwner.id, accountName: serviceOwner.accountName, keycloakSub: serviceOwner.keycloakSub })
      .from(serviceOwner)
      .where(eq(serviceOwner.serviceId, one.id))
      .for("update")
    const target = owners.find((owner) => owner.id === ownerId.toLowerCase())
    if (target === undefined) return "absent"
    const others = owners.filter((owner) => owner.id !== target.id && owner.keycloakSub !== null)
    if (target.keycloakSub !== null && others.length === 0) return "last"
    await tx.delete(serviceOwner).where(and(eq(serviceOwner.serviceId, one.id), eq(serviceOwner.id, target.id)))
    await recordEvent(tx, {
      actor: actorOf(actor),
      action: "remove-owner",
      subjectType: "service",
      subjectId: one.id,
      detail: { label: one.label, accountName: target.accountName },
    })
    return "removed"
  })
}

/**
 * The first configuration file of a service (`docs/config.md`): what `zuke
 * scan` needs to send its result, and nothing about what to copy yet.
 */
export function firstConfig(publicUrl: string, one: { id: string, label: string }, token: string): string {
  return JSON.stringify({ service: { id: one.id, label: one.label }, server: { url: publicUrl, token } }, null, 2) + "\n"
}

export interface ScanSummary {
  id: string
  host: string
  root: string
  scannedAt: Date
  depth: number | null
  directories: number
  files: number
  size: number
  unreadable: number
}

/** The scan results of a service, with the numbers of each scanned directory as a whole. */
export async function scansOf(db: Executor, serviceId: string): Promise<ScanSummary[]> {
  return db
    .select({
      id: scan.id,
      host: scan.host,
      root: scan.root,
      scannedAt: scan.scannedAt,
      depth: scan.depth,
      directories: scan.directories,
      files: scanDirectory.files,
      size: scanDirectory.size,
      unreadable: scanDirectory.unreadable,
    })
    .from(scan)
    // The line of the scanned directory itself: the only one with nothing above it.
    .innerJoin(scanDirectory, and(eq(scanDirectory.scanId, scan.id), sql`${scanDirectory.parent} is null`))
    .where(eq(scan.serviceId, serviceId))
    .orderBy(asc(scan.host), asc(scan.root))
}
