import { sql } from "drizzle-orm"

import type { Executor } from "~/db/client.server"
import { run } from "~/db/schema"

import { ACTUAL_WINDOW_DAYS, type ActualChange, actualDailyChange } from "./actual"

/** What changed in a day for each host and policy of a service that has enough days of results to say. */
export async function actualChanges(db: Executor, serviceId: string, now = new Date()): Promise<ActualChange[]> {
  const since = new Date(now.getTime() - ACTUAL_WINDOW_DAYS * 24 * 60 * 60 * 1000)
  const answer = await db.execute<{ host: string, policy: string, first_at: Date, runs: string, bytes: string }>(sql`
    select host, policy, min(started_at) as first_at,
           count(*) filter (where started_at >= ${since.toISOString()}::timestamptz) as runs,
           coalesce(sum(history_added_bytes) filter (where started_at >= ${since.toISOString()}::timestamptz), 0) as bytes
    from ${run}
    where service_id = ${serviceId} and history_added_bytes is not null
    group by host, policy
  `)
  return answer.rows.flatMap((row) => {
    const dailyBytes = actualDailyChange({ firstAt: new Date(row.first_at), runsInWindow: Number(row.runs), bytesInWindow: Number(row.bytes) }, now)
    return dailyBytes === null ? [] : [{ host: row.host, policy: row.policy, dailyBytes }]
  })
}
