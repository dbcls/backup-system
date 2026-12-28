/**
 * The state of a service, decided from what its hosts sent.
 *
 * **The state is decided for each pair of a host and a policy**, and the
 * service takes the heaviest one: a policy that fails is not hidden by another
 * one that succeeds.
 *
 * **Only the policies of the copy of the configuration file count.** A policy
 * that an owner renamed or removed keeps its last result for ever, and a
 * failure of it would never go away. Its rows are still listed, since its data
 * is still at the destination, and its size is still part of the total.
 *
 * **A skipped run decides nothing**: it copied nothing. The runs that this
 * module is given never include one.
 *
 * The functions here are pure. What they are given is read by
 * `summaries.server.ts`.
 */

export type RunStatus = "running" | "success" | "partial" | "failure" | "skipped"

/**
 * The states that a service shows, the heaviest first. The two states that
 * need a threshold (no result in time, a sudden drop in size) are not decided
 * here.
 */
export const SERVICE_STATUSES = ["failure", "running", "success", "not-installed", "no-backup", "ended"] as const

export type ServiceStatus = typeof SERVICE_STATUSES[number]

/** A policy of the copy of the configuration file of a host. */
export interface CurrentPolicy {
  host: string
  name: string
  /** The interval between two runs, as the configuration file writes it (`1d`). */
  every: string | null
  keepSnapshots: number | null
  destination: string | null
}

/** A run, as far as a state needs it. */
export interface RunFacts {
  id: string
  status: RunStatus
  startedAt: Date
  finishedAt: Date | null
  reason: string | null
  destination: string | null
}

/** The sizes and the snapshots at the destination after a run. */
export interface SizedRun {
  startedAt: Date
  currentBytes: number
  historyBytes: number
  snapshotsCount: number | null
  snapshotsOldest: string | null
  snapshotsNewest: string | null
}

/** The runs of one host and one policy that a state is decided from. None of them is a skipped run. */
export interface PairRuns {
  host: string
  policy: string
  /** The newest run. */
  latest: RunFacts | null
  /** The newest run that ended: a success, a partial failure or a failure. */
  finished: RunFacts | null
  /** The newest run that left a snapshot: a success or a partial failure. */
  restorable: RunFacts | null
  /** The newest run that says how large the copy at the destination is. */
  sized: SizedRun | null
}

export type PairState = "failure" | "running" | "success" | "none"

/** One line of the state of the policies of a service. */
export interface PolicyRow {
  host: string
  policy: string
  /** False for a policy that the copy of the configuration file of the host does not have. */
  inConfig: boolean
  every: string | null
  keepSnapshots: number | null
  destination: string | null
  state: PairState
  /** The run that is going on, when the newest run has no result yet. */
  running: RunFacts | null
  finished: RunFacts | null
  /** When the newest snapshot was taken. */
  restorableAt: Date | null
  sized: SizedRun | null
}

export interface ServiceSummary {
  status: ServiceStatus
  /** When the newest snapshot of the service was taken. */
  restorableAt: Date | null
  /** The names of the destinations that the policies copy to. */
  destinations: string[]
  /** What the service has at the destinations, in bytes. Null when no run said. */
  totalBytes: number | null
  rows: PolicyRow[]
}

export function pairState(runs: Pick<PairRuns, "latest" | "finished">): PairState {
  if (runs.finished?.status === "failure" || runs.finished?.status === "partial") return "failure"
  if (runs.latest?.status === "running") return "running"
  if (runs.finished?.status === "success") return "success"
  return "none"
}

const HEAVIEST_FIRST: PairState[] = ["failure", "running", "success"]

/** The byte order of the names, which is the same on every machine. */
function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function newest(times: (Date | null)[]): Date | null {
  let found: Date | null = null
  for (const time of times) {
    if (time !== null && (found === null || time > found)) found = time
  }
  return found
}

/**
 * What the list and the overview show of a service.
 *
 * A host that sent runs and has no copy of its configuration file among
 * `policies` counts with every policy it ran: nothing says which ones it
 * still has.
 */
export function summarize(input: {
  backup: boolean
  ended: boolean
  policies: CurrentPolicy[]
  pairs: PairRuns[]
}): ServiceSummary {
  const key = (host: string, policy: string) => JSON.stringify([host, policy])
  const current = new Map(input.policies.map((one) => [key(one.host, one.name), one]))
  const hostsWithCopy = new Set(input.policies.map((one) => one.host))
  const ran = new Map(input.pairs.map((one) => [key(one.host, one.policy), one]))

  const rows: PolicyRow[] = []
  for (const policy of input.policies) {
    const runs = ran.get(key(policy.host, policy.name))
    rows.push(rowOf(policy.host, policy.name, true, policy, runs))
  }
  for (const runs of input.pairs) {
    if (current.has(key(runs.host, runs.policy))) continue
    rows.push(rowOf(runs.host, runs.policy, !hostsWithCopy.has(runs.host), undefined, runs))
  }
  rows.sort((a, b) => Number(b.inConfig) - Number(a.inConfig) || byName(a.host, b.host) || byName(a.policy, b.policy))

  const counted = rows.filter((row) => row.inConfig)
  const states = new Set(counted.map((row) => row.state))
  const status: ServiceStatus = input.ended
    ? "ended"
    : !input.backup
        ? "no-backup"
        : HEAVIEST_FIRST.find((state) => states.has(state)) as ServiceStatus | undefined ?? "not-installed"

  const sizes = rows.flatMap((row) => row.sized === null ? [] : [row.sized.currentBytes + row.sized.historyBytes])
  return {
    status,
    restorableAt: newest((counted.length > 0 ? counted : rows).map((row) => row.restorableAt)),
    destinations: [...new Set(counted.flatMap((row) => row.destination === null ? [] : [row.destination]))].sort(byName),
    totalBytes: sizes.length === 0 ? null : sizes.reduce((sum, size) => sum + size, 0),
    rows,
  }
}

function rowOf(host: string, policy: string, inConfig: boolean, facts: CurrentPolicy | undefined, runs: PairRuns | undefined): PolicyRow {
  const latest = runs?.latest ?? null
  const finished = runs?.finished ?? null
  return {
    host,
    policy,
    inConfig,
    every: facts?.every ?? null,
    keepSnapshots: facts?.keepSnapshots ?? null,
    // The run says where it copied to; the configuration file says where the next one will.
    destination: facts?.destination ?? finished?.destination ?? latest?.destination ?? null,
    state: pairState({ latest, finished }),
    running: latest?.status === "running" ? latest : null,
    finished,
    restorableAt: runs?.restorable?.startedAt ?? null,
    sized: runs?.sized ?? null,
  }
}

/** How heavy a state is in the list of services: the services with a problem come first. */
export function statusRank(status: ServiceStatus): number {
  return SERVICE_STATUSES.indexOf(status)
}
