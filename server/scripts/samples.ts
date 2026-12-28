/**
 * Samples for looking at the screens in development: a service for every
 * state that a service shows, with runs that end in every way, the
 * destinations that they copy to, and a notification target.
 *
 * The runs and the scan result are stored through the same functions as a
 * request of `zuke`, with times counted back from now. Every sample service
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

import { eq, inArray } from "drizzle-orm"

import { parseRunReport } from "~/api/run-report"
import { storeRun } from "~/api/runs.server"
import { scanLimits, storeScan } from "~/api/scans.server"
import { closePool, getDb, getOwnerDb } from "~/db/client.server"
import { destination, event, notificationTarget, service, serviceOwner } from "~/db/schema"
import { createDestination, setDestinationClosed } from "~/destinations/destinations.server"
import { type DestinationInput, TIB as ONE_TIB } from "~/destinations/names"
import { createNotificationTarget } from "~/notifications/targets.server"
import { fetchJson, refreshPrices } from "~/prices/store.server"
import { cleanAccountName } from "~/services/names"
import { addOwner, createService } from "~/services/services.server"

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
}

async function send(serviceId: string, sketch: RunSketch): Promise<void> {
  const base = {
    zuke_version: "0.1.0",
    host: sketch.host,
    policy: sketch.policy,
    started_at: instant(sketch.startedAt),
    config: { service: { id: serviceId, label: "sample" }, server: { url: "https://zuke.example.jp" }, policies: sketch.policies },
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

/** A policy that ran every `step` days for `count` times, the newest one `ago` days ago, growing a little each time. */
async function history(serviceId: string, host: string, policy: Policy, policies: Policy[], more: { count: number, step: number, ago?: number, currentBytes: number, dailyBytes: number, hour?: number }): Promise<void> {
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
      historyBytes: kept * more.step * more.dailyBytes * 0.4,
      sentBytes: more.step * more.dailyBytes,
      changing: index % 9 === 0 ? 2 : 0,
      snapshots: { count: kept, oldest: startedAt - (kept - 1) * more.step * DAY },
    })
  }
}

async function scanned(serviceId: string, host: string, root: string, directories: [string, number, number][]): Promise<void> {
  const lines = [
    JSON.stringify({ zuke_scan: 1, zuke_version: "0.1.0", host, root, scanned_at: instant(TODAY - 3 * DAY).replace(/\.\d+Z$/, "Z") }),
    ...directories.map(([path, size, daily]) => JSON.stringify({
      path,
      files: Math.max(1, Math.round(size / (40 * 1024 * 1024))),
      size: Math.round(size),
      changed: { "1d": Math.round(daily), "7d": Math.round(daily * 6), "30d": Math.round(daily * 22) },
    })),
  ]
  const source = (async function* () {
    for (const line of lines) yield await Promise.resolve(line)
  })()
  await storeScan(db, serviceId, source, createHash("sha256").update(lines.join("\n")).digest("hex"), scanLimits(1000))
}

async function add(accountName: string): Promise<void> {
  const make = async (label: string, backup = true): Promise<string> => {
    const id = await createService(db, MARK, { label, backup })
    await addOwner(db, MARK, { id, label }, accountName)
    return id
  }

  // Every policy succeeds; one host, three destinations, and a policy that was renamed.
  const humandbs = await make("humandbs-production")
  const daily: Policy = { name: "daily", every: "1d", keep_snapshots: 30, sources: [{ name: "dump", path: "/data/humandbs/backup/db" }, { name: "uploads", path: "/data/humandbs/uploads" }], destination: S3("nii-object") }
  const weekly: Policy = { name: "weekly", every: "7d", keep_snapshots: 8, sources: [{ name: "runs", path: "/data/humandbs/runs" }], destination: S3("kashiwa-tape") }
  const monthly: Policy = { name: "monthly", every: "30d", keep_snapshots: 12, sources: [{ name: "archive", path: "/data/humandbs/archive" }], destination: AWS }
  const former: Policy = { ...weekly, name: "every-3-days", every: "3d", keep_snapshots: 10 }
  await history(humandbs, "a014", former, [daily, former], { count: 6, step: 3, ago: 70, currentBytes: 0.9 * TIB, dailyBytes: 4 * GIB })
  await history(humandbs, "a014", monthly, [daily, weekly, monthly], { count: 3, step: 30, ago: 5, currentBytes: 3.0 * TIB, dailyBytes: 0.2 * GIB, hour: 2 })
  await history(humandbs, "a014", weekly, [daily, weekly, monthly], { count: 8, step: 7, ago: 2, currentBytes: 2.3 * TIB, dailyBytes: 20 * GIB, hour: 1 })
  await history(humandbs, "a014", daily, [daily, weekly, monthly], { count: 64, step: 1, currentBytes: 2.6 * TIB, dailyBytes: 2.5 * GIB })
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
  await scanned(humandbs, "a014", "/data/humandbs", [
    ["backup/db", 0.5 * GIB, 0.5 * GIB],
    ["backup", 0.5 * GIB, 0.5 * GIB],
    ["uploads/public", 2.3 * TIB, 1 * GIB],
    ["uploads/private", 0.3 * TIB, 1 * GIB],
    ["uploads", 2.6 * TIB, 2 * GIB],
    ["runs/2025", 3.0 * TIB, 0],
    ["runs/2026", 2.2 * TIB, 20 * GIB],
    ["runs", 5.2 * TIB, 20 * GIB],
    ["logs", 120 * GIB, 1 * GIB],
    ["cache", 800 * GIB, 50 * GIB],
    [".", 8.72 * TIB, 73.5 * GIB],
  ])

  // The newest two runs failed.
  const search = await make("search-production")
  const searchDaily: Policy = { name: "daily", every: "1d", keep_snapshots: 14, sources: [{ name: "index", path: "/srv/search/index" }], destination: S3("nii-object") }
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
    })
  }

  // One host of two could not read some files.
  const archive = await make("archive-db")
  const archiveDaily: Policy = { name: "daily", every: "1d", keep_snapshots: 30, sources: [{ name: "data", path: "/data/archive" }], destination: S3("kashiwa-tape") }
  await history(archive, "arc1", archiveDaily, [archiveDaily], { count: 12, step: 1, ago: 1, currentBytes: 20.4 * TIB, dailyBytes: 26 * GIB })
  await history(archive, "arc2", archiveDaily, [archiveDaily], { count: 12, step: 1, currentBytes: 21.4 * TIB, dailyBytes: 26 * GIB })
  await send(archive, { host: "arc1", policy: "daily", policies: [archiveDaily], startedAt: TODAY, status: "partial", minutes: 95, unreadable: 12, currentBytes: 20.4 * TIB, historyBytes: 120 * GIB, sentBytes: 25 * GIB, snapshots: { count: 13, oldest: TODAY - 12 * DAY } })

  // A run is going on.
  const submission = await make("submission-production")
  const submissionDaily: Policy = { name: "daily", every: "1d", keep_snapshots: 30, sources: [{ name: "dump", path: "/home/submission/backup" }], destination: S3("nii-object") }
  await history(submission, "sub-app1", submissionDaily, [submissionDaily], { count: 9, step: 1, ago: 1, currentBytes: 109.3 * GIB, dailyBytes: 1.1 * GIB })
  await send(submission, { host: "sub-app1", policy: "daily", policies: [submissionDaily], startedAt: Date.now() - 20 * MINUTE, status: "running" })

  // Registered, and nothing was sent.
  await make("wiki")

  // Copies to a destination that nobody registered.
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

  for (const { closed, ...input } of DESTINATIONS) {
    await createDestination(db, MARK, input)
    if (closed === true) await setDestinationClosed(db, MARK, input.name, true)
  }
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
