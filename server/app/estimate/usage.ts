/**
 * How much a policy is estimated to hold at its destination, from the
 * numbers of the directories that it copies (`docs/estimate.md`).
 *
 * **The estimate is on the high side.** It is made before anything is copied,
 * from sizes and modification times alone.
 *
 * **What one run puts into `history/` is never more than what the policy
 * copies.** A run keeps one earlier content of each file that changed, so a
 * file that is written over every day adds its size once to a run of a
 * monthly policy, not thirty times.
 */

import type { DirectoryNumbers, Source } from "~/plan/model"

/**
 * The size under which some storage classes of AWS S3 charge an object as if
 * it had this size, in bytes. The scan results count the files under it.
 */
export const SMALL_OBJECT_BYTES = 128 * 1024

/** What a policy says about when it copies and how long it keeps. */
export interface Terms {
  everyDays: number
  keepSnapshots: number
}

export interface PolicyUsage {
  /** How many files the policy copies. */
  files: number
  /** The latest copy (`current/`), in bytes. */
  latestBytes: number
  /** How much changes in a day, in bytes. */
  dailyChangeBytes: number
  /** What one run puts into `history/`, in bytes. */
  perRunBytes: number
  /** The earlier contents (`history/`), in bytes. */
  historyBytes: number
  /** How many files change between two runs. */
  changedFilesPerRun: number
  /** What the files of the latest copy that are smaller than `SMALL_OBJECT_BYTES` lack to that size, in bytes. */
  smallShortBytes: number
  /** The same for the files that one run puts into `history/`. */
  smallShortPerRunBytes: number
  /** True when a scan result did not count the small files, and `smallShortBytes` is the most that it can be. */
  smallIsUpperBound: boolean
  /** The directories of the policy that no scan result in use has: nothing is known of them, and they are not in the numbers. */
  unknownDirectories: number
}

/** How much of a directory changes in a day: the largest of the three rates that the scan gives. */
export function dailyChange(numbers: Pick<DirectoryNumbers, "changed1d" | "changed7d" | "changed30d">): number {
  return Math.max(numbers.changed1d, numbers.changed7d / 7, numbers.changed30d / 30)
}

const NOTHING: PolicyUsage = {
  files: 0,
  latestBytes: 0,
  dailyChangeBytes: 0,
  perRunBytes: 0,
  historyBytes: 0,
  changedFilesPerRun: 0,
  smallShortBytes: 0,
  smallShortPerRunBytes: 0,
  smallIsUpperBound: false,
  unknownDirectories: 0,
}

/** What the sources of one policy add up to. */
export function policyUsage(terms: Terms, sources: Pick<Source, "numbers">[]): PolicyUsage {
  const usage = { ...NOTHING }
  for (const { numbers } of sources) {
    if (numbers === null) {
      usage.unknownDirectories++
      continue
    }
    const daily = dailyChange(numbers)
    const perRun = Math.min(daily * terms.everyDays, numbers.size)
    // The part of the directory that one run replaces, which is also the part of its files.
    const part = numbers.size > 0 ? perRun / numbers.size : 0
    const counted = numbers.smallFiles !== null && numbers.smallBytes !== null
    const short = counted
      ? Math.max(0, (numbers.smallFiles ?? 0) * SMALL_OBJECT_BYTES - (numbers.smallBytes ?? 0))
      : numbers.files * SMALL_OBJECT_BYTES

    usage.files += numbers.files
    usage.latestBytes += numbers.size
    usage.dailyChangeBytes += daily
    usage.perRunBytes += perRun
    usage.historyBytes += perRun * terms.keepSnapshots
    usage.changedFilesPerRun += numbers.files * part
    usage.smallShortBytes += short
    usage.smallShortPerRunBytes += short * part
    if (!counted && numbers.files > 0) usage.smallIsUpperBound = true
  }
  return usage
}

/** The latest copy and the earlier contents together, in bytes. */
export function totalBytes(usage: Pick<PolicyUsage, "latestBytes" | "historyBytes">): number {
  return usage.latestBytes + usage.historyBytes
}
