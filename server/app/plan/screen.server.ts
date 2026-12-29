/**
 * Everything that the screen of the policies is given when it opens: the
 * scan results and the open part of their trees, the plan, the destinations
 * with what they hold and cost, and the quiet times.
 *
 * **A tree is handed over in parts.** A scan result has up to a million
 * directories. The screen gets the directories directly under each scanned
 * directory, and what leads down to the directories that have a choice, and
 * asks for the directories under any other one when the owner opens it.
 */

import type { Executor } from "~/db/client.server"
import { listDestinations } from "~/destinations/destinations.server"
import { awsClassOf } from "~/destinations/prices"
import { priceListViews, priceRegionOf, type PricesRead, pricesFor } from "~/destinations/read.server"
import { usageByDestination } from "~/destinations/usage.server"
import { actualChanges } from "~/estimate/actual.server"
import type { Pricing } from "~/estimate/cost"
import { MIN_OBJECT_BYTES, MIN_STORAGE_DAYS } from "~/prices/storage-classes"

import { type Choice, directoryKey, type Policy } from "./model"
import { FIRST_POLICIES, WEEKLY } from "./names"
import { compareByBytes, relativeParent, relativePath, SCANNED } from "./paths"
import { directoriesAt, directoriesUnder, heldByService, numbersOfChoices, type PlanScan, quietTimes, readPlan, scanOver, scansForPlan } from "./plan.server"
import { quietFor, type QuietTimes, suggestedMinute } from "./schedule"
import { type DirectoryRow, PAGE, type PlanDestination, type PlanScreen, type PlanTree, type TreeBranch } from "./screen-data"

/** The directories of one tree that are handed over open. A plan can have a thousand choices, each many directories deep. */
const OPEN_AT_MOST = 200

function pricingOf(one: Awaited<ReturnType<typeof listDestinations>>[number], read: PricesRead): Pricing | null {
  if (one.prices.source === "manual") {
    return { source: "manual", storageYenPerTibMonth: one.prices.storageYenPerTibMonth, restoreYenPerTib: one.prices.restoreYenPerTib }
  }
  const storageClass = awsClassOf(one.place)
  const region = priceRegionOf(one)
  const aws = region === null ? undefined : read.aws.get(region)?.prices
  if (storageClass === null || aws === undefined) return null
  return {
    source: "aws",
    prices: aws.classes[storageClass],
    transferOut: aws.transferOut,
    minStorageDays: MIN_STORAGE_DAYS[storageClass],
    minObjectBytes: MIN_OBJECT_BYTES[storageClass],
    yenPerUsd: read.rate.yenPerUsd,
  }
}

function byRelative(a: DirectoryRow, b: DirectoryRow): number {
  return compareByBytes(a.relative, b.relative)
}

/** The first page of the directories under `parent`, with the rows `pinned` among them when they are on a later page. */
async function branchOf(db: Executor, scan: PlanScan, parent: string, pinned: string[]): Promise<TreeBranch> {
  const page = await directoriesUnder(db, scan, parent, { offset: 0, limit: PAGE })
  const have = new Set(page.rows.map((row) => row.relative))
  const missing = pinned.filter((relative) => !have.has(relative))
  const more = missing.length === 0 ? [] : await directoriesAt(db, scan, missing)
  return { rows: [...page.rows, ...more].sort(byRelative), total: page.total, totalSize: page.totalSize, next: PAGE }
}

/** The tree of a scan result, open down to the directories that have a choice. */
async function treeOf(db: Executor, scan: PlanScan, choices: Choice[]): Promise<PlanTree | null> {
  const [top] = await directoriesAt(db, scan, [SCANNED])
  if (top === undefined) return null

  // Each directory to open, with the directories under it that lead to a choice.
  const open = new Map<string, Set<string>>([[SCANNED, new Set()]])
  for (const one of choices) {
    if (one.host !== scan.host) continue
    const relative = relativePath(scan.root, one.path)
    if (relative === null) continue
    const way: [above: string, below: string][] = []
    for (let below = relative, above = relativeParent(below); above !== null; below = above, above = relativeParent(above)) way.push([above, below])
    // The way to a choice is opened whole or not at all: a directory that is open under one that is closed is not seen.
    if (open.size + way.filter(([above]) => !open.has(above)).length > OPEN_AT_MOST) continue
    for (const [above, below] of way) open.set(above, (open.get(above) ?? new Set()).add(below))
  }

  const branches: Record<string, TreeBranch> = {}
  for (const [parent, pinned] of open) branches[parent] = await branchOf(db, scan, parent, [...pinned])
  return { scanId: scan.id, host: scan.host, root: scan.root, top, branches }
}

/** The three policies that a service without a plan starts with, each at a time that is quiet for it. */
function firstPolicies(destinations: PlanDestination[], quiet: QuietTimes): Policy[] {
  const open = destinations.filter((one) => !one.closed)
  // With one destination to choose from there is nothing to choose.
  const only = open.length === 1 ? open[0]?.name ?? null : null
  const taken: number[] = []
  return FIRST_POLICIES.map((one, index) => {
    const startMinute = suggestedMinute(quietFor(quiet, only), taken, index)
    taken.push(startMinute)
    return { ...one, id: `new-${index + 1}`, destination: only, startMinute, weekday: one.everyDays === WEEKLY ? 0 : null, slot: index + 1, maxRemoved: null, lockFile: "", credentialsFile: "" }
  })
}

export async function planScreen(db: Executor, serviceId: string): Promise<PlanScreen> {
  const [scans, stored, destinations, usage, held, actual, quiet] = await Promise.all([
    scansForPlan(db, serviceId),
    readPlan(db, serviceId),
    listDestinations(db),
    usageByDestination(db),
    heldByService(db, serviceId),
    actualChanges(db, serviceId),
    quietTimes(db, serviceId),
  ])
  const prices = await pricesFor(db, destinations)
  const shown: PlanDestination[] = destinations.map((one) => ({
    name: one.name,
    label: one.label,
    type: one.place.type,
    closed: one.closedAt !== null,
    capacityBytes: one.capacityBytes,
    usageBytes: usage.get(one.name)?.bytes ?? 0,
    pricing: pricingOf(one, prices),
  }))

  const choices: Choice[] = (stored?.choices ?? []).map((one) => ({ host: one.host, path: one.path, policy: one.policy }))
  const trees: PlanTree[] = []
  for (const scan of scans) {
    if (scan.asideFor !== null) continue
    const tree = await treeOf(db, scan, choices.filter((one) => scanOver(scans, one.host, one.path)?.id === scan.id))
    if (tree !== null) trees.push(tree)
  }
  const chosen = await numbersOfChoices(db, scans, choices)

  return {
    revision: stored?.revision ?? 0,
    saved: stored === null ? null : { at: stored.savedAt.toISOString(), by: stored.savedByName },
    scans: scans.map((one) => ({ ...one, scannedAt: one.scannedAt.toISOString() })),
    trees,
    policies: stored?.policies ?? firstPolicies(shown, quiet),
    choices,
    commands: stored?.commands ?? [],
    chosen: choices.flatMap((one) => {
      const row = chosen.get(directoryKey(one.host, one.path))
      return row === undefined ? [] : [{ ...row, host: one.host }]
    }),
    destinations: shown,
    held,
    actual,
    quiet,
    rate: { yenPerUsd: prices.rate.yenPerUsd, date: prices.rate.date },
    priceLists: priceListViews(prices),
  }
}
