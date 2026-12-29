/**
 * A plan as the screen and the server both hold it: the policies of a
 * service, and what its owners chose for the directories.
 *
 * **Only the directories that an owner chose have a choice.** Every other
 * directory follows the nearest directory above it that has one, and is not
 * copied when none above has one.
 *
 * The functions are pure and load nothing that only the server has: the
 * screen works the estimates out again on every change with them.
 */

import { isAbove, parentPath } from "./paths"

/** The numbers of one directory of a scan result. They include everything under the directory. */
export interface DirectoryNumbers {
  files: number
  size: number
  changed1d: number
  changed7d: number
  changed30d: number
  /** The files smaller than 128 KiB. Null when the scan did not count them. */
  smallFiles: number | null
  smallBytes: number | null
}

export interface Policy {
  /** The id of the row, or a name that the screen made up for a policy that is not saved yet. */
  id: string
  name: string
  everyDays: number
  keepSnapshots: number
  /** The name of a registered destination. Null while the owner has not chosen one. */
  destination: string | null
  /** The time of day that the policy starts at, in minutes after midnight, by the clock of the host. */
  startMinute: number
  /** The day of a policy that runs every 7 days, 0 for Sunday. Null for every other interval. */
  weekday: number | null
  /** The number of the color of the policy, from 1. */
  slot: number
  /** The most files that one run may remove, as a percentage of the files of the latest copy. Null leaves it to `zuke`. */
  maxRemoved: number | null
  /** The absolute path of the file that `zuke run` locks while it runs. Empty leaves it to `zuke`. */
  lockFile: string
  /** The absolute path of the file with the key of an S3 destination. Empty leaves it to `zuke`. */
  credentialsFile: string
}

/**
 * A command that `zuke run` runs before it copies, as an owner types it.
 *
 * **The commands of a plan are kept in the order that they run in**: the ones
 * for every policy first, then the ones of each policy in the order of the
 * policies, and in each group the order that the owner gave them.
 */
export interface Command {
  /** What tells the commands of a plan apart on the screen. It is not stored: a plan that is read gets new ones. */
  id: string
  /** The id of the policy whose runs the command is for, or null for the runs of every policy. */
  policy: string | null
  /** One line for `/bin/sh -c`, as it is typed into a crontab. */
  line: string
  /** The absolute path of the directory that the command runs in. Empty is the directory that `zuke` runs in. */
  cwd: string
  /** The environment variables that are added, `NAME=value` on a line each. */
  env: string
  /** The longest time that `zuke` waits for the command, as a duration (`30m`). Empty leaves it to `zuke`. */
  timeout: string
}

export interface Choice {
  host: string
  /** The absolute path of the directory. */
  path: string
  /** The id of the policy, or null for a directory that is not copied. */
  policy: string | null
}

export interface Plan {
  policies: Policy[]
  choices: Choice[]
  commands: Command[]
}

/** The commands in the order that they run in. The order inside each group stays. */
export function inRunOrder(commands: Command[], policies: Pick<Policy, "id">[]): Command[] {
  const place = new Map(policies.map((one, index) => [one.id, index + 1]))
  // A command of a policy that the plan does not have is refused when the plan is checked, and comes last here.
  const rank = (one: Command): number => one.policy === null ? 0 : place.get(one.policy) ?? policies.length + 1
  return commands.map((one, index) => ({ one, index })).sort((a, b) => rank(a.one) - rank(b.one) || a.index - b.index).map(({ one }) => one)
}

/** A directory of a host. A host name can have any character, so the two are joined as JSON. */
export function directoryKey(host: string, path: string): string {
  return JSON.stringify([host, path])
}

export type ChoiceMap = Map<string, Choice>

export function choiceMap(choices: Choice[]): ChoiceMap {
  return new Map(choices.map((one) => [directoryKey(one.host, one.path), one]))
}

/** The choice that decides for a directory: its own, or the one of the nearest directory above. Undefined when there is none, and the directory is not copied. */
export function decidingChoice(choices: ChoiceMap, host: string, path: string): Choice | undefined {
  for (let at: string | null = path; at !== null; at = parentPath(at)) {
    const found = choices.get(directoryKey(host, at))
    if (found !== undefined) return found
  }
  return undefined
}

/** The policy that a directory is copied with, or null when it is not copied. */
export function policyOf(choices: ChoiceMap, host: string, path: string): string | null {
  return decidingChoice(choices, host, path)?.policy ?? null
}

/**
 * The choices without the ones that say what the directory above says
 * already. A configuration file made from the rest names no directory twice.
 */
export function withoutRepeats(choices: Choice[]): Choice[] {
  // A directory above has the shorter path, so it is decided first.
  const ordered = [...choices].sort((a, b) => a.path.length - b.path.length)
  const kept: ChoiceMap = new Map()
  for (const one of ordered) {
    const parent = parentPath(one.path)
    const above = parent === null ? null : policyOf(kept, one.host, parent)
    if (one.policy !== above) kept.set(directoryKey(one.host, one.path), one)
  }
  return [...kept.values()]
}

/** What one choice covers: the directory without the directories below that have a choice of their own. */
export interface Source {
  host: string
  path: string
  policy: string | null
  /** True for a scanned directory that no owner chose anything for. It is counted, and is no part of the plan. */
  implied: boolean
  /** The numbers of what the choice covers. Null when no scan result that is in use has the directory. */
  numbers: DirectoryNumbers | null
  /** The nearest directories below that have a choice of their own, by their paths. */
  below: string[]
}

function minus(whole: DirectoryNumbers, parts: DirectoryNumbers[]): DirectoryNumbers {
  const left = (pick: (one: DirectoryNumbers) => number): number =>
    Math.max(0, parts.reduce((rest, part) => rest - pick(part), pick(whole)))
  const counted = whole.smallFiles !== null && whole.smallBytes !== null && parts.every((part) => part.smallFiles !== null && part.smallBytes !== null)
  return {
    files: left((one) => one.files),
    size: left((one) => one.size),
    changed1d: left((one) => one.changed1d),
    changed7d: left((one) => one.changed7d),
    changed30d: left((one) => one.changed30d),
    smallFiles: counted ? left((one) => one.smallFiles ?? 0) : null,
    smallBytes: counted ? left((one) => one.smallBytes ?? 0) : null,
  }
}

/**
 * What each choice covers, with its numbers.
 *
 * `scanned` are the scanned directories of the scan results that are in use.
 * One that no owner chose anything for is added as a source of its own, with
 * the policy of the directory above when there is one: its numbers are the
 * only ones that are known of what that choice covers.
 *
 * A directory below that has no numbers cannot be taken off the one above, so
 * the one above counts it too.
 */
export function sourcesOf(
  choices: Choice[],
  scanned: { host: string, path: string }[],
  numbersOf: (host: string, path: string) => DirectoryNumbers | undefined,
): Source[] {
  const chosen = choiceMap(choices)
  const all: (Choice & { implied: boolean })[] = choices.map((one) => ({ ...one, implied: false }))
  for (const root of scanned) {
    if (chosen.has(directoryKey(root.host, root.path))) continue
    all.push({ host: root.host, path: root.path, policy: policyOf(chosen, root.host, root.path), implied: true })
  }
  const every = choiceMap(all)

  const below = new Map<string, Choice[]>()
  for (const one of all) {
    const parent = parentPath(one.path)
    const above = parent === null ? undefined : decidingChoice(every, one.host, parent)
    if (above === undefined) continue
    const key = directoryKey(above.host, above.path)
    below.set(key, [...below.get(key) ?? [], one])
  }

  return all.map((one) => {
    const under = below.get(directoryKey(one.host, one.path)) ?? []
    const whole = numbersOf(one.host, one.path)
    return {
      host: one.host,
      path: one.path,
      policy: one.policy,
      implied: one.implied,
      numbers: whole === undefined ? null : minus(whole, under.flatMap((part) => numbersOf(part.host, part.path) ?? [])),
      below: under.map((part) => part.path).sort(),
    }
  })
}

/** The hosts whose directories each policy copies. A policy may copy the directories of one host only. */
export function hostsOfPolicies(choices: Choice[]): Map<string, string[]> {
  const hosts = new Map<string, Set<string>>()
  for (const one of choices) {
    if (one.policy === null) continue
    hosts.set(one.policy, (hosts.get(one.policy) ?? new Set()).add(one.host))
  }
  return new Map([...hosts].map(([policy, set]) => [policy, [...set].sort()]))
}

/** Whether a choice is for a directory at or under a scanned directory of the host. */
export function isUnderScanned(scanned: { host: string, path: string }[], host: string, path: string): boolean {
  return scanned.some((root) => root.host === host && (root.path === path || isAbove(root.path, path)))
}
