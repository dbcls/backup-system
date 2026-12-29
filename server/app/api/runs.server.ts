/**
 * Storing the start, the result and the skip of a run.
 *
 * **One row for one start of `zuke run`, and a row moves one way only.** A
 * request makes the row when there is none. After that, only a result changes
 * it, and only while the row is still `running`. Every other request leaves it
 * as it is. `zuke` sends a request again when it got no response, and a start
 * can arrive after its result: neither changes what is stored.
 */

import { and, eq, sql } from "drizzle-orm"

import type { Db } from "~/db/client.server"
import { hostConfig, run } from "~/db/schema"
import { sentCopy } from "~/services/config-diff"

import { destinationOf, isResult, type RunReport } from "./run-report"

export type StoredRun = "created" | "updated" | "unchanged"

type RunRow = typeof run.$inferInsert

function rowOf(serviceId: string, id: string, report: RunReport): RunRow {
  const row: RunRow = {
    serviceId,
    id,
    host: report.host,
    policy: report.policy,
    status: report.status,
    zukeVersion: report.zuke_version,
    startedAt: report.started_at,
    destination: destinationOf(report.config, report.policy),
  }
  if (report.status === "running" || report.status === "skipped") return row

  row.finishedAt = report.finished_at
  row.reason = report.reason ?? null
  if (report.status === "failure") return row

  row.snapshot = report.snapshot
  row.afterStoppedRun = report.after_stopped_run
  row.changesNew = report.changes.new
  row.changesChanged = report.changes.changed
  row.changesRemoved = report.changes.removed
  row.changesUnchanged = report.changes.unchanged
  row.sentFiles = report.sent.files
  row.sentBytes = report.sent.bytes
  row.problemsUnreadable = report.problems.unreadable
  row.problemsChanging = report.problems.changing
  row.problemsNameTooLong = report.problems.name_too_long
  row.problemsMissingAtDestination = report.problems.missing_at_destination
  row.historyAddedFiles = report.history_added.files
  row.historyAddedBytes = report.history_added.bytes
  row.currentFiles = report.current.files
  row.currentBytes = report.current.bytes
  row.historyFiles = report.history?.files ?? null
  row.historyBytes = report.history?.bytes ?? null
  row.snapshotsCount = report.snapshots?.count ?? null
  row.snapshotsOldest = report.snapshots?.oldest ?? null
  row.snapshotsNewest = report.snapshots?.newest ?? null
  return row
}

export async function storeRun(db: Db, serviceId: string, id: string, report: RunReport): Promise<StoredRun> {
  return db.transaction(async (tx) => {
    // The time of the result is by the clock of the database, as every other
    // time that the Zuke server writes.
    const row = { ...rowOf(serviceId, id, report), ...(isResult(report.status) ? { resultReceivedAt: sql`now()` } : {}) }
    let outcome: StoredRun = "unchanged"

    // Two requests of one run at the same moment: the second waits here for
    // the first to commit, finds the row, and goes on to the update below.
    const created = await tx.insert(run).values(row).onConflictDoNothing().returning({ id: run.id })
    if (created.length > 0) {
      outcome = "created"
    } else if (isResult(report.status)) {
      // The key and the time of the first request stay as they are.
      const { serviceId: _serviceId, id: _id, ...changes } = row
      const updated = await tx
        .update(run)
        .set(changes)
        .where(and(eq(run.serviceId, serviceId), eq(run.id, id), eq(run.status, "running")))
        .returning({ id: run.id })
      if (updated.length > 0) outcome = "updated"
    }

    // The copy of the newest run of the host stays. A request of an older run
    // that arrives late, and the same request sent again, change nothing.
    // `zuke` sends the copy without its token and without the values of its
    // environment variables. A copy that something else sent with them is
    // stored without them: the screens show the copies to administrators.
    const copy = sentCopy(report.config)
    await tx
      .insert(hostConfig)
      .values({ serviceId, host: report.host, config: copy, startedAt: report.started_at })
      .onConflictDoUpdate({
        target: [hostConfig.serviceId, hostConfig.host],
        set: { config: copy, startedAt: report.started_at, receivedAt: sql`now()` },
        setWhere: sql`${hostConfig.startedAt} < excluded.started_at`,
      })
    return outcome
  })
}
