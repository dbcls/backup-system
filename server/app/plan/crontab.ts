/**
 * The crontab line that starts a policy (`docs/server.md`).
 *
 * **A line never leaves more days between two runs than the policy says.**
 * A crontab cannot say "every N days", so a policy of N days starts on the
 * first day of a month and every N days after it. The last run of a month and
 * the first of the next are closer than N days. The Zuke server decides that
 * a result is late by the interval of the policy, and a longer gap would be
 * reported.
 *
 * The functions are pure.
 */

import type { Policy } from "./model"
import { everyLabel, MAX_EVERY_DAYS, minuteText, WEEKDAYS, WEEKLY } from "./names"

type Timed = Pick<Policy, "everyDays" | "startMinute" | "weekday">

/** The five fields of a crontab line: minute, hour, day of the month, month, day of the week. */
export function cronFields(policy: Timed): string {
  const minute = policy.startMinute % 60
  const hour = Math.floor(policy.startMinute / 60)
  if (policy.everyDays === 1) return `${minute} ${hour} * * *`
  if (policy.everyDays === WEEKLY) return `${minute} ${hour} * * ${policy.weekday ?? 0}`
  // A step of 31 would say the same, and reads as something that it is not.
  if (policy.everyDays >= MAX_EVERY_DAYS) return `${minute} ${hour} 1 * *`
  return `${minute} ${hour} */${policy.everyDays} * *`
}

/** When a policy starts, in words. */
export function startLabel(policy: Timed): string {
  const time = minuteText(policy.startMinute)
  if (policy.everyDays === 1) return `毎日 ${time}`
  if (policy.everyDays === WEEKLY) return `毎週 ${WEEKDAYS[policy.weekday ?? 0] ?? ""} ${time}`
  if (policy.everyDays >= MAX_EVERY_DAYS) return `毎月 1 日 ${time}`
  return `毎月 1 日から ${everyLabel(policy.everyDays)} ${time}`
}

/** What stands in a line for the two paths that only the owner knows. */
const ZUKE_PATH = "<zuke の path>"
const CONFIG_PATH = "<zuke.json の path>"

/** What an owner types on a host to run a policy once. The name of a policy has no character that a shell reads as something else. */
export function runCommand(policy: Pick<Policy, "name">, more: { dryRun?: boolean } = {}): string {
  return `zuke run --config ${CONFIG_PATH} --policy ${policy.name}${more.dryRun === true ? " --dry-run" : ""}`
}

/** The crontab line of a policy. cron does not look for `zuke` where a shell of the owner does, so the line names its path. */
export function crontabLine(policy: Timed & Pick<Policy, "name">): string {
  return `${cronFields(policy)} ${ZUKE_PATH} run --config ${CONFIG_PATH} --policy ${policy.name}`
}
