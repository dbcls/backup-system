/**
 * The copies of the configuration files that the hosts of a service sent,
 * each compared with the file that the Zuke server puts out for the host now
 * (`docs/screens.md`, the setup screen).
 *
 * **A copy says what a host runs, and the plan says what it should run.**
 * `zuke` reads the file on the host only, so a plan that an owner saved does
 * nothing until the owner replaces the file. The copy of a host stays as it
 * is until the next run of the host starts.
 *
 * **Nothing here has the token of the service**, whatever token the facts
 * were read with: a copy has none, and the file that is put out is compared
 * without its own (`config-diff.ts`).
 *
 * The functions are pure.
 */

import { compareCopy, type DiffLine, nearDifferences } from "~/services/config-diff"

import { type ConfigFacts, hostConfig, plannedHosts } from "./config"

export type CopyState =
  /** The host runs what the plan says. */
  | "same"
  /** The file on the host is not the one that the Zuke server puts out. */
  | "different"
  /** The host sent a copy, and the plan copies no directory of the host. */
  | "unplanned"
  /** The plan copies a directory of the host, and no run of the host arrived yet. */
  | "absent"
  /** No owner saved a plan: the file on the host was written by hand, and there is nothing to compare it with. */
  | "uncompared"
  /** The copy is too large to read, so nothing says whether it is the file of the plan. */
  | "large"

/** The copy that a host sent with the newest of its runs. */
export interface SentCopy {
  host: string
  /** Null for a copy that is too large to read. */
  config: unknown
  large: boolean
  /** When the run that sent the copy started, by the clock of the host. */
  startedAt: Date
  /** When the copy arrived, by the clock of the Zuke server. */
  receivedAt: Date
}

export interface HostCopy {
  host: string
  state: CopyState
  /** Null for a host that sent none. */
  copy: SentCopy | null
  /** The lines that differ, with the lines around them. Null when the state is not `different`, and when the lines were not asked for. */
  lines: DiffLine[] | null
}

/**
 * Each host of the plan and each host that sent a copy, by the names of the
 * hosts, with what the comparison says. `facts` is null when no owner saved
 * a plan.
 */
export function hostCopies(facts: ConfigFacts | null, copies: SentCopy[], more: { lines: boolean }): HostCopy[] {
  const sent = new Map(copies.map((one) => [one.host, one]))
  if (facts === null) return [...sent.values()].sort(byHost).map((copy) => ({ host: copy.host, state: "uncompared", copy, lines: null }))

  const planned = new Set(plannedHosts(facts.choices))
  const hosts = [...new Set([...planned, ...sent.keys()])].sort()
  return hosts.map((host): HostCopy => {
    const copy = sent.get(host) ?? null
    if (copy === null) return { host, state: "absent", copy, lines: null }
    const put = planned.has(host) ? hostConfig(facts, host) : null
    if (put === null) return { host, state: "unplanned", copy, lines: null }
    if (copy.large) return { host, state: "large", copy, lines: null }
    const compared = compareCopy(copy.config, put, more)
    if (compared.same) return { host, state: "same", copy, lines: null }
    return { host, state: "different", copy, lines: compared.lines === null ? null : nearDifferences(compared.lines) }
  })
}

function byHost(a: SentCopy, b: SentCopy): number {
  return a.host < b.host ? -1 : a.host > b.host ? 1 : 0
}

/**
 * Whether the tab of the setup screen is marked for the host: the host runs
 * another file than the plan makes for it, and replacing the file takes the
 * mark away. A host that the plan does not have keeps its copy for ever, and
 * a mark for it would never go away.
 */
export function differs(one: HostCopy): boolean {
  return one.state === "different"
}
