/**
 * The estimates of a whole plan: what each policy copies, and what each
 * destination holds and costs with the policies that copy to it
 * (`docs/estimate.md`).
 *
 * The screen of the policies works this out again whenever the owner changes
 * a value, and the server works it out for the overview: both from the same
 * function, so the two never show different numbers.
 */

import { type Choice, type DirectoryNumbers, hostsOfPolicies, type Plan, type Policy, type Source, sourcesOf } from "~/plan/model"

import { destinationCost, type DestinationCost, type Pricing } from "./cost"
import { type PolicyUsage, policyUsage, totalBytes } from "./usage"

/** What a service holds at a destination under one policy of one host, as its newest run says. */
export interface HeldByPolicy {
  host: string
  policy: string
  destination: string
  bytes: number
}

/** A destination, as far as an estimate needs it. */
export interface DestinationFacts {
  name: string
  /** Null is a destination with no limit. */
  capacityBytes: number | null
  /** What every service holds there, in bytes, as their runs say. */
  usageBytes: number
  /** Null when the prices cannot be worked out. */
  pricing: Pricing | null
}

export interface PolicyEstimate {
  policy: Policy
  /** The hosts whose directories the policy copies. More than one is a plan that cannot be saved. */
  hosts: string[]
  usage: PolicyUsage
}

export interface DestinationEstimate {
  name: string
  /** The policies of the plan that copy to it, in the order of the plan. */
  policies: PolicyEstimate[]
  /** What the policies are estimated to hold there, in bytes. */
  plannedBytes: number
  /** What the other services hold there, in bytes. */
  othersBytes: number
  /** What this service holds there under policies that the plan does not have or that copy no directory any more, in bytes. The data stays until an administrator removes it. */
  leftBytes: number
  /** The capacity less everything above. Below zero when the estimate does not fit. Null for a destination with no limit. */
  freeBytes: number | null
  /** Null when the prices cannot be worked out. */
  cost: DestinationCost | null
}

export interface PlanEstimate {
  /** Every policy of the plan, in the order of the plan. */
  policies: PolicyEstimate[]
  /** The destinations that were asked for, in the order that they were given in. */
  destinations: DestinationEstimate[]
  /** The policies that copy a directory and have no destination yet. */
  unplaced: PolicyEstimate[]
  /** What the scanned directories have that no policy copies, in bytes. */
  notCopiedBytes: number
  /** The choices for directories that no scan result in use has. Nothing is known of their sizes. */
  unknown: Choice[]
  /** What each choice covers. */
  sources: Source[]
}

export interface PlanEstimateInput {
  plan: Plan
  /** The scanned directories of the scan results that are in use. */
  scanned: { host: string, path: string }[]
  numbersOf: (host: string, path: string) => DirectoryNumbers | undefined
  destinations: DestinationFacts[]
  held: HeldByPolicy[]
}

export function estimatePlan(input: PlanEstimateInput): PlanEstimate {
  const { plan, destinations, held } = input
  const sources = sourcesOf(plan.choices, input.scanned, input.numbersOf)
  const hosts = hostsOfPolicies(plan.choices)
  const policies: PolicyEstimate[] = plan.policies.map((policy) => ({
    policy,
    hosts: hosts.get(policy.id) ?? [],
    usage: policyUsage(policy, sources.filter((one) => one.policy === policy.id)),
  }))

  const estimates = destinations.map((one): DestinationEstimate => {
    const here = policies.filter((each) => each.policy.destination === one.name)
    const mine = held.filter((row) => row.destination === one.name)
    // What a policy holds that copies nothing any more stays there as well: no run of it will take it away.
    const copying = new Set(here.filter((each) => each.hosts.length > 0).map((each) => each.policy.name))
    const leftBytes = mine.filter((row) => !copying.has(row.policy)).reduce((sum, row) => sum + row.bytes, 0)
    const othersBytes = Math.max(0, one.usageBytes - mine.reduce((sum, row) => sum + row.bytes, 0))
    const plannedBytes = here.reduce((sum, each) => sum + totalBytes(each.usage), 0)
    return {
      name: one.name,
      policies: here,
      plannedBytes,
      othersBytes,
      leftBytes,
      freeBytes: one.capacityBytes === null ? null : one.capacityBytes - othersBytes - leftBytes - plannedBytes,
      cost: one.pricing === null
        ? null
        // A policy that copies no directory is in no configuration file, and never runs.
        : destinationCost(one.pricing, here.filter((each) => each.hosts.length > 0).map((each) => ({ usage: each.usage, terms: each.policy })), othersBytes + leftBytes),
    }
  })

  return {
    policies,
    destinations: estimates,
    unplaced: policies.filter((each) => each.policy.destination === null && each.hosts.length > 0),
    notCopiedBytes: sources.reduce((sum, one) => sum + (one.policy === null ? one.numbers?.size ?? 0 : 0), 0),
    unknown: sources.filter((one) => !one.implied && one.numbers === null).map((one) => ({ host: one.host, path: one.path, policy: one.policy })),
    sources,
  }
}
