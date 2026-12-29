/**
 * The shapes of what the screen of the policies is given: the rows of the
 * trees, the destinations, and everything else that its loader hands over.
 * The server fills them and the screen reads them, so this file has nothing
 * that only the server can load.
 */

import type { ActualChange } from "~/estimate/actual"
import type { Pricing } from "~/estimate/cost"
import type { HeldByPolicy } from "~/estimate/plan-estimate"

import type { Choice, Command, DirectoryNumbers, Policy } from "./model"
import type { QuietTimes } from "./schedule"

/** The directories that one page of a tree has. */
export const PAGE = 100

/** One directory of a scan result, as a row of the tree. */
export interface DirectoryRow extends DirectoryNumbers {
  /** The path under the scanned directory, `.` for the scanned directory itself. */
  relative: string
  /** The absolute path on the host. */
  path: string
  unreadable: number
  /** How many directories are directly under it in the scan result. */
  children: number
}

export interface DirectoryPage {
  rows: DirectoryRow[]
  /** How many directories there are directly under the directory. */
  total: number
  /** Their sizes together, in bytes. */
  totalSize: number
}

/** The directories directly under one directory, as far as the screen has them. */
export interface TreeBranch extends DirectoryPage {
  /** Where the next page starts. */
  next: number
}

export interface PlanTree {
  scanId: string
  host: string
  root: string
  /** The row of the scanned directory. */
  top: DirectoryRow
  /** The open directories, by their paths under the scanned directory. */
  branches: Record<string, TreeBranch>
}

/** A scan result of the service, as the screen lists it. */
export interface PlanScanView {
  id: string
  host: string
  /** The absolute path of the scanned directory. */
  root: string
  scannedAt: string
  /** The `--depth` of the scan. Null when the result has the directories of every depth. */
  depth: number | null
  directories: number
  files: number
  size: number
  unreadable: number
  /** The scanned directory of the newer result that this one overlaps, when this one is not in use. */
  asideFor: string | null
}

export interface PlanDestination {
  name: string
  label: string
  type: "s3" | "remote" | "local"
  /** Owners cannot choose it for a policy any more. */
  closed: boolean
  /** Null is a destination with no limit. */
  capacityBytes: number | null
  /** What every service holds there, in bytes. */
  usageBytes: number
  /** Null when the prices cannot be worked out. */
  pricing: Pricing | null
}

export interface PlanScreen {
  /** The revision of the plan, 0 when no owner saved one. */
  revision: number
  saved: { at: string, by: string } | null
  scans: PlanScanView[]
  trees: PlanTree[]
  policies: Policy[]
  choices: Choice[]
  commands: Command[]
  /** The rows of the directories that have a choice, where a scan result in use has them. */
  chosen: (DirectoryRow & { host: string })[]
  destinations: PlanDestination[]
  held: HeldByPolicy[]
  actual: ActualChange[]
  quiet: QuietTimes
  rate: { yenPerUsd: number, date: string | null }
  priceLists: { region: string, publishedAt: string | null }[]
}
