import { sql } from "drizzle-orm"
import { bigint, boolean, check, index, integer, jsonb, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core"

import { createdAt, instant } from "./common"
import { service } from "./service"

export const RUN_STATUSES = ["running", "success", "partial", "failure", "skipped"] as const

export type RunStatus = typeof RUN_STATUSES[number]

const count = () => bigint({ mode: "number" })

/**
 * One start of `zuke run`. The start and the result are written to the same
 * row, and a skipped run is a row too.
 *
 * **The key has the service in it.** The id is made by `zuke`, and a token of
 * another service that sends the same id must not reach this row.
 *
 * **A run that stopped has no status of its own.** A row that stays `running`
 * while a later run of the same service, host and policy exists is shown as
 * stopped; if its result arrives after all, the row takes the result.
 *
 * The numbers are null when the status has none: every row before its result,
 * a failure, a skipped run.
 */
export const run = pgTable("run", {
  serviceId: uuid().notNull().references(() => service.id, { onDelete: "cascade" }),
  /** The UUID that `zuke run` made for this start. */
  id: uuid().notNull(),
  host: text().notNull(),
  policy: text().notNull(),
  status: text().$type<RunStatus>().notNull(),
  zukeVersion: text().notNull(),
  /** By the clock of the host. */
  startedAt: instant().notNull(),
  /** By the clock of the host. */
  finishedAt: instant(),
  reason: text(),
  /**
   * The name of the destination of the policy, from the copy of the
   * configuration that came with the run. Kept here so that the size of this
   * run is counted at the destination it copied to, whatever the policy says
   * later.
   */
  destination: text(),
  snapshot: text(),
  afterStoppedRun: boolean(),
  changesNew: count(),
  changesChanged: count(),
  changesRemoved: count(),
  changesUnchanged: count(),
  sentFiles: count(),
  sentBytes: count(),
  problemsUnreadable: count(),
  problemsChanging: count(),
  problemsNameTooLong: count(),
  problemsMissingAtDestination: count(),
  historyAddedFiles: count(),
  historyAddedBytes: count(),
  currentFiles: count(),
  currentBytes: count(),
  historyFiles: count(),
  historyBytes: count(),
  snapshotsCount: integer(),
  snapshotsOldest: text(),
  snapshotsNewest: text(),
  /** When the first request of the run arrived, by the clock of the Zuke server. */
  receivedAt: createdAt(),
  /**
   * When the result arrived, by the clock of the Zuke server. Whether a result
   * is overdue is decided with this, so a wrong clock on a host cannot hide it.
   */
  resultReceivedAt: instant(),
}, (t) => [
  primaryKey({ columns: [t.serviceId, t.id] }),
  index("run_policy_started").on(t.serviceId, t.host, t.policy, t.startedAt),
  check("run_status", sql`${t.status} in ('running', 'success', 'partial', 'failure', 'skipped')`),
])

/**
 * The copy of the configuration file of one host of one service, as the
 * newest run from that host sent it (without the token and the values of the
 * environment variables).
 *
 * **Only the newest**: the screen shows what the host runs now, and an owner
 * who lost the host writes the new configuration file from it.
 */
export const hostConfig = pgTable("host_config", {
  serviceId: uuid().notNull().references(() => service.id, { onDelete: "cascade" }),
  host: text().notNull(),
  config: jsonb().$type<unknown>().notNull(),
  /** The `started_at` of the run that sent this copy. A copy of an older run does not replace it. */
  startedAt: instant().notNull(),
  receivedAt: createdAt(),
}, (t) => [
  primaryKey({ columns: [t.serviceId, t.host] }),
])
