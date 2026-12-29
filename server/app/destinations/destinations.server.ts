/**
 * The destinations that administrators register: reading them, and the
 * operations that change them.
 *
 * **Anybody who is signed in reads the destinations**: an owner chooses one
 * for a policy. **Only an administrator changes one.** The guard is in the
 * routes; the functions here take the actor only to record who did it.
 *
 * **Every change is recorded** (`events.server.ts`), in the transaction that
 * makes it. An operation that changes nothing records nothing.
 */

import { asc, eq, sql } from "drizzle-orm"

import type { Db, Executor } from "~/db/client.server"
import { destination, planPolicy, run } from "~/db/schema"
import { actorOf, type EventActor, recordEvent } from "~/events.server"

import { type DestinationChange, type DestinationInput, type DestinationPlace, type DestinationPrices, isDestinationName, RECORDED_COLUMNS, type RecordedColumn } from "./names"

export interface DestinationRecord {
  name: string
  label: string
  place: DestinationPlace
  capacityBytes: number | null
  prices: DestinationPrices
  description: string
  closedAt: Date | null
  createdAt: Date
  updatedAt: Date
}

type Row = typeof destination.$inferSelect

function recordOf(row: Row): DestinationRecord {
  // The checks of the table keep the columns of the type and of the price source filled.
  const place: DestinationPlace = row.type === "s3"
    ? { type: "s3", endpoint: row.endpoint ?? "", bucket: row.bucket ?? "", prefix: row.prefix, region: row.region, storageClass: row.storageClass }
    : row.type === "remote"
      ? { type: "remote", host: row.host ?? "", path: row.path ?? "" }
      : { type: "local", path: row.path ?? "" }
  const prices: DestinationPrices = row.priceSource === "aws"
    ? { source: "aws" }
    : { source: "manual", storageYenPerTibMonth: row.storageYenPerTibMonth ?? 0, restoreYenPerTib: row.restoreYenPerTib ?? 0 }
  return {
    name: row.name,
    label: row.label,
    place,
    capacityBytes: row.capacityBytes,
    prices,
    description: row.description,
    closedAt: row.closedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/** The columns that an input sets. A column that the type or the price source does not use is null. */
function columnsOf(input: Omit<DestinationInput, "name">) {
  const { place, prices } = input
  return {
    label: input.label,
    type: place.type,
    endpoint: place.type === "s3" ? place.endpoint : null,
    bucket: place.type === "s3" ? place.bucket : null,
    prefix: place.type === "s3" ? place.prefix : null,
    region: place.type === "s3" ? place.region : null,
    storageClass: place.type === "s3" ? place.storageClass : null,
    host: place.type === "remote" ? place.host : null,
    path: place.type === "s3" ? null : place.path,
    capacityBytes: input.capacityBytes,
    priceSource: prices.source,
    storageYenPerTibMonth: prices.source === "manual" ? prices.storageYenPerTibMonth : null,
    restoreYenPerTib: prices.source === "manual" ? prices.restoreYenPerTib : null,
    description: input.description,
  }
}

/** The destinations, the ones that can be chosen first, and each group by what the screens call them. */
export async function listDestinations(db: Executor): Promise<DestinationRecord[]> {
  const rows = await db.select().from(destination).orderBy(asc(destination.name))
  return rows.map(recordOf).sort((a, b) =>
    Number(a.closedAt !== null) - Number(b.closedAt !== null) || a.label.localeCompare(b.label, "ja") || (a.name < b.name ? -1 : 1))
}

/** The destination with the name, or null. The name can be any text of an address. */
export async function findDestination(db: Executor, name: string): Promise<DestinationRecord | null> {
  if (!isDestinationName(name)) return null
  const [row] = await db.select().from(destination).where(eq(destination.name, name))
  return row === undefined ? null : recordOf(row)
}

/** What the screens call each destination, by its name. A name that is not here is not registered. */
export async function destinationLabels(db: Executor): Promise<Map<string, string>> {
  const rows = await db.select({ name: destination.name, label: destination.label }).from(destination)
  return new Map(rows.map((row) => [row.name, row.label]))
}

/** Registers a destination. `taken` when the name is one that a destination has. */
export async function createDestination(db: Db, actor: EventActor, input: DestinationInput): Promise<"created" | "taken"> {
  return db.transaction(async (tx) => {
    const created = await tx
      .insert(destination)
      .values({ name: input.name, ...columnsOf(input) })
      .onConflictDoNothing({ target: destination.name })
      .returning({ name: destination.name })
    if (created.length === 0) return "taken"
    await recordEvent(tx, {
      actor: actorOf(actor),
      action: "register-destination",
      subjectType: "destination",
      subjectId: input.name,
      detail: { label: input.label, type: input.place.type },
    })
    return "created"
  })
}

/**
 * Changes a destination. The name and the type stay: the input has the type
 * that the destination has, and the caller sees to that.
 *
 * The record has the value before and after of each column that changed. Of
 * the description it says only that it changed: the text is long, and what it
 * says now is on the screen of the destination.
 */
export async function updateDestination(db: Db, actor: EventActor, input: DestinationInput): Promise<"updated" | "unchanged" | "absent"> {
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(destination).where(eq(destination.name, input.name)).for("update")
    if (before === undefined) return "absent"
    if (before.type !== input.place.type) throw new Error("the type of a destination does not change")
    const after = columnsOf(input)
    const changes: Partial<Record<RecordedColumn, DestinationChange>> = {}
    for (const column of RECORDED_COLUMNS) {
      if (before[column] !== after[column]) changes[column] = { before: before[column], after: after[column] }
    }
    const descriptionChanged = before.description !== after.description
    if (Object.keys(changes).length === 0 && !descriptionChanged) return "unchanged"
    await tx.update(destination).set({ ...after, updatedAt: sql`now()` }).where(eq(destination.name, input.name))
    await recordEvent(tx, {
      actor: actorOf(actor),
      action: "update-destination",
      subjectType: "destination",
      subjectId: input.name,
      detail: { label: after.label, changes, ...(descriptionChanged ? { descriptionChanged: true } : {}) },
    })
    return "updated"
  })
}

/**
 * Stops owners from choosing the destination for a policy, or lets them
 * choose it again. The runs that copy to it are not touched: the Zuke server
 * cannot stop what a host runs.
 */
export async function setDestinationClosed(db: Db, actor: EventActor, name: string, closed: boolean): Promise<"changed" | "already" | "absent"> {
  if (!isDestinationName(name)) return "absent"
  return db.transaction(async (tx) => {
    const [found] = await tx.select({ label: destination.label, closedAt: destination.closedAt }).from(destination).where(eq(destination.name, name)).for("update")
    if (found === undefined) return "absent"
    if ((found.closedAt !== null) === closed) return "already"
    await tx.update(destination).set({ closedAt: closed ? sql`now()` : null, updatedAt: sql`now()` }).where(eq(destination.name, name))
    await recordEvent(tx, {
      actor: actorOf(actor),
      action: closed ? "close-destination" : "reopen-destination",
      subjectType: "destination",
      subjectId: name,
      detail: { label: found.label },
    })
    return "changed"
  })
}

/** Whether a run names the destination. Such a destination may still hold data. */
export async function hasRuns(db: Executor, name: string): Promise<boolean> {
  const [found] = await db.select({ one: sql`1` }).from(run).where(eq(run.destination, name)).limit(1)
  return found !== undefined
}

/** Whether a policy of the plan of a service points to the destination. A configuration file could not be made for such a policy without it. */
export async function isPlanned(db: Executor, name: string): Promise<boolean> {
  const [found] = await db.select({ one: sql`1` }).from(planPolicy).where(eq(planPolicy.destination, name)).limit(1)
  return found !== undefined
}

/** Whether the destination is one that cannot be deleted: a run names it, or a plan points to it. */
export async function isInUse(db: Executor, name: string): Promise<boolean> {
  return await hasRuns(db, name) || await isPlanned(db, name)
}

/**
 * Deletes a destination that nothing uses: one registered by mistake.
 *
 * **Not one that a run names.** Its data may still be there, and the size it
 * uses is shown through its row.
 *
 * **Not one that a policy of a plan points to.** The owner chose it, and the
 * configuration file of the policy is made from its row.
 */
export async function deleteDestination(db: Db, actor: EventActor, name: string): Promise<"deleted" | "used" | "absent"> {
  if (!isDestinationName(name)) return "absent"
  return db.transaction(async (tx) => {
    const [found] = await tx.select({ label: destination.label, type: destination.type }).from(destination).where(eq(destination.name, name)).for("update")
    if (found === undefined) return "absent"
    if (await isInUse(tx, name)) return "used"
    await tx.delete(destination).where(eq(destination.name, name))
    await recordEvent(tx, {
      actor: actorOf(actor),
      action: "delete-destination",
      subjectType: "destination",
      subjectId: name,
      detail: { label: found.label, type: found.type },
    })
    return "deleted"
  })
}
