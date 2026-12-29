/**
 * The sizes that the runs of the services said, as the figure of the
 * overview and the growth of the list need them (`sizes.ts`).
 *
 * **Only a run that says both sizes counts**: the newest copy and the copies
 * of what changed. A partial run that failed after its snapshot says the
 * first one only, and the total of a service is never made from it.
 */

import { and, asc, desc, inArray, isNotNull, lte, sql } from "drizzle-orm"

import type { Executor } from "~/db/client.server"
import { run } from "~/db/schema"

import { GROWTH_DAYS, type PairGrowth, type SizePoint } from "./sizes"

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * What the runs of a service said from `from` on, and what each pair of a
 * host and a policy had before: the newest point of each pair before `from`,
 * and the newest point of each pair on each day in Japan after it. A policy
 * that runs many times a day gives one row a day.
 */
export async function sizePoints(db: Executor, serviceId: string, from: Date): Promise<SizePoint[]> {
  const answer = await db.execute<{ host: string, policy: string, started_at: Date, bytes: string }>(sql`
    (
      select distinct on (host, policy) host, policy, started_at, current_bytes + history_bytes as bytes
      from ${run}
      where service_id = ${serviceId} and current_bytes is not null and history_bytes is not null
        and started_at < ${from.toISOString()}::timestamptz
      order by host, policy, started_at desc, id desc
    )
    union all
    (
      select distinct on (host, policy, day) host, policy, started_at, bytes
      from (
        select host, policy, id, started_at, current_bytes + history_bytes as bytes,
               floor(extract(epoch from started_at + interval '9 hours') / 86400) as day
        from ${run}
        where service_id = ${serviceId} and current_bytes is not null and history_bytes is not null
          and started_at >= ${from.toISOString()}::timestamptz
      ) said
      order by host, policy, day, started_at desc, id desc
    )
  `)
  return answer.rows.map((row) => ({ host: row.host, policy: row.policy, at: new Date(row.started_at), bytes: Number(row.bytes) }))
}

const SAID = and(isNotNull(run.currentBytes), isNotNull(run.historyBytes))

const POINT = {
  serviceId: run.serviceId,
  host: run.host,
  policy: run.policy,
  startedAt: run.startedAt,
  currentBytes: run.currentBytes,
  historyBytes: run.historyBytes,
}

/** What the growth of each of the services is worked out from, by service. */
export async function pairGrowths(db: Executor, serviceIds: string[], now = new Date()): Promise<Map<string, PairGrowth[]>> {
  if (serviceIds.length === 0) return new Map()
  const since = new Date(now.getTime() - GROWTH_DAYS * DAY_MS)
  const ofServices = inArray(run.serviceId, serviceIds)
  const pair = [run.serviceId, run.host, run.policy] as const
  const [first, base, newest] = await Promise.all([
    db.selectDistinctOn([...pair], POINT).from(run).where(and(ofServices, SAID)).orderBy(...pair, asc(run.startedAt), asc(run.id)),
    db.selectDistinctOn([...pair], POINT).from(run).where(and(ofServices, SAID, lte(run.startedAt, since))).orderBy(...pair, desc(run.startedAt), desc(run.id)),
    db.selectDistinctOn([...pair], POINT).from(run).where(and(ofServices, SAID)).orderBy(...pair, desc(run.startedAt), desc(run.id)),
  ])

  const keyOf = (row: { serviceId: string, host: string, policy: string }) => JSON.stringify([row.serviceId, row.host, row.policy])
  // The filter keeps the rows that have both sizes.
  const bytesOf = (row: { currentBytes: number | null, historyBytes: number | null }) => (row.currentBytes ?? 0) + (row.historyBytes ?? 0)
  const baseOf = new Map(base.map((row) => [keyOf(row), bytesOf(row)]))
  const newestOf = new Map(newest.map((row) => [keyOf(row), bytesOf(row)]))

  const found = new Map<string, PairGrowth[]>()
  for (const row of first) {
    const key = keyOf(row)
    const pairs = found.get(row.serviceId) ?? []
    pairs.push({ firstAt: row.startedAt, firstBytes: bytesOf(row), baseBytes: baseOf.get(key) ?? null, bytes: newestOf.get(key) ?? bytesOf(row) })
    found.set(row.serviceId, pairs)
  }
  return found
}
