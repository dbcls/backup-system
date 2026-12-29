/**
 * What the policies of a service are estimated to cost at one destination
 * (`docs/estimate.md`).
 *
 * A destination has its prices in one of two ways. An administrator typed
 * two prices in yen, and the cost is a size times a price. Or the prices are
 * those of a storage class of AWS S3, and the cost has four parts.
 *
 * **Storage is charged by the step that the whole destination is in**, so
 * the cost of this service is what the destination costs with it less what
 * it costs without.
 *
 * **An object that is deleted or written over before the least number of
 * days is charged for the days that are left.** The estimate takes the files
 * that change to be the same ones at every run: the scan does not say which
 * file changes how often, and this is the case that costs the most.
 *
 * **An object smaller than the least size is charged as one of that size.**
 *
 * **Requests**: a file that changed costs one COPY and one PUT, a file larger
 * than a part of an upload one more request for each part, and listing
 * `history/` one request for each thousand objects.
 */

import { tieredCost } from "~/prices/cost"
import type { AwsClassPrices, Tier } from "~/prices/storage-classes"

import type { PolicyUsage, Terms } from "./usage"

const GIB = 1024 ** 3
const TIB = 1024 ** 4

/** A month in days: a twelfth of a year. */
export const DAYS_PER_MONTH = 365.25 / 12

/** The size of one part of an upload of `zuke run`, in bytes. */
const UPLOAD_PART_BYTES = 64 * 1024 * 1024

/** The requests of a run that do not depend on how much changed: the snapshot, the digests, the notice, and the marker put and taken away. */
const FIXED_REQUESTS_PER_RUN = 5

/** How many objects one LIST request returns. */
const OBJECTS_PER_LIST = 1000

export type Pricing =
  | { source: "manual", storageYenPerTibMonth: number, restoreYenPerTib: number }
  | {
    source: "aws"
    prices: AwsClassPrices
    /** USD per GiB sent out of AWS, by steps. */
    transferOut: Tier[]
    /** The days that an object is charged for at least. */
    minStorageDays: number
    /** The size that an object is charged for at least, in bytes. 0 for none. */
    minObjectBytes: number
    yenPerUsd: number
  }

/** One policy at the destination: what it holds, and when it copies. */
export interface PolicyAtDestination {
  usage: PolicyUsage
  terms: Terms
}

export interface DestinationCost {
  /** What the policies cost in a month, in yen. */
  monthlyYen: number
  /** What the month is made of, for prices of AWS. Null for prices that were typed. */
  monthly: {
    storageYen: number
    /** For the objects that go before the least number of days. */
    minDurationYen: number
    /** For the objects under the least size. */
    smallObjectYen: number
    /** True when a scan result did not count the small files, and `smallObjectYen` is the most that it can be. */
    smallIsUpperBound: boolean
    requestYen: number
  } | null
  /** The requests of the first runs, which send every file once, in yen. Null for prices that were typed. */
  firstRunYen: number | null
  /** What taking the whole latest copy out once costs, in yen. */
  restoreYen: number
  restore: { retrievalYen: number, transferYen: number, requestYen: number } | null
}

function sum<T>(items: T[], pick: (one: T) => number): number {
  return items.reduce((total, one) => total + pick(one), 0)
}

/**
 * The cost of the policies at one destination.
 *
 * `baseBytes` is what the destination holds without them: the other
 * services, and what this service left there under policies that the plan no
 * longer has.
 */
export function destinationCost(pricing: Pricing, policies: PolicyAtDestination[], baseBytes: number): DestinationCost {
  const latestBytes = sum(policies, (one) => one.usage.latestBytes)
  if (pricing.source === "manual") {
    const heldBytes = sum(policies, (one) => one.usage.latestBytes + one.usage.historyBytes)
    return {
      monthlyYen: heldBytes / TIB * pricing.storageYenPerTibMonth,
      monthly: null,
      firstRunYen: null,
      restoreYen: latestBytes / TIB * pricing.restoreYenPerTib,
      restore: null,
    }
  }

  const { prices, yenPerUsd, minStorageDays } = pricing
  let heldGib = 0
  let earlyGib = 0
  let smallGib = 0
  let requestsPerMonth = 0
  for (const { usage, terms } of policies) {
    const every = terms.everyDays
    // How many runs' worth of history is charged at any time: what is kept,
    // or more when an object has to be paid for longer than it is kept.
    const historyRuns = Math.max(every * terms.keepSnapshots, minStorageDays) / every
    // An object of the latest copy that the next run writes over stayed for
    // one interval, and is charged for the days that are left.
    const overwrittenRuns = Math.max(0, minStorageDays - every) / every

    heldGib += (usage.latestBytes + usage.historyBytes) / GIB
    earlyGib += usage.perRunBytes / GIB * (historyRuns - terms.keepSnapshots + overwrittenRuns)
    if (pricing.minObjectBytes > 0) {
      smallGib += (usage.smallShortBytes + usage.smallShortPerRunBytes * (historyRuns + overwrittenRuns)) / GIB
    }

    const requestsPerRun
      = 2 * usage.changedFilesPerRun
        + usage.perRunBytes / UPLOAD_PART_BYTES
        + FIXED_REQUESTS_PER_RUN
        + Math.ceil(usage.changedFilesPerRun * terms.keepSnapshots / OBJECTS_PER_LIST)
    requestsPerMonth += requestsPerRun * DAYS_PER_MONTH / every
  }

  const chargedGib = heldGib + earlyGib + smallGib
  const baseGib = Math.max(0, baseBytes) / GIB
  const storageUsd = tieredCost(prices.storage, baseGib + chargedGib) - tieredCost(prices.storage, baseGib)
  const share = (gib: number): number => chargedGib > 0 ? storageUsd * gib / chargedGib * yenPerUsd : 0
  const requestYen = policies.length === 0 ? 0 : requestsPerMonth * prices.writeUsd * yenPerUsd

  const files = sum(policies, (one) => one.usage.files)
  const latestGib = latestBytes / GIB
  const restore = {
    retrievalYen: latestGib * prices.retrievalUsd * yenPerUsd,
    transferYen: tieredCost(pricing.transferOut, latestGib) * yenPerUsd,
    requestYen: files * prices.readUsd * yenPerUsd,
  }
  return {
    monthlyYen: share(chargedGib) + requestYen,
    monthly: {
      storageYen: share(heldGib),
      minDurationYen: share(earlyGib),
      smallObjectYen: share(smallGib),
      smallIsUpperBound: pricing.minObjectBytes > 0 && policies.some((one) => one.usage.smallIsUpperBound),
      requestYen,
    },
    firstRunYen: (files + latestBytes / UPLOAD_PART_BYTES) * prices.writeUsd * yenPerUsd,
    restoreYen: restore.retrievalYen + restore.transferYen + restore.requestYen,
    restore,
  }
}
