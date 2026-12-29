/**
 * The estimates of the plan of a service, as the overview shows them beside
 * what the runs measured (`docs/estimate.md`).
 *
 * **The server works them out**, with the function that the screen of the
 * policies uses in the browser: an administrator who is no owner opens the
 * overview, and is given the estimates and not the plan.
 */

import type { Executor } from "~/db/client.server"
import { estimatePlan } from "~/estimate/plan-estimate"
import { totalBytes } from "~/estimate/usage"
import type { PlannedPair } from "~/services/size-lines"

import { plannedHosts, policiesOfHost } from "./config"
import { directoryKey } from "./model"
import { numbersOfChoices, readPlan, scannedRow, scansForPlan, type StoredPlan } from "./plan.server"

/** What one policy is estimated to hold and to change, on the host whose directories it copies. */
export interface PairEstimate {
  host: string
  /** The name of the policy, which is what a run names it by. */
  policy: string
  /** The latest copy and the earlier contents together, in bytes. */
  totalBytes: number
  /** What changes in a day, in bytes. */
  dailyBytes: number
  /** True when the policy copies a directory that no scan result in use has: the estimate is without it, and is not one to measure against. */
  partial: boolean
}

/** What the overview shows of the plan of a service. */
export interface PlanOverview {
  /** The estimates of the policies that copy a directory. */
  estimates: PairEstimate[]
  /** The policies that copy a directory, each on its host, with the numbers of their colors. */
  pairs: PlannedPair[]
}

/** The estimates and the colors of the policies of the saved plan. Nothing when no owner saved a plan. */
export async function planOverview(db: Executor, serviceId: string): Promise<PlanOverview> {
  const stored = await readPlan(db, serviceId)
  if (stored === null) return { estimates: [], pairs: [] }
  const pairs = plannedHosts(stored.choices).flatMap((host) =>
    policiesOfHost(stored.policies, stored.choices, host).map((policy) => ({ host, policy: policy.name, slot: policy.slot })))
  return { estimates: await estimatesOf(db, serviceId, stored), pairs }
}

/** The estimates of the policies of the saved plan that copy a directory. None when no owner saved a plan. */
export async function pairEstimates(db: Executor, serviceId: string): Promise<PairEstimate[]> {
  return (await planOverview(db, serviceId)).estimates
}

async function estimatesOf(db: Executor, serviceId: string, stored: StoredPlan): Promise<PairEstimate[]> {
  const scans = await scansForPlan(db, serviceId)
  const inUse = scans.filter((one) => one.asideFor === null)
  const choices = stored.choices.map((one) => ({ host: one.host, path: one.path, policy: one.policy }))

  // The numbers that an estimate asks for: the ones of the directories that have a choice, and of the scanned directories.
  const numbers = await numbersOfChoices(db, scans, choices)
  for (const scan of inUse) {
    const row = await scannedRow(db, scan)
    if (row !== null) numbers.set(directoryKey(scan.host, scan.root), row)
  }

  const estimate = estimatePlan({
    plan: { policies: stored.policies, choices, commands: stored.commands },
    scanned: inUse.map((one) => ({ host: one.host, path: one.root })),
    numbersOf: (host, path) => numbers.get(directoryKey(host, path)),
    destinations: [],
    held: [],
  })
  return estimate.policies.flatMap((one) => {
    const [host] = one.hosts
    // A saved plan has no policy that copies the directories of two hosts.
    if (host === undefined || one.hosts.length > 1) return []
    return [{
      host,
      policy: one.policy.name,
      totalBytes: totalBytes(one.usage),
      dailyBytes: one.usage.dailyChangeBytes,
      partial: one.usage.unknownDirectories > 0,
    }]
  })
}
