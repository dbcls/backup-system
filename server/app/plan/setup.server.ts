/**
 * What an owner puts on each host of a plan: the configuration file, what
 * each destination needs on the host, and the lines that run the policies
 * (`docs/screens.md`, the setup screen).
 *
 * **Everything here has the token of the service or is made beside it**, so
 * only an owner is given it. The guard is in the routes.
 */

import type { Executor } from "~/db/client.server"
import { listDestinations } from "~/destinations/destinations.server"

import { type ConfigFacts, configText, hostConfig, plannedHosts, policiesOfHost } from "./config"
import { crontabLine, runCommand, startLabel } from "./crontab"
import { readPlan } from "./plan.server"

interface Named {
  name: string
  label: string
}

/** What one destination needs on a host before a policy copies to it. */
export type DestinationNeed =
  /** The files with the key. Null is the file beside the configuration file that `zuke` reads when the policy names none. */
  | Named & { type: "s3", credentialsFiles: (string | null)[] }
  /** The name in the ssh configuration of the host, and the directory of the service there. */
  | Named & { type: "remote", host: string, path: string }
  /** The directory of the service on the host. */
  | Named & { type: "local", path: string }

export interface HostSetup {
  host: string
  /** The configuration file of the host as text, with the token. */
  config: string
  /** The policies of the file, with when each starts, in words. */
  policies: { name: string, slot: number, starts: string }[]
  needs: DestinationNeed[]
  /** For each policy, the command that lists what a run would copy, and the command that runs it. */
  commands: string
  crontab: string
}

interface Server {
  url: string
  token: string
}

export interface ReadFacts {
  facts: ConfigFacts
  /** What the screens call the destinations, by their names. */
  labels: Map<string, string>
  /** When the plan was saved last, and by whom. */
  saved: { at: Date, byName: string }
}

/** What the configuration files of a service are made from. Null when no owner saved a plan. */
export async function configFacts(db: Executor, service: { id: string, label: string }, server: Server): Promise<ReadFacts | null> {
  const [stored, destinations] = await Promise.all([readPlan(db, service.id), listDestinations(db)])
  if (stored === null) return null
  return {
    saved: { at: stored.savedAt, byName: stored.savedByName },
    facts: {
      service,
      server,
      policies: stored.policies,
      choices: stored.choices,
      commands: stored.commands,
      places: new Map(destinations.map((one) => [one.name, one.place])),
    },
    labels: new Map(destinations.map((one) => [one.name, one.label])),
  }
}

/** The configuration file of one host of the plan, or null when the plan copies no directory of the host. */
export async function hostConfigText(db: Executor, service: { id: string, label: string }, server: Server, host: string): Promise<string | null> {
  const read = await configFacts(db, service, server)
  const config = read === null ? null : hostConfig(read.facts, host)
  return config === null ? null : configText(config)
}

/** What an owner puts on each host that the plan copies a directory of, by the names of the hosts. */
export async function hostSetups(db: Executor, service: { id: string, label: string }, server: Server): Promise<HostSetup[]> {
  const read = await configFacts(db, service, server)
  if (read === null) return []
  const { facts, labels } = read

  return plannedHosts(facts.choices).flatMap((host) => {
    const config = hostConfig(facts, host)
    if (config === null) return []
    const policies = policiesOfHost(facts.policies, facts.choices, host)

    const needs = new Map<string, DestinationNeed>()
    for (const policy of policies) {
      const name = policy.destination ?? ""
      const place = facts.places.get(name)
      if (place === undefined) continue
      const named = { name, label: labels.get(name) ?? name }
      if (place.type === "s3") {
        const held = needs.get(name)
        const files = held?.type === "s3" ? held.credentialsFiles : []
        const file = policy.credentialsFile === "" ? null : policy.credentialsFile
        needs.set(name, { ...named, type: "s3", credentialsFiles: files.includes(file) ? files : [...files, file] })
      } else if (place.type === "remote") {
        needs.set(name, { ...named, type: "remote", host: place.host, path: `${place.path}/${service.id}` })
      } else {
        needs.set(name, { ...named, type: "local", path: `${place.path}/${service.id}` })
      }
    }

    return [{
      host,
      config: configText(config),
      policies: policies.map((one) => ({ name: one.name, slot: one.slot, starts: startLabel(one) })),
      needs: [...needs.values()],
      commands: policies.flatMap((one) => [runCommand(one, { dryRun: true }), runCommand(one)]).join("\n"),
      crontab: policies.map(crontabLine).join("\n"),
    }]
  })
}
