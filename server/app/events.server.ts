/**
 * Writing and reading the record of the operations.
 *
 * Every operation that is recorded goes through `recordEvent`, inside the
 * transaction that made the change, so a record and the state that it
 * describes cannot come apart. An operation that changed nothing records
 * nothing.
 *
 * The record cannot be corrected: the role that the Zuke server connects as
 * has INSERT and SELECT on it and nothing else (`db/grants.server.ts`).
 */

import { count, desc, inArray, sql } from "drizzle-orm"

import type { Executor } from "~/db/client.server"
import { event, type EventAction, type EventSubjectType } from "~/db/schema"

export interface EventActor {
  sub: string
  accountName: string
  name: string
}

/** What a record keeps of the person who is signed in: the `sub` and the two names, and nothing else. */
export function actorOf(person: EventActor): EventActor {
  return { sub: person.sub, accountName: person.accountName, name: person.name }
}

/**
 * The actor of the operations that no signed-in person did: the ones of the
 * command line, which whoever has the credentials of the database runs. It is
 * a reserved value and not a `sub`, so reading the record never takes it for
 * the account of somebody.
 */
export const COMMAND_LINE_ACTOR: EventActor = { sub: "command-line", accountName: "", name: "command line" }

export interface EventEntry {
  actor: EventActor
  action: EventAction
  subjectType: EventSubjectType
  subjectId: string
  /** The name of the subject at the time, and what else the operation was about. Never a token. */
  detail: Record<string, unknown>
}

/**
 * Adds a record. The time is when the record is written, and not when its
 * transaction began, so the records of two operations are in the order in
 * which the operations took their rows.
 */
export async function recordEvent(executor: Executor, entry: EventEntry): Promise<void> {
  await executor.insert(event).values({
    occurredAt: sql`clock_timestamp()`,
    actorSub: entry.actor.sub,
    actorAccountName: entry.actor.accountName,
    actorName: entry.actor.name,
    action: entry.action,
    subjectType: entry.subjectType,
    subjectId: entry.subjectId,
    detail: entry.detail,
  })
}

export interface EventRecord {
  id: string
  occurredAt: Date
  actorSub: string
  actorAccountName: string
  actorName: string
  action: EventAction
  subjectType: EventSubjectType
  subjectId: string
  detail: Record<string, unknown>
}

/** The records of the operations of the given kinds, or of every kind, the newest first, from the given position. */
export async function listEvents(db: Executor, page: { offset: number, limit: number }, actions: EventAction[] = []): Promise<EventRecord[]> {
  return db
    .select()
    .from(event)
    .where(actions.length === 0 ? undefined : inArray(event.action, actions))
    .orderBy(desc(event.occurredAt), desc(event.id))
    .limit(page.limit)
    .offset(page.offset)
}

/** How many records there are of each kind of operation. A kind with no record is not in it. */
export async function countEvents(db: Executor): Promise<Map<EventAction, number>> {
  const rows = await db.select({ action: event.action, count: count() }).from(event).groupBy(event.action)
  return new Map(rows.map((row) => [row.action, row.count]))
}
