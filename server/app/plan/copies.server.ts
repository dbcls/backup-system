/**
 * The copies of the configuration files of the hosts of a service, read and
 * compared with the plan (`copies.ts`).
 *
 * **For an administrator and an owner alike.** The configuration files are
 * made here without the token of the service, and what is compared has no
 * token and no value of an environment variable.
 */

import type { Executor } from "~/db/client.server"
import { configCopiesOf } from "~/services/state.server"

import { plannedHosts } from "./config"
import { differs, type HostCopy, hostCopies } from "./copies"
import { configFacts } from "./setup.server"

export interface CopyComparison {
  /** When the plan was saved last, and by whom. Null when no owner saved one. */
  saved: { at: Date, byName: string } | null
  hosts: HostCopy[]
}

/**
 * The copies of the hosts of a service, each compared with the configuration
 * file that the Zuke server puts out for the host now. `url` is the address
 * of the Zuke server as the hosts reach it.
 */
export async function compareCopies(db: Executor, service: { id: string, label: string }, url: string, more: { lines: boolean }): Promise<CopyComparison> {
  // No token is read: the files are made to be compared, and a copy has none.
  const read = await configFacts(db, service, { url, token: "" })
  // The copies of the hosts of the plan are read however many other hosts sent one since.
  const copies = await configCopiesOf(db, service.id, { hosts: read === null ? [] : plannedHosts(read.facts.choices) })
  return { saved: read?.saved ?? null, hosts: hostCopies(read?.facts ?? null, copies, more) }
}

/** The hosts of a service that run another file than its plan makes for them. */
export async function differingHosts(db: Executor, service: { id: string, label: string }, url: string): Promise<string[]> {
  const { hosts } = await compareCopies(db, service, url, { lines: false })
  return hosts.filter(differs).map((one) => one.host)
}
