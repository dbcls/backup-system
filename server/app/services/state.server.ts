/**
 * What the screens read of the runs and of the copies of the configuration
 * files: the runs that the state of a service is decided from
 * (`status.ts`), the history of the runs, and one run.
 *
 * **A page reads a bounded part of what a host sent.** The copy of a
 * configuration file is as large as the host made it, and a service has as
 * many hosts as sent a run. The state is decided from the newest
 * `HOSTS_READ` copies of a service and the first `POLICIES_READ` policies of
 * each.
 */

import { and, asc, count, desc, eq, exists, gt, inArray, isNotNull, ne, type SQL, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"

import type { Executor } from "~/db/client.server"
import { hostConfig, run } from "~/db/schema"

import { COPY_SHOWN_CHARS } from "./config-copy"
import { sentCopy } from "./config-diff"

import type { HistoryQuery, RunGroup, ShownStatus } from "./history"
import { type CurrentPolicy, type PairRuns, type RunFacts, type ServiceSummary, type SizedRun, summarize } from "./status"

export const HOSTS_READ = 50
export const POLICIES_READ = 50

/** The policies of the copies of the configuration files of the services, by service. */
export async function currentPolicies(db: Executor, serviceIds: string[]): Promise<Map<string, CurrentPolicy[]>> {
  const found = new Map<string, CurrentPolicy[]>()
  if (serviceIds.length === 0) return found
  // A copy is whatever the host sent: a field of another type is read as absent.
  const answer = await db.execute<{ service_id: string, host: string, name: string | null, every: string | null, keep: string | null, destination: string | null }>(sql`
    select
      h.service_id,
      h.host,
      case when jsonb_typeof(p.value -> 'name') = 'string' then p.value ->> 'name' end as name,
      case when jsonb_typeof(p.value -> 'every') = 'string' then p.value ->> 'every' end as every,
      case when jsonb_typeof(p.value -> 'keep_snapshots') = 'number' then p.value ->> 'keep_snapshots' end as keep,
      case when jsonb_typeof(p.value -> 'destination' -> 'name') = 'string' then p.value -> 'destination' ->> 'name' end as destination
    from (
      select service_id, host, config, row_number() over (partition by service_id order by started_at desc, host) as nth
      from ${hostConfig}
      where ${inArray(hostConfig.serviceId, serviceIds)}
    ) h
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(h.config -> 'policies') = 'array' then h.config -> 'policies' else '[]'::jsonb end
    ) with ordinality as p(value, ord)
    where h.nth <= ${HOSTS_READ} and p.ord <= ${POLICIES_READ}
    order by h.service_id, h.host, p.ord
  `)
  const seen = new Set<string>()
  for (const row of answer.rows) {
    if (row.name === null) continue
    // A configuration file that names a policy twice is refused by `zuke`; the first one is kept here.
    const key = JSON.stringify([row.service_id, row.host, row.name])
    if (seen.has(key)) continue
    seen.add(key)
    const keep = row.keep === null ? Number.NaN : Number(row.keep)
    const policies = found.get(row.service_id) ?? []
    policies.push({
      host: row.host,
      name: row.name,
      every: row.every,
      keepSnapshots: Number.isSafeInteger(keep) && keep >= 0 ? keep : null,
      destination: row.destination,
    })
    found.set(row.service_id, policies)
  }
  return found
}

const FACTS = {
  serviceId: run.serviceId,
  host: run.host,
  policy: run.policy,
  id: run.id,
  status: run.status,
  startedAt: run.startedAt,
  finishedAt: run.finishedAt,
  reason: run.reason,
  destination: run.destination,
}

const SIZES = {
  serviceId: run.serviceId,
  host: run.host,
  policy: run.policy,
  startedAt: run.startedAt,
  currentBytes: run.currentBytes,
  historyBytes: run.historyBytes,
  snapshotsCount: run.snapshotsCount,
  snapshotsOldest: run.snapshotsOldest,
  snapshotsNewest: run.snapshotsNewest,
}

/** The newest run of each host and policy of the services, among the runs that the filter keeps. */
function newestFacts(db: Executor, serviceIds: string[], filter: SQL) {
  return db
    .selectDistinctOn([run.serviceId, run.host, run.policy], FACTS)
    .from(run)
    .where(and(inArray(run.serviceId, serviceIds), filter))
    .orderBy(run.serviceId, run.host, run.policy, desc(run.startedAt), desc(run.id))
}

/** The newest run of each host and policy of the services that says both sizes. */
function newestSizes(db: Executor, serviceIds: string[]) {
  return db
    .selectDistinctOn([run.serviceId, run.host, run.policy], SIZES)
    .from(run)
    .where(and(inArray(run.serviceId, serviceIds), isNotNull(run.currentBytes), isNotNull(run.historyBytes)))
    .orderBy(run.serviceId, run.host, run.policy, desc(run.startedAt), desc(run.id))
}

/** The runs that the state of each host and policy of the services is decided from, by service. */
export async function pairRuns(db: Executor, serviceIds: string[]): Promise<Map<string, PairRuns[]>> {
  const found = new Map<string, Map<string, PairRuns>>()
  if (serviceIds.length === 0) return new Map()
  const [latest, finished, restorable, sized] = await Promise.all([
    newestFacts(db, serviceIds, ne(run.status, "skipped")),
    newestFacts(db, serviceIds, inArray(run.status, ["success", "partial", "failure"])),
    newestFacts(db, serviceIds, inArray(run.status, ["success", "partial"])),
    newestSizes(db, serviceIds),
  ])

  const pairOf = (row: { serviceId: string, host: string, policy: string }): PairRuns => {
    const pairs = found.get(row.serviceId) ?? new Map<string, PairRuns>()
    found.set(row.serviceId, pairs)
    const key = JSON.stringify([row.host, row.policy])
    const pair = pairs.get(key) ?? { host: row.host, policy: row.policy, latest: null, finished: null, restorable: null, sized: null }
    pairs.set(key, pair)
    return pair
  }
  const facts = ({ serviceId: _serviceId, host: _host, policy: _policy, ...rest }: typeof latest[number]): RunFacts => rest
  for (const row of latest) pairOf(row).latest = facts(row)
  for (const row of finished) pairOf(row).finished = facts(row)
  for (const row of restorable) pairOf(row).restorable = facts(row)
  for (const row of sized) {
    const size: SizedRun = {
      startedAt: row.startedAt,
      // The filter keeps the rows that have both.
      currentBytes: row.currentBytes ?? 0,
      historyBytes: row.historyBytes ?? 0,
      snapshotsCount: row.snapshotsCount,
      snapshotsOldest: row.snapshotsOldest,
      snapshotsNewest: row.snapshotsNewest,
    }
    pairOf(row).sized = size
  }
  return new Map([...found].map(([serviceId, pairs]) => [serviceId, [...pairs.values()]]))
}

/** What the list and the overview show of each of the services, by service. */
export async function summariesOf(db: Executor, services: { id: string, backup: boolean, endedAt: Date | null }[]): Promise<Map<string, ServiceSummary>> {
  const ids = services.map((one) => one.id)
  const [policies, pairs] = await Promise.all([currentPolicies(db, ids), pairRuns(db, ids)])
  return new Map(services.map((one) => [one.id, summarize({
    backup: one.backup,
    ended: one.endedAt !== null,
    policies: policies.get(one.id) ?? [],
    pairs: pairs.get(one.id) ?? [],
  })]))
}

/**
 * Whether a run that has no result stopped on the way: a later run of the same
 * host and policy exists, and only one run of a policy goes on at a time.
 */
function stoppedOnTheWay(db: Executor): SQL<boolean> {
  const later = alias(run, "later")
  const laterRun = db
    .select({ one: sql`1` })
    .from(later)
    .where(and(
      eq(later.serviceId, run.serviceId),
      eq(later.host, run.host),
      eq(later.policy, run.policy),
      gt(later.startedAt, run.startedAt),
      ne(later.status, "skipped"),
    ))
  return sql<boolean>`(${run.status} = 'running' and ${exists(laterRun)})`
}

export interface RunLine {
  id: string
  host: string
  policy: string
  status: typeof run.$inferSelect.status
  /** True for a run with no result that a later run of the same host and policy followed. */
  stopped: boolean
  startedAt: Date
  finishedAt: Date | null
  destination: string | null
  reason: string | null
  /** How many files the run could not copy. Null for a run that said nothing of them. */
  failedFiles: number | null
  sentBytes: number | null
  currentBytes: number | null
  historyBytes: number | null
}

/** The three problems that leave a file out of the copy. A file that changed while it was read is copied. */
const FAILED_FILES = sql<number | null>`(${run.problemsUnreadable} + ${run.problemsNameTooLong} + ${run.problemsMissingAtDestination})`.mapWith((value) => value === null ? null : Number(value))

/** How many files each of the runs could not copy, by the id of the run. A run that said nothing of them is not in it. */
export async function failedFilesOf(db: Executor, runIds: string[]): Promise<Map<string, number>> {
  if (runIds.length === 0) return new Map()
  const rows = await db.select({ id: run.id, files: FAILED_FILES }).from(run).where(inArray(run.id, runIds))
  return new Map(rows.flatMap((row) => row.files === null ? [] : [[row.id, row.files] as const]))
}

/** The result that the screens show for a run. */
function shownStatus(db: Executor): SQL<ShownStatus> {
  return sql<ShownStatus>`case when ${stoppedOnTheWay(db)} then 'stopped' else ${run.status}::text end`
}

/** The runs of a service that pass the conditions, newest first, from the given position. */
export async function runsOf(
  db: Executor,
  serviceId: string,
  page: { offset: number, limit: number },
  only: Partial<Pick<HistoryQuery, "statuses" | "policies" | "hosts">> = {},
): Promise<RunLine[]> {
  const { statuses = [], policies = [], hosts = [] } = only
  return db
    .select({
      id: run.id,
      host: run.host,
      policy: run.policy,
      status: run.status,
      stopped: stoppedOnTheWay(db),
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      destination: run.destination,
      reason: run.reason,
      failedFiles: FAILED_FILES,
      sentBytes: run.sentBytes,
      currentBytes: run.currentBytes,
      historyBytes: run.historyBytes,
    })
    .from(run)
    .where(and(
      eq(run.serviceId, serviceId),
      statuses.length === 0 ? undefined : inArray(shownStatus(db), statuses),
      policies.length === 0 ? undefined : inArray(run.policy, policies),
      hosts.length === 0 ? undefined : inArray(run.host, hosts),
    ))
    .orderBy(desc(run.startedAt), desc(run.id))
    .limit(page.limit)
    .offset(page.offset)
}

/** How many runs a service has of each host, policy and result. */
export async function runGroups(db: Executor, serviceId: string): Promise<RunGroup[]> {
  const status = shownStatus(db).as("shown_status")
  const runs = db.select({ host: run.host, policy: run.policy, status }).from(run).where(eq(run.serviceId, serviceId)).as("runs")
  return db
    .select({ host: runs.host, policy: runs.policy, status: runs.status, count: count() })
    .from(runs)
    .groupBy(runs.host, runs.policy, runs.status)
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type RunDetail = typeof run.$inferSelect & { stopped: boolean }

/** One run of a service, or null when the service has no run with the id. */
export async function findRun(db: Executor, serviceId: string, id: string): Promise<RunDetail | null> {
  if (!UUID.test(id)) return null
  const [found] = await db
    .select({ row: run, stopped: stoppedOnTheWay(db) })
    .from(run)
    .where(and(eq(run.serviceId, serviceId), eq(run.id, id.toLowerCase())))
  return found === undefined ? null : { ...found.row, stopped: found.stopped }
}

export interface ConfigCopy {
  host: string
  /** Without a token and without the values of the environment variables, whatever sent it. Null for a copy that is too large to read. */
  config: unknown
  /** The copy has more than `COPY_SHOWN_CHARS` characters, and was not read: a host can send a configuration file of any size. */
  large: boolean
  /** When the run that sent the copy started, by the clock of the host. */
  startedAt: Date
  /** When the copy arrived, by the clock of the Zuke server. */
  receivedAt: Date
}

/** What is read of a copy: all of a small one, and of a large one only that it is large. */
const COPY = {
  host: hostConfig.host,
  config: sql<unknown>`case when length(${hostConfig.config}::text) <= ${COPY_SHOWN_CHARS} then ${hostConfig.config} end`,
  large: sql<boolean>`length(${hostConfig.config}::text) > ${COPY_SHOWN_CHARS}`,
  startedAt: hostConfig.startedAt,
  receivedAt: hostConfig.receivedAt,
}

/**
 * The copies of the configuration files of the hosts of a service, by host:
 * up to `HOSTS_READ` of the newest, and the ones of `hosts` whatever their
 * age. A host of the plan that runs once a month must not be said to have
 * sent nothing because fifty other hosts sent something since.
 *
 * `zuke` sends a copy without its token and without the values of its
 * environment variables. Whatever else sent one, neither is handed on.
 */
export async function configCopiesOf(db: Executor, serviceId: string, more: { hosts?: string[] } = {}): Promise<ConfigCopy[]> {
  const ofService = eq(hostConfig.serviceId, serviceId)
  const hosts = more.hosts ?? []
  const [newest, named] = await Promise.all([
    db.select(COPY).from(hostConfig).where(ofService).orderBy(desc(hostConfig.startedAt), asc(hostConfig.host)).limit(HOSTS_READ),
    hosts.length === 0 ? [] : db.select(COPY).from(hostConfig).where(and(ofService, inArray(hostConfig.host, hosts))),
  ])
  const byHost = new Map([...newest, ...named].map((one) => [one.host, { ...one, config: one.large ? null : sentCopy(one.config) }]))
  return [...byHost.values()].sort((a, b) => a.host < b.host ? -1 : a.host > b.host ? 1 : 0)
}
