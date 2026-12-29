import { index, jsonb, pgEnum, pgTable, text } from "drizzle-orm/pg-core"

import { createdAt, primaryId } from "./common"

/**
 * The operations that are recorded: the ones that change who may see a
 * service, who administers the Zuke server, what `zuke` may send with, and
 * what an administrator registers, and the ones that end a service and take
 * the end back. An administrator removes the data of a service that ended
 * from the destinations, and reads here who ended it. Signing in is not
 * recorded, and neither is a request of `zuke`: the rows of the scan results
 * and the runs are the record of those.
 *
 * **A value is only ever added, at the end.** The records are never
 * rewritten, so a value that a record has stays.
 */
export const EVENT_ACTIONS = [
  "grant-admin",
  "revoke-admin",
  "register-service",
  "add-owner",
  "remove-owner",
  "reissue-token",
  "register-destination",
  "update-destination",
  "close-destination",
  "reopen-destination",
  "delete-destination",
  "register-notification-target",
  "delete-notification-target",
  "end-service",
  "reopen-service",
] as const

export const eventAction = pgEnum("event_action", EVENT_ACTIONS)

export type EventAction = typeof EVENT_ACTIONS[number]

/** What an operation is done to. Not the name of a table: the subject has no foreign key. */
export type EventSubjectType = "admin" | "service" | "destination" | "notification-target"

/**
 * The record of the operations, which is only added to.
 *
 * The subject is a plain text with no foreign key, and its name at the time is
 * in `detail`: a record must still say what it was about when the row it was
 * about is gone.
 *
 * **Only added to, by the privileges of the role that serves requests**:
 * INSERT and SELECT, and nothing else (`db/grants.server.ts`). A trigger would
 * not be enough: whatever can UPDATE the table can also change what the
 * trigger keeps.
 *
 * `detail` is never rewritten, so whoever reads it reads the names of the keys
 * that older rows have as well.
 */
export const event = pgTable("event", {
  id: primaryId(),
  occurredAt: createdAt(),
  actorSub: text().notNull(),
  /** The name of the DDBJ account of the actor at the time. Empty for the command line. */
  actorAccountName: text().notNull(),
  actorName: text().notNull(),
  action: eventAction().notNull(),
  subjectType: text().$type<EventSubjectType>().notNull(),
  /** The `sub` of an administrator, the id of a service, the name of a destination, or the id of a notification target. */
  subjectId: text().notNull(),
  detail: jsonb().$type<Record<string, unknown>>().notNull().default({}),
}, (t) => [
  index().on(t.subjectType, t.subjectId),
  index().on(t.occurredAt),
])
