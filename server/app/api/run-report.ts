/**
 * The body of `PUT /api/v1/runs/<id>`: the start, the result, or the skip of
 * one run of `zuke`.
 *
 * Which fields a status has is the contract of the API, so a body that lacks
 * one of them is refused, and `zuke` shows the reason on the host. A field
 * that is not known here is dropped: the `zuke` of a host can be newer than
 * the Zuke server.
 */

import { z } from "zod"

import type { RunStatus } from "~/db/schema"

import { count, instant, isStorableText, text } from "./values"

/** The longest text the Zuke server keeps from a run, in characters. `zuke` sends a reason of 2,000 bytes at most. */
const MAX_TEXT = 10_000

/** The characters of a policy name in the configuration file. */
const name = z.string().regex(/^[A-Za-z0-9._-]+$/).max(255)

/** The name of a snapshot: the UTC time at which its run started. */
const snapshotName = z.string().regex(/^[0-9]{8}T[0-9]{6}Z$/)

const filesAndBytes = z.object({ files: count, bytes: count })

/** The deepest that a copy of the configuration may nest. A configuration file of `zuke` nests five levels. */
const MAX_CONFIG_DEPTH = 32

/**
 * Whether the database can store a JSON value: every text and every name in
 * it is one that Postgres stores (`isStorableText`), and it does not nest
 * deeper than `MAX_CONFIG_DEPTH`. Walks with a list of its own, so a value
 * that nests very deep is refused and does not overflow the stack.
 */
export function storable(value: unknown): boolean {
  const waiting: { value: unknown, depth: number }[] = [{ value, depth: 0 }]
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    const { value: current, depth } = next
    if (typeof current === "string") {
      if (!isStorableText(current)) return false
    } else if (typeof current === "object" && current !== null) {
      if (depth >= MAX_CONFIG_DEPTH) return false
      for (const [key, inner] of Object.entries(current)) {
        if (!isStorableText(key)) return false
        waiting.push({ value: inner, depth: depth + 1 })
      }
    }
  }
  return true
}

const base = {
  zuke_version: text(100),
  host: text(255),
  policy: name,
  started_at: instant,
  /** The copy of the configuration file of the host. Kept as it came, apart from the id that is checked. */
  config: z.looseObject({ service: z.looseObject({ id: z.string() }) })
    .refine(storable, "must not have a NUL character or half of a surrogate pair, and must not nest deeper than 32 levels"),
}

const stored = {
  ...base,
  finished_at: instant,
  reason: text(MAX_TEXT).optional(),
  snapshot: snapshotName,
  after_stopped_run: z.boolean(),
  changes: z.object({ new: count, changed: count, removed: count, unchanged: count }),
  sent: filesAndBytes,
  problems: z.object({ unreadable: count, changing: count, name_too_long: count, missing_at_destination: count }),
  history_added: filesAndBytes,
  current: filesAndBytes,
}

const snapshots = z.object({ count: z.int().min(0).max(2_147_483_647), oldest: snapshotName, newest: snapshotName })

const report = z.discriminatedUnion("status", [
  z.object({ ...base, status: z.literal("running") }),
  z.object({ ...base, status: z.literal("skipped") }),
  z.object({ ...base, status: z.literal("failure"), finished_at: instant, reason: text(MAX_TEXT).optional() }),
  z.object({ ...stored, status: z.literal("success"), history: filesAndBytes, snapshots }),
  // A partial run that failed after it stored the snapshot did not remove the
  // old snapshots, so it has neither of the two.
  z.object({ ...stored, status: z.literal("partial"), history: filesAndBytes.optional(), snapshots: snapshots.optional() }),
])

export type RunReport = z.infer<typeof report>

export type ParsedRunReport =
  | { ok: true, report: RunReport }
  | { ok: false, message: string }

/** Whether a status ends a run: the row of the run takes it once and then never changes. */
export function isResult(status: RunStatus): boolean {
  return status === "success" || status === "partial" || status === "failure"
}

/**
 * Reads the body of a run. The message of a refusal names the first field
 * that is wrong, so that the person on the host can tell a version mismatch
 * from a broken request.
 */
export function parseRunReport(body: unknown): ParsedRunReport {
  const parsed = report.safeParse(body)
  if (parsed.success) return { ok: true, report: parsed.data }
  const issue = parsed.error.issues[0]
  const field = issue === undefined || issue.path.length === 0 ? "the body" : issue.path.join(".")
  return { ok: false, message: `${field}: ${issue?.message ?? "invalid"}` }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * The name of the destination of a policy in a copy of the configuration
 * file, or null when the copy has none.
 *
 * Plain checks and no schema: the copy is as large as the body may be, and a
 * list of policies with hundreds of thousands of entries is looked through in
 * the time that the other requests wait.
 */
export function destinationOf(config: unknown, policy: string): string | null {
  if (!isRecord(config) || !Array.isArray(config.policies)) return null
  for (const entry of config.policies as unknown[]) {
    if (!isRecord(entry) || entry.name !== policy || !isRecord(entry.destination)) continue
    const destination = entry.destination.name
    if (typeof destination !== "string") continue
    return destination === "" || destination.length > 255 || !isStorableText(destination) ? null : destination
  }
  return null
}
