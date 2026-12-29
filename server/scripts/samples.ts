/**
 * Samples for looking at the screens in development: a service for every
 * state that a service shows, with runs that end in every way, the
 * destinations that they copy to, a notification target, the scan results
 * and the plans that the screen of the policies shows, links, and hosts
 * whose configuration file is and is not the one that the plan makes.
 *
 * The runs and the scan result are stored through the same functions as a
 * request of `zuke`, with times counted back from now. At the end, the times
 * that the Zuke server wrote when they arrived are set to the times that the
 * hosts sent, so that the samples read as if they had arrived over months.
 * Every sample service
 * has an owner named `zuke-samples`, which is how `remove` finds them. The
 * account that is named on the command line is added as an owner too, so the
 * samples are in its list once it is signed in.
 *
 * The sample destinations and the sample notification target are the ones
 * with the names and the address that are listed here, and `remove` deletes
 * whatever has them.
 *
 * For a development database only: `remove` deletes rows.
 */

import { createHash, randomUUID } from "node:crypto"

import { eq, inArray, sql } from "drizzle-orm"

import { parseRunReport } from "~/api/run-report"
import { storeRun } from "~/api/runs.server"
import { scanLimits, storeScan } from "~/api/scans.server"
import { loadConfig } from "~/config.server"
import { closePool, getDb, getOwnerDb } from "~/db/client.server"
import { destination, event, hostConfig as hostConfigRow, notificationTarget, plan as planRow, run, service, serviceOwner } from "~/db/schema"
import { createDestination, setDestinationClosed } from "~/destinations/destinations.server"
import { type DestinationInput, TIB as ONE_TIB } from "~/destinations/names"
import { createNotificationTarget } from "~/notifications/targets.server"
import { hostConfig } from "~/plan/config"
import type { Plan } from "~/plan/model"
import { savePlan } from "~/plan/plan.server"
import { configFacts } from "~/plan/setup.server"
import { fetchJson, refreshPrices } from "~/prices/store.server"
import { sentCopy } from "~/services/config-diff"
import { cleanAccountName } from "~/services/names"
import { addOwner, createService, saveLinks } from "~/services/services.server"

const USAGE = `usage:
  npm run samples:add -- <account name>
  npm run samples:remove`

const MARK = { sub: "zuke-samples", accountName: "zuke-samples", name: "Samples" }

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const GIB = 1024 ** 3
const TIB = 1024 ** 4

/** The start of today in Japan, which is when the sample hosts run. */
const TODAY = Math.floor((Date.now() + 9 * 60 * MINUTE) / DAY) * DAY - 9 * 60 * MINUTE + 4 * 60 * MINUTE

function instant(time: number): string {
  return new Date(time).toISOString()
}

function snapshotName(time: number): string {
  return instant(time).replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")
}

interface Policy {
  name: string
  every: string
  keep_snapshots: number
  sources: { name: string, path: string }[]
  destination: Record<string, string>
}

const S3 = (name: string) => ({ name, type: "s3", endpoint: `https://${name}.example.jp`, bucket: "zuke", prefix: "<id>" })

const AWS = { name: "aws-glacier-ir", type: "s3", endpoint: "https://s3.ap-northeast-1.amazonaws.com", bucket: "zuke", prefix: "<id>", region: "ap-northeast-1", storage_class: "GLACIER_IR" }

const OLD_NAS = { name: "old-nas", type: "local", path: "/mnt/old-nas/zuke/<id>" }

/**
 * The sample destinations: one of each type, one that takes its prices from
 * the AWS price list, one that no service uses, and one that owners cannot
 * choose any more. The sample services also copy to `my-bucket`, which is not
 * here: a name that nobody registered.
 */
const DESTINATIONS: (DestinationInput & { closed?: boolean })[] = [
  {
    name: "nii-object",
    label: "NII オブジェクトストレージ",
    place: { type: "s3", endpoint: "https://nii-object.example.jp", bucket: "zuke", prefix: null, region: null, storageClass: null },
    capacityBytes: 100 * ONE_TIB,
    prices: { source: "manual", storageYenPerTibMonth: 0, restoreYenPerTib: 0 },
    description: "5 機関の割り当てを使います。\n鍵は、管理者に Slack の #zuke で依頼してください。サービスの置き場ごとに発行します。",
  },
  {
    name: "kashiwa-tape",
    label: "柏の葉 tape (S3)",
    place: { type: "s3", endpoint: "https://kashiwa-tape.example.jp", bucket: "zuke", prefix: null, region: null, storageClass: null },
    capacityBytes: 300 * ONE_TIB,
    prices: { source: "manual", storageYenPerTibMonth: 300, restoreYenPerTib: 0 },
    description: "読み出しに時間がかかります。変わらないデータに向いています。",
  },
  {
    name: "aws-glacier-ir",
    label: "AWS S3 東京 (Glacier Instant Retrieval)",
    place: { type: "s3", endpoint: AWS.endpoint, bucket: AWS.bucket, prefix: null, region: AWS.region, storageClass: AWS.storage_class },
    capacityBytes: null,
    prices: { source: "aws" },
    description: "90 日より早く消すか上書きした object には、残りの期間の料金がかかります。残す期間が 90 日より短いポリシーには向きません。\n鍵は、管理者に依頼してください。",
  },
  {
    name: "nig-ssh",
    label: "遺伝研スパコン (ssh)",
    place: { type: "remote", host: "zuke-nig", path: "/home/zuke/backup" },
    capacityBytes: 50 * ONE_TIB,
    prices: { source: "manual", storageYenPerTibMonth: 0, restoreYenPerTib: 0 },
    description: "DBCLS のホストから写すときに使います。ssh の設定のファイルに、Host zuke-nig を書いてください。",
  },
  {
    name: "old-nas",
    label: "旧 NAS",
    place: { type: "local", path: "/mnt/old-nas/zuke" },
    capacityBytes: 10 * ONE_TIB,
    prices: { source: "manual", storageYenPerTibMonth: 0, restoreYenPerTib: 0 },
    description: "2027 年 3 月に止めます。新しいポリシーには使いません。",
    closed: true,
  },
]

const NOTIFICATION_TARGET = { type: "slack" as const, label: "BSI Slack #zuke-alert", url: "https://hooks.slack.com/services/T00000000/B00000000/zukesamplezukesamplezuke" }

const db = getDb()

interface RunSketch {
  host: string
  policy: string
  policies: Policy[]
  startedAt: number
  status: "running" | "success" | "partial" | "failure" | "skipped"
  minutes?: number
  reason?: string
  currentBytes?: number
  historyBytes?: number
  sentBytes?: number
  unreadable?: number
  changing?: number
  snapshots?: { count: number, oldest: number }
  afterStoppedRun?: boolean
  /** The copy of the configuration file that the run sends, when it is not the one that is written from `policies`. */
  config?: unknown
}

async function send(serviceId: string, sketch: RunSketch): Promise<void> {
  const base = {
    zuke_version: "0.1.0",
    host: sketch.host,
    policy: sketch.policy,
    started_at: instant(sketch.startedAt),
    config: sketch.config ?? { service: { id: serviceId, label: "sample" }, server: { url: "https://zuke.example.jp" }, policies: sketch.policies },
  }
  const finishedAt = instant(sketch.startedAt + (sketch.minutes ?? 30) * MINUTE)
  const sent = Math.round(sketch.sentBytes ?? 0)
  const body = sketch.status === "running" || sketch.status === "skipped"
    ? { ...base, status: sketch.status }
    : sketch.status === "failure"
      ? { ...base, status: sketch.status, finished_at: finishedAt, reason: sketch.reason }
      : {
          ...base,
          status: sketch.status,
          finished_at: finishedAt,
          ...(sketch.reason === undefined ? {} : { reason: sketch.reason }),
          snapshot: snapshotName(sketch.startedAt),
          after_stopped_run: sketch.afterStoppedRun ?? false,
          changes: { new: 120, changed: 34, removed: 5, unchanged: 114_380 },
          sent: { files: 154, bytes: sent },
          problems: { unreadable: sketch.unreadable ?? 0, changing: sketch.changing ?? 0, name_too_long: 0, missing_at_destination: 0 },
          history_added: { files: 39, bytes: Math.round(sent * 0.4) },
          current: { files: 114_534, bytes: Math.round(sketch.currentBytes ?? 0) },
          history: { files: 1170, bytes: Math.round(sketch.historyBytes ?? 0) },
          snapshots: { count: sketch.snapshots?.count ?? 1, oldest: snapshotName(sketch.snapshots?.oldest ?? sketch.startedAt), newest: snapshotName(sketch.startedAt) },
        }
  const parsed = parseRunReport(body)
  if (!parsed.ok) throw new Error(parsed.message)
  await storeRun(db, serviceId, randomUUID(), parsed.report)
}

interface HistoryOf {
  count: number
  step: number
  ago?: number
  currentBytes: number
  dailyBytes: number
  hour?: number
  /** The copy that the newest of the runs sends, when the host runs another file than the one that is written from `policies`. */
  newestConfig?: unknown
  /** What the earlier contents hold after the run that is `index` runs before the newest, when it is not what the policy keeps. */
  historyBytes?: (index: number) => number
}

/** A policy that ran every `step` days for `count` times, the newest one `ago` days ago, growing a little each time. */
async function history(serviceId: string, host: string, policy: Policy, policies: Policy[], more: HistoryOf): Promise<void> {
  const ago = more.ago ?? 0
  for (let index = more.count - 1; index >= 0; index--) {
    const startedAt = TODAY - (ago + index * more.step) * DAY + (more.hour ?? 0) * 60 * MINUTE
    const kept = Math.min(more.count - index, policy.keep_snapshots)
    await send(serviceId, {
      host,
      policy: policy.name,
      policies,
      startedAt,
      status: "success",
      minutes: 20 + (index * 7) % 25,
      currentBytes: more.currentBytes - index * more.step * more.dailyBytes * 0.1,
      historyBytes: more.historyBytes?.(index) ?? kept * more.step * more.dailyBytes * 0.4,
      sentBytes: more.step * more.dailyBytes,
      changing: index % 9 === 0 ? 2 : 0,
      snapshots: { count: kept, oldest: startedAt - (kept - 1) * more.step * DAY },
      ...(index === 0 && more.newestConfig !== undefined ? { config: more.newestConfig } : {}),
    })
  }
}

/** A directory of a sample tree: the files directly in it, and the directories under it. */
interface Dir {
  name: string
  /** The files directly in the directory: how many, their size in bytes, and the bytes that change in a day. */
  own?: [files: number, size: number, daily: number]
  /** What `zuke scan` could not read directly in the directory. */
  unreadable?: number
  under?: Dir[]
}

interface Line {
  path: string
  files: number
  size: number
  changed: { "1d": number, "7d": number, "30d": number }
  small?: { files: number, size: number }
  unreadable?: number
}

/** The lines of a tree as `zuke scan` writes them: a directory after the directories under it, each with everything under it added up. */
function linesOf(dir: Dir, path: string, small: boolean): Line[] {
  const [files, size, daily] = dir.own ?? [0, 0, 0]
  const under = (dir.under ?? []).map((one) => linesOf(one, path === "." ? one.name : `${path}/${one.name}`, small))
  const tops = under.flatMap((lines) => lines.at(-1) ?? [])
  const sum = (pick: (line: Line) => number, own: number): number => Math.round(tops.reduce((total, line) => total + pick(line), own))
  // Six of ten files are small ones of 20 KiB, as far as the size of the directory has room for them.
  const smallFiles = Math.min(Math.round(files * 0.6), Math.floor(size / (20 * 1024)))
  const line: Line = {
    path,
    files: sum((one) => one.files, files),
    size: sum((one) => one.size, size),
    changed: {
      "1d": sum((one) => one.changed["1d"], Math.min(size, daily)),
      "7d": sum((one) => one.changed["7d"], Math.min(size, daily * 6)),
      "30d": sum((one) => one.changed["30d"], Math.min(size, daily * 22)),
    },
    ...(small ? { small: { files: sum((one) => one.small?.files ?? 0, smallFiles), size: sum((one) => one.small?.size ?? 0, smallFiles * 20 * 1024) } } : {}),
  }
  const unreadable = sum((one) => one.unreadable ?? 0, dir.unreadable ?? 0)
  return [...under.flat(), unreadable > 0 ? { ...line, unreadable } : line]
}

/**
 * Stores a scan result of `tree` as the directory `root` of `host`, scanned
 * `ago` days ago. `small: false` is a result of a `zuke` that does not count
 * the small files.
 */
async function scanned(serviceId: string, host: string, root: string, tree: Omit<Dir, "name">, more: { ago?: number, small?: boolean } = {}): Promise<void> {
  const lines = [
    JSON.stringify({ zuke_scan: 1, zuke_version: "0.1.0", host, root, scanned_at: instant(TODAY - (more.ago ?? 3) * DAY).replace(/\.\d+Z$/, "Z") }),
    ...linesOf({ ...tree, name: "." }, ".", more.small ?? true).map((line) => JSON.stringify(line)),
  ]
  const source = (async function* () {
    for (const line of lines) yield await Promise.resolve(line)
  })()
  await storeScan(db, serviceId, source, createHash("sha256").update(lines.join("\n")).digest("hex"), scanLimits(100_000))
}

/** Saves `plan` as the plan of the service, as an owner does on the screen of the policies. */
async function planned(serviceId: string, plan: Plan): Promise<void> {
  const outcome = await savePlan(db, MARK, serviceId, 0, plan)
  if (!outcome.saved) throw new Error(`the sample plan was not saved: ${JSON.stringify(outcome)}`)
}

/**
 * The copy that `zuke run` sends from a host that has the configuration file
 * that the Zuke server puts out for it now: the host runs what the plan says.
 */
async function putOut(serviceId: string, host: string): Promise<Record<string, unknown>> {
  const read = await configFacts(db, { id: serviceId, label: "sample" }, { url: loadConfig(process.env).publicUrl, token: "" })
  const config = read === null ? null : hostConfig(read.facts, host)
  if (config === null) throw new Error(`the sample plan has no configuration file for the host ${host}`)
  return sentCopy(config) as Record<string, unknown>
}

/** Says that the plan of the service was saved `ago` days ago: the copies that arrived since are of runs after the save. */
async function savedAgo(serviceId: string, ago: number): Promise<void> {
  await db.update(planRow).set({ savedAt: new Date(Date.now() - ago * DAY) }).where(eq(planRow.serviceId, serviceId))
}

/** A policy of a sample plan. The id is the name: a sample plan is saved once. */
function policy(name: string, slot: number, everyDays: number, keepSnapshots: number, destination: string | null, startMinute: number): Plan["policies"][number] {
  return { id: name, name, everyDays, keepSnapshots, destination, startMinute, weekday: everyDays === 7 ? 0 : null, slot, maxRemoved: null, lockFile: "", credentialsFile: "" }
}

/** A command of a sample plan, for the runs of the policy of that name, or of every policy. */
function before(policy: string | null, line: string, more: { cwd?: string, env?: string, timeout?: string } = {}): Plan["commands"][number] {
  return { id: `${policy ?? ""} ${line}`, policy, line, cwd: more.cwd ?? "", env: more.env ?? "", timeout: more.timeout ?? "" }
}

async function add(accountName: string): Promise<void> {
  const make = async (label: string, backup = true): Promise<string> => {
    const id = await createService(db, MARK, { label, backup })
    await addOwner(db, MARK, { id, label }, accountName)
    return id
  }

  // The plans name the destinations, so the destinations come first.
  for (const { closed, ...input } of DESTINATIONS) {
    await createDestination(db, MARK, input)
    if (closed === true) await setDestinationClosed(db, MARK, input.name, true)
  }

  // Every policy succeeds; one host, three destinations, and a policy that was renamed.
  // The host runs the file that the plan makes, and the service has links.
  const humandbs = await make("humandbs-production")
  await saveLinks(db, humandbs, [
    { name: "戻す手順", url: "https://github.com/example/humandbs/blob/main/docs/restore.md" },
    { name: "repository", url: "https://github.com/example/humandbs" },
    { name: "監視の dashboard", url: "https://grafana.example.jp/d/humandbs/overview?orgId=1&from=now-7d" },
  ])
  const daily: Policy = { name: "daily", every: "1d", keep_snapshots: 30, sources: [{ name: "dump", path: "/data/humandbs/backup/db" }, { name: "uploads", path: "/data/humandbs/uploads" }], destination: S3("nii-object") }
  const weekly: Policy = { name: "weekly", every: "7d", keep_snapshots: 8, sources: [{ name: "runs", path: "/data/humandbs/runs" }], destination: S3("kashiwa-tape") }
  const monthly: Policy = { name: "monthly", every: "31d", keep_snapshots: 12, sources: [{ name: "archive", path: "/data/humandbs/archive" }], destination: AWS }
  const former: Policy = { ...weekly, name: "every-3-days", every: "3d", keep_snapshots: 10 }
  // The tree of the screen of the policies: a directory with more directories under it than one page shows,
  // one that the scan could not read all of, and one that the plan chose and a later scan does not have.
  const batches: Dir[] = Array.from({ length: 314 }, (_, index) => ({ name: `batch-${String(index + 1).padStart(4, "0")}`, own: [3000, (4 + index % 7) * GIB, 0.003 * GIB] }))
  const humandbsTree = (withOldExports: boolean): Omit<Dir, "name"> => ({
    own: [12, 40 * 1024, 0],
    under: [
      { name: "backup", under: [{ name: "db", own: [30, 120 * GIB, 120 * GIB] }] },
      { name: "cache", own: [400_000, 800 * GIB, 50 * GIB] },
      { name: "logs", own: [9000, 120 * GIB, 1 * GIB] },
      ...(withOldExports ? [{ name: "old-exports", own: [2000, 40 * GIB, 0] } satisfies Dir] : []),
      { name: "runs", under: [{ name: "2025", own: [40_000, 3.0 * TIB, 0] }, { name: "2026", own: [40_000, 2.2 * TIB, 20 * GIB] }] },
      { name: "uploads", under: [{ name: "private", own: [200_000, 0.3 * TIB, 0.5 * GIB], unreadable: 12 }, { name: "public", under: batches }] },
    ],
  })
  await scanned(humandbs, "a014", "/data/humandbs", humandbsTree(true), { ago: 6 })
  // An older and narrower scan under the same directory: the newer one is in use.
  await scanned(humandbs, "a014", "/data/humandbs/uploads", { under: [{ name: "private", own: [190_000, 0.29 * TIB, 0.5 * GIB] }, { name: "public", own: [900_000, 2.2 * TIB, 1 * GIB] }] }, { ago: 12 })
  // Another directory of the same host has a tree of its own.
  await scanned(humandbs, "a014", "/home/humandbs/backup", { under: [{ name: "config", own: [200, 2 * 1024 * 1024, 0] }, { name: "dump", own: [38, 212 * GIB, 30 * GIB] }] })
  await planned(humandbs, {
    policies: [
      // Two other services start at the same destination at two o'clock too.
      policy("daily", 1, 1, 30, "nii-object", 2 * 60),
      // Each of the values that the open row of a policy has, on one policy or another.
      { ...policy("weekly", 2, 7, 8, "kashiwa-tape", 1 * 60 + 10), maxRemoved: 80, lockFile: "/var/lock/humandbs/zuke-weekly.lock" },
      { ...policy("monthly", 3, 31, 12, "aws-glacier-ir", 4 * 60 + 20), credentialsFile: "/home/humandbs/.config/zuke/aws.credentials" },
    ],
    // One for every policy, two for one policy with a pipe in the second, and one with every value typed.
    commands: [
      before(null, "/home/humandbs/bin/wait-for-batch.sh"),
      before("daily", "pg_dump -Fc humandbs > /data/humandbs/backup/db/humandbs.dump", { env: "TZ=Asia/Tokyo\nPGHOST=localhost", timeout: "2h" }),
      before("daily", "mysqldump --all-databases | gzip > /home/humandbs/backup/dump/all.sql.gz"),
      before("weekly", "find logs -name '*.tmp' -delete", { cwd: "/data/humandbs", timeout: "30m" }),
    ],
    choices: [
      { host: "a014", path: "/data/humandbs/backup/db", policy: "daily" },
      { host: "a014", path: "/data/humandbs/uploads", policy: "daily" },
      { host: "a014", path: "/data/humandbs/runs", policy: "weekly" },
      { host: "a014", path: "/data/humandbs/runs/2025", policy: "monthly" },
      { host: "a014", path: "/data/humandbs/logs", policy: "weekly" },
      { host: "a014", path: "/data/humandbs/old-exports", policy: "weekly" },
      { host: "a014", path: "/home/humandbs/backup/dump", policy: "daily" },
    ],
  })
  await savedAgo(humandbs, 30)
  // The newest scan does not have `old-exports` any more.
  await scanned(humandbs, "a014", "/data/humandbs", humandbsTree(false))
  await history(humandbs, "a014", former, [daily, former], { count: 6, step: 3, ago: 70, currentBytes: 0.9 * TIB, dailyBytes: 4 * GIB })
  await history(humandbs, "a014", monthly, [daily, weekly, monthly], { count: 3, step: 30, ago: 5, currentBytes: 3.0 * TIB, dailyBytes: 0.2 * GIB, hour: 2 })
  await history(humandbs, "a014", weekly, [daily, weekly, monthly], { count: 8, step: 7, ago: 2, currentBytes: 2.3 * TIB, dailyBytes: 20 * GIB, hour: 1 })
  // The newest run of the host sends the file that the plan makes: the copy is the same as the plan.
  await history(humandbs, "a014", daily, [daily, weekly, monthly], { count: 64, step: 1, currentBytes: 2.6 * TIB, dailyBytes: 2.5 * GIB, newestConfig: await putOut(humandbs, "a014") })
  await send(humandbs, { host: "a014", policy: "daily", policies: [daily, weekly, monthly], startedAt: TODAY - 12 * DAY + 5 * MINUTE, status: "skipped" })
  await send(humandbs, { host: "a014", policy: "daily", policies: [daily, weekly, monthly], startedAt: TODAY - 20 * DAY - 6 * 60 * MINUTE, status: "running" })
  await send(humandbs, {
    host: "a014",
    policy: "daily",
    policies: [daily, weekly, monthly],
    startedAt: TODAY - 9 * DAY + 12 * 60 * MINUTE,
    status: "partial",
    minutes: 31,
    unreadable: 3,
    currentBytes: 2.58 * TIB,
    historyBytes: 29 * GIB,
    sentBytes: 2.1 * GIB,
    snapshots: { count: 30, oldest: TODAY - 38 * DAY },
  })

  // The newest two runs failed. The owner changed how many snapshots the plan keeps and did not replace
  // the file on the host: one value differs. An older host that the plan does not have still has its copy.
  const search = await make("search-production")
  await saveLinks(db, search, [{ name: "運用の手順", url: "https://wiki.example.jp/search/operations" }])
  const searchDaily: Policy = { name: "daily", every: "1d", keep_snapshots: 14, sources: [{ name: "index", path: "/srv/search/index" }], destination: S3("nii-object") }
  await scanned(search, "search01", "/srv/search", { under: [{ name: "index", own: [8200, 1.2 * TIB, 3.4 * GIB] }, { name: "tmp", own: [300, 14 * GIB, 6 * GIB] }] })
  await planned(search, {
    policies: [policy("daily", 1, 1, 30, "nii-object", 2 * 60)],
    choices: [{ host: "search01", path: "/srv/search/index", policy: "daily" }],
    commands: [],
  })
  await savedAgo(search, 10)
  const searchPut = await putOut(search, "search01")
  const searchOnHost = { ...searchPut, policies: (searchPut.policies as Record<string, unknown>[]).map((one) => ({ ...one, keep_snapshots: 14 })) }
  await history(search, "search00", searchDaily, [searchDaily], { count: 5, step: 1, ago: 40, currentBytes: 1.1 * TIB, dailyBytes: 3 * GIB })
  await history(search, "search01", searchDaily, [searchDaily], { count: 20, step: 1, ago: 2, currentBytes: 1.2 * TIB, dailyBytes: 3.4 * GIB })
  for (const ago of [1, 0]) {
    await send(search, {
      host: "search01",
      policy: "daily",
      policies: [searchDaily],
      startedAt: TODAY - ago * DAY,
      status: "failure",
      minutes: 4,
      reason: "zuke: copy to the destination nii-object: put current/index/segments_8k2.cfs: connection reset by peer (after 4 retries)",
      config: searchOnHost,
    })
  }

  // Three hosts. One runs the file that the plan makes and could not read some files. One runs a file
  // that was written by hand before the plan. One has a policy in the plan and has not run yet.
  // The plan holds more than the destination has room for.
  const archive = await make("archive-db")
  const archiveDaily: Policy = { name: "daily", every: "1d", keep_snapshots: 30, sources: [{ name: "data", path: "/data/archive" }], destination: S3("kashiwa-tape") }
  await scanned(archive, "arc1", "/data/archive", { under: [{ name: "current", own: [2_100_000, 250 * TIB, 3 * TIB] }, { name: "staging", own: [40_000, 6 * TIB, 2 * TIB] }] })
  await scanned(archive, "arc2", "/data/archive", { under: [{ name: "current", own: [240_000, 21.4 * TIB, 26 * GIB] }] })
  await scanned(archive, "arc3", "/data/archive", { under: [{ name: "current", own: [12_000, 40 * GIB, 0.2 * GIB] }] })
  await planned(archive, {
    policies: [policy("daily", 1, 1, 30, "kashiwa-tape", 2 * 60 + 30), policy("daily-arc2", 2, 1, 30, "kashiwa-tape", 3 * 60), policy("daily-arc3", 3, 1, 30, "kashiwa-tape", 3 * 60 + 30)],
    choices: [
      { host: "arc1", path: "/data/archive/current", policy: "daily" },
      { host: "arc2", path: "/data/archive/current", policy: "daily-arc2" },
      { host: "arc3", path: "/data/archive/current", policy: "daily-arc3" },
    ],
    // A command for every policy is in the configuration files of all the hosts.
    commands: [before(null, "/opt/archive/bin/flush.sh", { timeout: "10m" })],
  })
  await savedAgo(archive, 3)
  const arc1Put = await putOut(archive, "arc1")
  await history(archive, "arc1", archiveDaily, [archiveDaily], { count: 12, step: 1, ago: 1, currentBytes: 20.4 * TIB, dailyBytes: 26 * GIB })
  await history(archive, "arc2", archiveDaily, [archiveDaily], { count: 12, step: 1, currentBytes: 21.4 * TIB, dailyBytes: 26 * GIB })
  await send(archive, { host: "arc1", policy: "daily", policies: [archiveDaily], startedAt: TODAY, status: "partial", minutes: 95, unreadable: 12, currentBytes: 20.4 * TIB, historyBytes: 120 * GIB, sentBytes: 25 * GIB, snapshots: { count: 13, oldest: TODAY - 12 * DAY }, config: arc1Put })

  // A run is going on. The owner kept fewer snapshots some days ago, and the copy got smaller.
  // The plan was saved after the newest copy arrived: the file on the host is the one from before.
  const submission = await make("submission-production")
  const submissionDaily: Policy = { name: "daily", every: "1d", keep_snapshots: 7, sources: [{ name: "dump", path: "/home/submission/backup" }], destination: S3("nii-object") }
  await history(submission, "sub-app1", submissionDaily, [submissionDaily], {
    count: 16,
    step: 1,
    ago: 1,
    currentBytes: 109.3 * GIB,
    dailyBytes: 1.1 * GIB,
    historyBytes: (index) => (index >= 4 ? 13.2 : 3.1) * GIB,
  })
  await send(submission, { host: "sub-app1", policy: "daily", policies: [submissionDaily], startedAt: Date.now() - 20 * MINUTE, status: "running" })

  await scanned(submission, "sub-app1", "/home/submission", { under: [{ name: "backup", own: [420, 109.3 * GIB, 1.1 * GIB] }, { name: "app", own: [61_000, 3.2 * GIB, 0] }] })
  await planned(submission, {
    policies: [policy("daily", 1, 1, 7, "nii-object", 2 * 60 + 10)],
    choices: [{ host: "sub-app1", path: "/home/submission/backup", policy: "daily" }],
    commands: [],
  })

  // Registered and scanned, by a `zuke` that does not count the small files. No plan yet, and nothing was copied.
  const wiki = await make("wiki")
  await scanned(wiki, "wiki01", "/var/lib/wiki", { under: [{ name: "attachments", own: [84_000, 61 * GIB, 0.2 * GIB] }, { name: "db-dump", own: [7, 9 * GIB, 9 * GIB] }, { name: "sessions", own: [12_000, 0.4 * GIB, 0.4 * GIB] }] }, { small: false })

  // Copies to a destination that nobody registered, with a file written by hand: no plan to compare the copy with.
  const notebook = await make("lab-notebook")
  const notebookDaily: Policy = { name: "daily", every: "1d", keep_snapshots: 7, sources: [{ name: "notes", path: "/srv/notebook" }], destination: S3("my-bucket") }
  await history(notebook, "note1", notebookDaily, [notebookDaily], { count: 4, step: 1, currentBytes: 1.2 * GIB, dailyBytes: 0.01 * GIB })

  // Not backed up.
  await make("viewer-production", false)

  // Ended some time after its last run.
  const old = await make("old-portal")
  const oldDaily: Policy = { name: "daily", every: "1d", keep_snapshots: 7, sources: [{ name: "data", path: "/var/portal" }], destination: OLD_NAS }
  await history(old, "portal0", oldDaily, [oldDaily], { count: 5, step: 1, ago: 90, currentBytes: 12.4 * GIB, dailyBytes: 0.05 * GIB })
  await db.update(service).set({ endedAt: new Date(TODAY - 80 * DAY) }).where(eq(service.id, old))

  // Ended three days ago, and the crontab of its host still has the line: runs go on arriving.
  const legacy = await make("legacy-batch")
  const legacyDaily: Policy = { name: "daily", every: "1d", keep_snapshots: 14, sources: [{ name: "out", path: "/srv/batch/out" }], destination: OLD_NAS }
  await history(legacy, "batch2", legacyDaily, [legacyDaily], { count: 24, step: 1, currentBytes: 86 * GIB, dailyBytes: 0.9 * GIB })
  await db.update(service).set({ endedAt: new Date(TODAY - 3 * DAY + 10 * 60 * MINUTE) }).where(eq(service.id, legacy))

  // The Zuke server wrote the time of now on everything as it arrived. A sample reads as if each run
  // had arrived when its host sent it: which runs arrived after a service ended, and which copy
  // arrived after a plan was saved, are told by these times.
  const samples = db.select({ id: serviceOwner.serviceId }).from(serviceOwner).where(eq(serviceOwner.accountName, MARK.accountName))
  await db.update(run).set({ receivedAt: sql`${run.startedAt} + interval '1 second'`, resultReceivedAt: sql`${run.finishedAt}` }).where(inArray(run.serviceId, samples))
  await db.update(hostConfigRow).set({ receivedAt: sql`${hostConfigRow.startedAt} + interval '1 second'` }).where(inArray(hostConfigRow.serviceId, samples))

  await createNotificationTarget(db, MARK, NOTIFICATION_TARGET)
  // The prices of the sample that takes them from AWS. Without the internet, the screens show the defaults.
  await refreshPrices(db, fetchJson)
}

async function remove(): Promise<number> {
  const marked = await db.select({ id: serviceOwner.serviceId }).from(serviceOwner).where(eq(serviceOwner.accountName, MARK.accountName))
  const ids = marked.map((one) => one.id)
  if (ids.length > 0) await db.delete(service).where(inArray(service.id, ids))
  const names = DESTINATIONS.map((one) => one.name)
  await db.delete(destination).where(inArray(destination.name, names))
  const targets = await db.delete(notificationTarget).where(eq(notificationTarget.url, NOTIFICATION_TARGET.url)).returning({ id: notificationTarget.id })
  // Only the owner of the schema can remove a record.
  await getOwnerDb().delete(event).where(inArray(event.subjectId, [...ids, ...names, ...targets.map((one) => one.id)]))
  return ids.length
}

const [command, typed, ...rest] = process.argv.slice(2)
const accountName = typed === undefined ? null : cleanAccountName(typed)

if (process.env.NODE_ENV === "production") {
  console.error("the samples are for a development database only")
  process.exitCode = 1
} else if (command === "add" && accountName !== null && rest.length === 0) {
  const removed = await remove()
  await add(accountName)
  console.log(`${removed > 0 ? "replaced" : "added"} the samples; ${accountName} sees them once signed in`)
} else if (command === "remove" && typed === undefined) {
  console.log(`removed ${await remove()} samples`)
} else {
  console.error(USAGE)
  process.exitCode = 1
}

await closePool()
