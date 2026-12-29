/**
 * The configuration file of one host, made from the plan of a service and
 * from what its destinations are now (`docs/server.md`, `docs/config.md`).
 *
 * **Nothing here is stored.** A file is made whenever it is shown, so a
 * change that an administrator makes to a destination is in the next file.
 *
 * **A policy is in the file of the one host whose directories it copies.**
 * The place of a policy at a destination has no host in its name, and a plan
 * in which one policy copies the directories of two hosts is not saved.
 *
 * **The fields are written in the order of `docs/config.md`**, which is also
 * the order that the copies from the hosts are shown in, so an owner reads
 * the two side by side.
 *
 * The functions are pure.
 */

import type { DestinationPlace } from "~/destinations/names"

import { type Choice, type Command, type Policy, sourcesOf } from "./model"
import { readEnv } from "./names"

/** A choice with the name that its directory has as a source. A directory that is not copied has none. */
export interface NamedChoice extends Choice {
  sourceName: string | null
}

export interface ConfigFacts {
  service: { id: string, label: string }
  /** The address of the Zuke server as the hosts reach it, and the token of the service. */
  server: { url: string, token: string }
  policies: Policy[]
  choices: NamedChoice[]
  commands: Command[]
  /** The places of the destinations that the policies name, by the names of the destinations. */
  places: ReadonlyMap<string, DestinationPlace>
}

export interface CommandEntry {
  command: string[]
  cwd?: string
  env?: Record<string, string>
  timeout?: string
}

export interface SourceEntry {
  name: string
  path: string
  exclude?: string[]
}

export interface DestinationEntry {
  name: string
  type: DestinationPlace["type"]
  endpoint?: string
  bucket?: string
  prefix?: string
  region?: string
  storage_class?: string
  credentials_file?: string
  host?: string
  path?: string
}

export interface PolicyEntry {
  name: string
  every: string
  keep_snapshots: number
  max_removed?: string
  lock_file?: string
  before?: CommandEntry[]
  sources: SourceEntry[]
  destination: DestinationEntry
}

export interface HostConfig {
  service: { id: string, label: string }
  server: { url: string, token: string }
  before?: CommandEntry[]
  policies: PolicyEntry[]
}

/**
 * The `command` of a line that an owner typed. `zuke` runs a command without
 * a shell, so the shell is named: the one that cron hands a crontab line to.
 * The line is one argument, whatever it has in it.
 */
export function shellCommand(line: string): string[] {
  return ["/bin/sh", "-c", line]
}

function commandEntry(one: Command): CommandEntry {
  const env = readEnv(one.env)
  const variables = "error" in env ? [] : env.variables
  return {
    command: shellCommand(one.line),
    ...(one.cwd === "" ? {} : { cwd: one.cwd }),
    ...(variables.length === 0 ? {} : { env: Object.fromEntries(variables) }),
    ...(one.timeout === "" ? {} : { timeout: one.timeout }),
  }
}

/**
 * The pattern that keeps one directory under a source out of it: the path of
 * the directory under the source, with a slash at its end so that it is no
 * file of that name. The characters that a pattern reads as something else
 * are escaped, so a directory named `a*` keeps out itself and not `ab`.
 */
export function excludePattern(source: string, below: string): string {
  const relative = source === "/" ? below.slice(1) : below.slice(source.length + 1)
  const escaped = relative.replace(/[*?[\\]/g, "\\$&")
  // A pattern that starts with `!` would be one that takes another pattern back, which `zuke` refuses.
  return `${escaped.startsWith("!") ? "\\" : ""}${escaped}/`
}

function destinationEntry(name: string, place: DestinationPlace, serviceId: string, credentialsFile: string): DestinationEntry {
  if (place.type === "s3") {
    return {
      name,
      type: place.type,
      endpoint: place.endpoint,
      bucket: place.bucket,
      prefix: place.prefix === null ? serviceId : `${place.prefix}/${serviceId}`,
      ...(place.region === null ? {} : { region: place.region }),
      ...(place.storageClass === null ? {} : { storage_class: place.storageClass }),
      ...(credentialsFile === "" ? {} : { credentials_file: credentialsFile }),
    }
  }
  if (place.type === "remote") return { name, type: place.type, host: place.host, path: `${place.path}/${serviceId}` }
  return { name, type: place.type, path: `${place.path}/${serviceId}` }
}

/** The hosts that the plan has a configuration file for: the ones with a directory that a policy copies. */
export function plannedHosts(choices: Choice[]): string[] {
  return [...new Set(choices.filter((one) => one.policy !== null).map((one) => one.host))].sort()
}

/** The policies that copy a directory of the host, in the order of the plan. */
export function policiesOfHost(policies: Policy[], choices: Choice[], host: string): Policy[] {
  const copying = new Set(choices.filter((one) => one.host === host).map((one) => one.policy))
  return policies.filter((one) => copying.has(one.id))
}

/**
 * The configuration file of a host, or null when the plan copies no
 * directory of the host.
 *
 * A saved plan gives every policy that copies a directory a destination, and
 * every directory that is copied a name. A plan that does not is no saved
 * plan, and no file is made from a part of it.
 */
export function hostConfig(facts: ConfigFacts, host: string): HostConfig | null {
  const { service, policies, choices, commands } = facts
  const mine = policiesOfHost(policies, choices, host)
  if (mine.length === 0) return null

  // What each choice covers says which directories below it have a choice of their own.
  const below = new Map(sourcesOf(choices, [], () => undefined).filter((one) => one.host === host).map((one) => [one.path, one.below]))
  const before = (policy: string | null): { before?: CommandEntry[] } => {
    const entries = commands.filter((one) => one.policy === policy).map(commandEntry)
    return entries.length === 0 ? {} : { before: entries }
  }

  return {
    service: { id: service.id, label: service.label },
    server: { url: facts.server.url, token: facts.server.token },
    ...before(null),
    policies: mine.map((policy): PolicyEntry => {
      const place = policy.destination === null ? undefined : facts.places.get(policy.destination)
      if (policy.destination === null || place === undefined) throw new Error(`the policy ${policy.name} copies a directory and has no destination`)
      return {
        name: policy.name,
        every: `${policy.everyDays}d`,
        keep_snapshots: policy.keepSnapshots,
        ...(policy.maxRemoved === null ? {} : { max_removed: `${policy.maxRemoved}%` }),
        ...(policy.lockFile === "" ? {} : { lock_file: policy.lockFile }),
        ...before(policy.id),
        sources: choices.filter((one) => one.host === host && one.policy === policy.id).map((one): SourceEntry => {
          if (one.sourceName === null) throw new Error(`the directory ${one.path} is copied and has no name`)
          const under = below.get(one.path) ?? []
          return { name: one.sourceName, path: one.path, ...(under.length === 0 ? {} : { exclude: under.map((path) => excludePattern(one.path, path)) }) }
        }),
        // Only an S3 destination reads a key from a file.
        destination: destinationEntry(policy.destination, place, service.id, place.type === "s3" ? policy.credentialsFile : ""),
      }
    }),
  }
}

/** A configuration file as the text that an owner puts on a host. */
export function configText(config: object): string {
  return `${JSON.stringify(config, null, 2)}\n`
}
