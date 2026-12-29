/**
 * The plan of a service in the database: reading it with what the screen of
 * the policies shows around it, and saving it.
 *
 * **Only an owner reads and saves a plan.** The guard is in the routes.
 *
 * **A save replaces the whole plan in one transaction**, and is refused when
 * the plan was saved by somebody else after the screen read it.
 *
 * **Saving is not recorded among the operations**: it changes neither who
 * sees the service nor who may send results for it, nor anything that an
 * administrator registers. The row of the plan says who saved last, and when.
 */

import { randomUUID } from "node:crypto"

import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm"

import type { Db, Executor } from "~/db/client.server"
import { destination, type DestinationType, plan, planChoice, planPolicy, run, scan, scanDirectory, service, type StoredCommand } from "~/db/schema"
import type { HeldByPolicy } from "~/estimate/plan-estimate"
import { scansOf, type ScanSummary } from "~/services/services.server"

import type { NamedChoice } from "./config"
import { type Choice, type Command, directoryKey, inRunOrder, type Plan, type Policy, withoutRepeats } from "./model"
import { freeName, type PlanProblem, problemsOf, sourceNameOf } from "./names"
import { absolutePath, cleanPath, isAbove, relativeParent, relativePath, SCANNED } from "./paths"
import { setAside } from "./scans"
import { quietOf, type QuietTimes, type Running, slotLoads, UNKNOWN_RUN_MINUTES } from "./schedule"
import type { DirectoryPage, DirectoryRow } from "./screen-data"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A scan result of a service, as the screen of the policies lists it. */
export interface PlanScan extends Omit<ScanSummary, "root"> {
  /** The absolute path of the scanned directory, clean. */
  root: string
  /** The scanned directory of the newer result that this one overlaps, when this one is not in use. */
  asideFor: string | null
}

/** The scan results of a service, and which of them are in use. */
export async function scansForPlan(db: Executor, serviceId: string): Promise<PlanScan[]> {
  const scans = (await scansOf(db, serviceId)).map((one) => ({ ...one, root: cleanPath(one.root) }))
  const aside = setAside(scans)
  const roots = new Map(scans.map((one) => [one.id, one.root]))
  return scans.map((one) => ({ ...one, asideFor: roots.get(aside.get(one.id) ?? "") ?? null }))
}

const ROW = {
  relative: scanDirectory.path,
  files: scanDirectory.files,
  size: scanDirectory.size,
  changed1d: scanDirectory.changed1d,
  changed7d: scanDirectory.changed7d,
  changed30d: scanDirectory.changed30d,
  smallFiles: scanDirectory.smallFiles,
  smallBytes: scanDirectory.smallBytes,
  unreadable: scanDirectory.unreadable,
  // The index is on the hash of the directory above; the path itself rules out a collision.
  // The columns of the row are named with their table: a bare name would be a column of `below`.
  children: sql<number>`(
    select count(*)::int from scan_directory below
    where below.scan_id = "scan_directory"."scan_id"
      and md5(below.parent) = md5("scan_directory"."path")
      and below.parent = "scan_directory"."path"
  )`,
}

/** The rows directly under `parent` in a scan result. */
function under(scanId: string, parent: string) {
  return and(eq(scanDirectory.scanId, scanId), sql`md5(${scanDirectory.parent}) = md5(${parent})`, eq(scanDirectory.parent, parent))
}

type ScanRef = Pick<PlanScan, "id" | "root">

/**
 * The directories directly under `parent` in a scan result, by their names,
 * `limit` of them from `offset`, with how many there are and how large they
 * are together. A directory can have hundreds of thousands of directories
 * directly under it, and a screen that read them all would take the memory of
 * the process.
 */
export async function directoriesUnder(db: Executor, one: ScanRef, parent: string, page: { offset: number, limit: number }): Promise<DirectoryPage> {
  const [rows, [counted]] = await Promise.all([
    db
      .select(ROW)
      .from(scanDirectory)
      .where(under(one.id, parent))
      // The order of the bytes of the names, which is the same on every database.
      .orderBy(sql`${scanDirectory.path} collate "C"`)
      .offset(page.offset)
      .limit(page.limit),
    db
      .select({ total: sql<number>`count(*)::int`, totalSize: sql<string>`coalesce(sum(${scanDirectory.size}), 0)` })
      .from(scanDirectory)
      .where(under(one.id, parent)),
  ])
  return {
    rows: rows.map((row) => ({ ...row, path: absolutePath(one.root, row.relative) })),
    total: counted?.total ?? 0,
    totalSize: Number(counted?.totalSize ?? 0),
  }
}

/** The rows of the directories with the paths `relatives` in a scan result. A path that the result does not have gives no row. */
export async function directoriesAt(db: Executor, one: ScanRef, relatives: string[]): Promise<DirectoryRow[]> {
  const byParent = new Map<string | null, string[]>()
  for (const relative of new Set(relatives)) {
    const parent = relativeParent(relative)
    byParent.set(parent, [...byParent.get(parent) ?? [], relative])
  }
  const found: DirectoryRow[] = []
  for (const [parent, paths] of byParent) {
    const rows = await db
      .select(ROW)
      .from(scanDirectory)
      .where(parent === null
        ? and(eq(scanDirectory.scanId, one.id), isNull(scanDirectory.parent))
        : and(under(one.id, parent), inArray(scanDirectory.path, paths)))
    found.push(...rows.map((row) => ({ ...row, path: absolutePath(one.root, row.relative) })))
  }
  return found
}

/** The scan result in use that has the directory of a host in the directory that it scanned, when there is one. */
export function scanOver(scans: PlanScan[], host: string, path: string): PlanScan | undefined {
  return scans.find((one) => one.asideFor === null && one.host === host && (one.root === path || isAbove(one.root, path)))
}

export type StoredChoice = NamedChoice

export interface StoredPlan {
  revision: number
  savedAt: Date
  savedByName: string
  policies: Policy[]
  choices: StoredChoice[]
  /** In the order that they run in. */
  commands: Command[]
}

function storedCommand(one: Command): StoredCommand {
  return { line: one.line, cwd: one.cwd, env: one.env, timeout: one.timeout }
}

/** The plan of a service, or null when no owner saved one. */
export async function readPlan(db: Executor, serviceId: string): Promise<StoredPlan | null> {
  const [found] = await db.select().from(plan).where(eq(plan.serviceId, serviceId))
  if (found === undefined) return null
  const [policies, choices] = await Promise.all([
    db.select().from(planPolicy).where(eq(planPolicy.serviceId, serviceId)).orderBy(asc(planPolicy.position), asc(planPolicy.id)),
    db.select().from(planChoice).where(eq(planChoice.serviceId, serviceId)).orderBy(asc(planChoice.host), sql`${planChoice.path} collate "C"`),
  ])
  // The screen tells the commands apart by an id, which is made here: a command has no row of its own.
  const commands = [{ policy: null, before: found.before }, ...policies.map((one) => ({ policy: one.id, before: one.before }))]
    .flatMap(({ policy, before }) => before.map((one) => ({ ...one, policy })))
    .map((one, index): Command => ({ id: `saved-${index + 1}`, policy: one.policy, line: one.line, cwd: one.cwd, env: one.env, timeout: one.timeout }))
  return {
    revision: found.revision,
    savedAt: found.savedAt,
    savedByName: found.savedByName,
    policies: policies.map((one) => ({
      id: one.id,
      name: one.name,
      everyDays: one.everyDays,
      keepSnapshots: one.keepSnapshots,
      destination: one.destination,
      startMinute: one.startMinute,
      weekday: one.weekday,
      slot: one.slot,
      maxRemoved: one.maxRemoved,
      lockFile: one.lockFile ?? "",
      credentialsFile: one.credentialsFile ?? "",
    })),
    choices: choices.map((one) => ({ host: one.host, path: one.path, policy: one.policyId, sourceName: one.sourceName })),
    commands,
  }
}

export type SaveOutcome =
  | { saved: true }
  /** Somebody else saved the plan after the screen read it. */
  | { saved: false, stale: true }
  | { saved: false, stale: false, problems: PlanProblem[] }

type Registered = Map<string, { label: string, closedAt: Date | null, type: DestinationType }>

/** The destinations that the policies name, as far as they are registered. */
async function destinationsOf(db: Executor, policies: Policy[]): Promise<Registered> {
  const names = [...new Set(policies.flatMap((one) => one.destination ?? []))]
  if (names.length === 0) return new Map()
  const rows = await db.select({ name: destination.name, label: destination.label, closedAt: destination.closedAt, type: destination.type }).from(destination).where(inArray(destination.name, names))
  return new Map(rows.map((row) => [row.name, row]))
}

/** What the destinations say about a plan: each one that a policy names exists, and one that a policy is newly given may still be chosen. */
function destinationProblems(registered: Registered, policies: Policy[], stored: StoredPlan | null): PlanProblem[] {
  const before = new Map(stored?.policies.map((one) => [one.id, one.destination]))
  return policies.flatMap((one) => {
    if (one.destination === null) return []
    const found = registered.get(one.destination)
    if (found === undefined) return [{ policy: one.id, message: `${one.name}: 選んだ保存先は、登録されていません。別の保存先を選んでください。` }]
    // A policy that was saved with a destination keeps it after the destination was closed.
    if (found.closedAt !== null && before.get(one.id) !== one.destination) {
      return [{ policy: one.id, message: `${one.name}: ${found.label} は、新しく選べない保存先です。別の保存先を選んでください。` }]
    }
    return []
  })
}

/** The choices that the plan did not have before must be directories that a scan result in use has. */
async function directoryProblems(db: Executor, scans: PlanScan[], choices: Choice[], stored: StoredPlan | null): Promise<PlanProblem[]> {
  const before = new Set(stored?.choices.map((one) => directoryKey(one.host, one.path)))
  const asked = new Map<string, { scan: PlanScan, choices: Choice[] }>()
  const problems: PlanProblem[] = []
  const absent = (one: Choice): PlanProblem => ({
    directory: { host: one.host, path: one.path },
    message: `${one.host} の ${one.path} は、scan の結果にありません。画面を読み込み直してください。`,
  })
  for (const one of choices) {
    if (before.has(directoryKey(one.host, one.path))) continue
    const over = scanOver(scans, one.host, one.path)
    if (over === undefined) {
      problems.push(absent(one))
      continue
    }
    const held = asked.get(over.id) ?? { scan: over, choices: [] }
    held.choices.push(one)
    asked.set(over.id, held)
  }
  for (const { scan: over, choices: wanted } of asked.values()) {
    const rows = await directoriesAt(db, over, wanted.flatMap((one) => relativePath(over.root, one.path) ?? []))
    const found = new Set(rows.map((row) => row.path))
    problems.push(...wanted.filter((one) => !found.has(one.path)).map(absent))
  }
  return problems
}

/**
 * The names of the sources: a directory that had one keeps it, and every
 * other directory that is copied gets one that no directory of the service
 * has. The directories are named in the order of their hosts and paths, so
 * the same plan gets the same names every time.
 */
function sourceNames(scans: PlanScan[], choices: Choice[], stored: StoredPlan | null): Map<string, string> {
  const before = new Map(stored?.choices.flatMap((one) => one.sourceName === null ? [] : [[directoryKey(one.host, one.path), one.sourceName] as const]))
  const copied = choices.filter((one) => one.policy !== null)
  const names = new Map<string, string>()
  for (const one of copied) {
    const kept = before.get(directoryKey(one.host, one.path))
    if (kept !== undefined) names.set(directoryKey(one.host, one.path), kept)
  }
  const taken = new Set(names.values())
  const rest = copied
    .filter((one) => !names.has(directoryKey(one.host, one.path)))
    .sort((a, b) => (a.host < b.host ? -1 : a.host > b.host ? 1 : 0) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  for (const one of rest) {
    // A directory with no scan result over it is named by its whole path.
    const name = freeName(sourceNameOf(scanOver(scans, one.host, one.path)?.root ?? "/", one.path), taken)
    taken.add(name)
    names.set(directoryKey(one.host, one.path), name)
  }
  return names
}

/**
 * Saves a plan as the plan of the service. `revision` is the revision that
 * the screen read, 0 when it read no plan.
 *
 * The choices that say what the directory above says already are left out,
 * so that a configuration file names no directory twice. The file of a key
 * is left out of a policy whose destination is no S3 destination.
 */
export async function savePlan(db: Db, by: { accountName: string }, serviceId: string, revision: number, draft: Plan): Promise<SaveOutcome> {
  const first = problemsOf(draft)
  if (first.length > 0) return { saved: false, stale: false, problems: first }
  const choices = withoutRepeats(draft.choices)

  return db.transaction(async (tx) => {
    // Two saves of one plan go one after the other, so that the second sees the revision of the first.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`plan ${serviceId}`}, 0))`)
    const stored = await readPlan(tx, serviceId)
    if ((stored?.revision ?? 0) !== revision) return { saved: false, stale: true }

    const scans = await scansForPlan(tx, serviceId)
    const registered = await destinationsOf(tx, draft.policies)
    const problems = [
      ...destinationProblems(registered, draft.policies, stored),
      ...await directoryProblems(tx, scans, choices, stored),
    ]
    if (problems.length > 0) return { saved: false, stale: false, problems }

    // A policy that the plan had keeps its id; the screen made up the id of a new one.
    const known = new Set(stored?.policies.map((one) => one.id))
    const ids = new Map(draft.policies.map((one) => [one.id, UUID.test(one.id) && known.has(one.id.toLowerCase()) ? one.id.toLowerCase() : randomUUID()]))
    // Two ids of a draft that differ only in their case are the id of one stored policy.
    if (new Set(ids.values()).size < ids.size) {
      return { saved: false, stale: false, problems: [{ message: "ポリシーを読めませんでした。画面を読み込み直してください。" }] }
    }
    const names = sourceNames(scans, choices, stored)

    const commands = inRunOrder(draft.commands, draft.policies)
    const before = (policy: string | null): StoredCommand[] => commands.filter((one) => one.policy === policy).map(storedCommand)
    const row = { revision: revision + 1, savedAt: new Date(), savedByName: by.accountName, before: before(null) }
    await tx.insert(plan).values({ serviceId, ...row }).onConflictDoUpdate({ target: plan.serviceId, set: row })
    // Every row is written again: no name or color of one policy is in the way of another while they change.
    await tx.delete(planChoice).where(eq(planChoice.serviceId, serviceId))
    await tx.delete(planPolicy).where(eq(planPolicy.serviceId, serviceId))
    if (draft.policies.length > 0) {
      await tx.insert(planPolicy).values(draft.policies.map((one, position) => ({
        id: ids.get(one.id),
        serviceId,
        name: one.name,
        everyDays: one.everyDays,
        keepSnapshots: one.keepSnapshots,
        destination: one.destination,
        startMinute: one.startMinute,
        weekday: one.weekday,
        slot: one.slot,
        position,
        before: before(one.id),
        maxRemoved: one.maxRemoved,
        lockFile: one.lockFile === "" ? null : one.lockFile,
        // Only an S3 destination reads a key from a file, and `zuke` refuses the field for any other.
        credentialsFile: one.credentialsFile === "" || registered.get(one.destination ?? "")?.type !== "s3" ? null : one.credentialsFile,
      })))
    }
    if (choices.length > 0) {
      await tx.insert(planChoice).values(choices.map((one) => ({
        serviceId,
        host: one.host,
        path: one.path,
        policyId: one.policy === null ? null : ids.get(one.policy) ?? null,
        sourceName: one.policy === null ? null : names.get(directoryKey(one.host, one.path)) ?? null,
      })))
    }
    return { saved: true }
  })
}

/**
 * Removes a scan result of the service. The choices for the directories under
 * it stay: the directories are still on the host, and the owner takes a
 * choice away on the screen.
 */
export async function deleteScan(db: Executor, serviceId: string, scanId: string): Promise<boolean> {
  if (!UUID.test(scanId)) return false
  const removed = await db.delete(scan).where(and(eq(scan.serviceId, serviceId), eq(scan.id, scanId.toLowerCase()))).returning({ id: scan.id })
  return removed.length > 0
}

/**
 * What the service holds at the destinations, by host, policy and
 * destination: for each, the newest run that says both sizes. The screen takes it off what a destination holds to get what
 * the other services hold, and finds in it what the service left behind
 * under a policy that the plan no longer has.
 */
export async function heldByService(db: Executor, serviceId: string): Promise<HeldByPolicy[]> {
  const rows = await db
    .selectDistinctOn([run.host, run.policy, run.destination], {
      host: run.host,
      policy: run.policy,
      destination: run.destination,
      bytes: sql<string>`${run.currentBytes} + ${run.historyBytes}`,
    })
    .from(run)
    .where(and(eq(run.serviceId, serviceId), sql`${run.destination} is not null and ${run.currentBytes} is not null and ${run.historyBytes} is not null`))
    .orderBy(run.host, run.policy, run.destination, sql`${run.startedAt} desc`, sql`${run.id} desc`)
  return rows.flatMap((row) => row.destination === null ? [] : [{ host: row.host, policy: row.policy, destination: row.destination, bytes: Number(row.bytes) }])
}

/** The runs of a policy that its usual length is taken from: the newest ones that succeeded. */
const RUNS_FOR_LENGTH = 10

/** A number of the service that is different from service to service: the last bits of its id, which are random. */
function turnOf(serviceId: string): number {
  return Number.parseInt(serviceId.slice(-6), 16) || 0
}

/**
 * The quiet and the busy times of each destination, as the owners of one
 * service are shown them: worked out from the policies of every other service
 * that copy a directory, and from how long their runs took.
 */
export async function quietTimes(db: Executor, serviceId: string): Promise<QuietTimes> {
  const answer = await db.execute<{ destination: string, start_minute: number, every_days: number, seconds: string | null }>(sql`
    select p.destination, p.start_minute, p.every_days, took.seconds
    from ${planPolicy} p
    join ${service} s on s.id = p.service_id
    left join (
      select service_id, policy, percentile_cont(0.5) within group (order by extract(epoch from finished_at - started_at)) as seconds
      from (
        select service_id, policy, started_at, finished_at,
               row_number() over (partition by service_id, policy order by started_at desc) as place
        from ${run}
        where status = 'success' and finished_at is not null
      ) newest
      where place <= ${RUNS_FOR_LENGTH}
      group by service_id, policy
    ) took on took.service_id = p.service_id and took.policy = p.name
    where p.service_id <> ${serviceId}
      and s.ended_at is null
      and p.destination is not null
      and exists (select 1 from ${planChoice} c where c.policy_id = p.id)
  `)
  const running = new Map<string, Running[]>()
  for (const row of answer.rows) {
    const minutes = row.seconds === null ? UNKNOWN_RUN_MINUTES : Math.max(1, Math.ceil(Number(row.seconds) / 60))
    running.set(row.destination, [...running.get(row.destination) ?? [], { startMinute: row.start_minute, minutes, everyDays: row.every_days }])
  }
  const turn = turnOf(serviceId)
  return {
    byDestination: Object.fromEntries([...running].map(([name, policies]) => [name, quietOf(slotLoads(policies), turn)])),
    free: quietOf(slotLoads([]), turn),
  }
}

/** The numbers of the directories of a scan result that the screen needs for the choices of the plan, by host and absolute path. */
export async function numbersOfChoices(db: Executor, scans: PlanScan[], choices: Choice[]): Promise<Map<string, DirectoryRow>> {
  const wanted = new Map<string, { scan: PlanScan, relatives: string[] }>()
  for (const one of choices) {
    const over = scanOver(scans, one.host, one.path)
    const relative = over === undefined ? null : relativePath(over.root, one.path)
    if (over === undefined || relative === null) continue
    const held = wanted.get(over.id) ?? { scan: over, relatives: [] }
    held.relatives.push(relative)
    wanted.set(over.id, held)
  }
  const found = new Map<string, DirectoryRow>()
  for (const { scan: over, relatives } of wanted.values()) {
    for (const row of await directoriesAt(db, over, relatives)) found.set(directoryKey(over.host, row.path), row)
  }
  return found
}

/** The scanned directory itself, as the first row of a tree. */
export async function scannedRow(db: Executor, one: ScanRef): Promise<DirectoryRow | null> {
  const [row] = await directoriesAt(db, one, [SCANNED])
  return row ?? null
}
