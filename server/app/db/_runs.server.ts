/**
 * Runs that the database tests store, through the same parser and the same
 * function as a request of `zuke run`. The underscore marks a file that only
 * tests import.
 */

import { parseRunReport } from "~/api/run-report"
import { storeRun } from "~/api/runs.server"

import { getDb } from "./client.server"

export interface RunSketch {
  /** Minutes after 2026-12-01T00:00:00Z. Also what the id of the run is made from. */
  minute: number
  status: "running" | "success" | "partial" | "failure" | "skipped"
  host?: string
  policy?: string
  /** The policies of the copy of the configuration file. The policy of the run alone when left out. */
  policies?: unknown
  currentBytes?: number
  /** Left out of a partial run to make it one that failed after it stored its snapshot. */
  historyBytes?: number | null
  sentBytes?: number
  reason?: string
}

export function runIdOf(minute: number): string {
  return `00000000-0000-4000-8000-${minute.toString().padStart(12, "0")}`
}

function instantOf(minute: number): string {
  return new Date(Date.UTC(2026, 11, 1, 0, minute)).toISOString()
}

function snapshotOf(minute: number): string {
  return instantOf(minute).replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")
}

/** Stores the start of a run and, for a status that ends it, its result. Returns the id. */
export async function storeTestRun(serviceId: string, sketch: RunSketch): Promise<string> {
  const policy = sketch.policy ?? "daily"
  const base = {
    zuke_version: "1.2.3",
    host: sketch.host ?? "host-a",
    policy,
    started_at: instantOf(sketch.minute),
    config: {
      service: { id: serviceId },
      policies: sketch.policies ?? [{ name: policy, every: "1d", keep_snapshots: 30, destination: { name: "object-storage" } }],
    },
  }
  const stored = {
    finished_at: instantOf(sketch.minute + 1),
    snapshot: snapshotOf(sketch.minute),
    after_stopped_run: false,
    changes: { new: 1, changed: 2, removed: 3, unchanged: 4 },
    sent: { files: 3, bytes: sketch.sentBytes ?? 30 },
    problems: { unreadable: sketch.status === "partial" ? 1 : 0, changing: 0, name_too_long: 0, missing_at_destination: 0 },
    history_added: { files: 1, bytes: 5 },
    current: { files: 10, bytes: sketch.currentBytes ?? 1000 },
    ...(sketch.historyBytes === null
      ? {}
      : {
          history: { files: 2, bytes: sketch.historyBytes ?? 200 },
          snapshots: { count: 3, oldest: snapshotOf(0), newest: snapshotOf(sketch.minute) },
        }),
  }
  const body = sketch.status === "running" || sketch.status === "skipped"
    ? { ...base, status: sketch.status }
    : sketch.status === "failure"
      ? { ...base, status: sketch.status, finished_at: instantOf(sketch.minute + 1), reason: sketch.reason ?? "the destination refused the connection" }
      : { ...base, ...stored, status: sketch.status, ...(sketch.reason === undefined ? {} : { reason: sketch.reason }) }
  const parsed = parseRunReport(body)
  if (!parsed.ok) throw new Error(parsed.message)
  const id = runIdOf(sketch.minute)
  await storeRun(getDb(), serviceId, id, parsed.report)
  return id
}
