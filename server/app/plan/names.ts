/**
 * The limits and the names of a plan: what a policy may be called and what
 * its numbers may be, the three policies that a new plan starts with, and
 * the name that a directory gets in a configuration file.
 *
 * The screen and the server use the same checks, so this file has nothing
 * that only the server can load.
 */

import type { Plan, Policy } from "./model"
import { hostsOfPolicies } from "./model"
import { baseName, isPlanPath, relativePath, SCANNED } from "./paths"

/** The policies of one service. The screens tell them apart by a color and a name, and there are eight colors. */
export const MAX_POLICIES = 8

/** The directories that the owners of one service chose something for. */
export const MAX_CHOICES = 1000

export const MAX_POLICY_NAME = 64

/**
 * The longest interval between two runs, in days. A crontab line cannot say
 * "every N days": the line starts the policy on the first day of a month and
 * every N days after it, which is never a longer interval than N days up to
 * this number.
 */
export const MAX_EVERY_DAYS = 31

export const MAX_KEEP_SNAPSHOTS = 3650

/** The interval of a policy that runs once a week, which has a day of the week. */
export const WEEKLY = 7

const MINUTES_PER_DAY = 24 * 60

/** The longest path of a directory, in UTF-16 code units. Linux gives a path 4,096 bytes. */
const MAX_PATH = 4096

/** What `zuke` accepts as the name of a policy and of a source: it becomes the name of a directory at every destination. */
const NAME = /^[A-Za-z0-9._-]+$/

export function isPolicyName(text: string): boolean {
  return text.length <= MAX_POLICY_NAME && NAME.test(text) && text !== "." && text !== ".."
}

/** The three policies that a plan starts with. The owner chooses their destinations. */
export const FIRST_POLICIES: Pick<Policy, "name" | "everyDays" | "keepSnapshots">[] = [
  { name: "daily", everyDays: 1, keepSnapshots: 30 },
  { name: "weekly", everyDays: 7, keepSnapshots: 8 },
  { name: "monthly", everyDays: 31, keepSnapshots: 12 },
]

/** The interval of a policy in words. */
export function everyLabel(days: number): string {
  if (days === 1) return "毎日"
  if (days === WEEKLY) return "毎週"
  if (days === MAX_EVERY_DAYS) return "毎月"
  return `${days} 日ごと`
}

export const WEEKDAYS = ["日曜", "月曜", "火曜", "水曜", "木曜", "金曜", "土曜"] as const

/** A time of day as `HH:MM`. */
export function minuteText(minute: number): string {
  const hours = Math.floor(minute / 60)
  return `${String(hours).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`
}

/** The minutes after midnight of a text `HH:MM`, or null when the text is no time of day. */
export function minuteOf(text: string): number | null {
  const found = /^(\d{1,2}):(\d{2})$/.exec(text.trim())
  if (found === null) return null
  const minute = Number(found[1]) * 60 + Number(found[2])
  return Number(found[2]) < 60 && minute < MINUTES_PER_DAY ? minute : null
}

const MAX_SOURCE_NAME = 100

/**
 * The name that a directory gets as a source of a configuration file, before
 * it is made one of a kind: its path under the scanned directory, with `-`
 * for `/` and `_` for every character that a name may not have. The scanned
 * directory itself gets its own last name, and the root directory `root`.
 */
export function sourceNameOf(root: string, path: string): string {
  // The root directory has no name of its own.
  if (path === "/") return "root"
  const relative = relativePath(root, path)
  const words = relative === null || relative === SCANNED ? baseName(path) : relative
  // By character and not by code unit: a character outside the basic plane is one `_`.
  const name = words.replaceAll("/", "-").replace(/[^A-Za-z0-9._-]/gu, "_").slice(0, MAX_SOURCE_NAME)
  // `zuke` takes no name that is `.` or `..`: a file system reads them as directories.
  return name === "" || name === "." || name === ".." ? `dir${"_".repeat(name.length)}` : name
}

/** `name`, or `name` with the first number after it that makes a name that is not taken. */
export function freeName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name
  for (let number = 2; ; number++) {
    const next = `${name}-${number}`
    if (!taken.has(next)) return next
  }
}

/** What is wrong with a plan, each with the policy or the directory that it is about. */
export interface PlanProblem {
  /** The id of the policy, when the problem is about one. */
  policy?: string
  /** The directory, when the problem is about one. */
  directory?: { host: string, path: string }
  message: string
}

function isCount(value: number, least: number, most: number): boolean {
  return Number.isInteger(value) && value >= least && value <= most
}

/**
 * What stops a plan from being saved, as far as the plan itself says. That a
 * destination exists and may be chosen, and that a new directory is in a scan
 * result, is checked by the server, which has the tables.
 */
export function problemsOf(plan: Plan): PlanProblem[] {
  const problems: PlanProblem[] = []
  const { policies, choices } = plan
  if (policies.length > MAX_POLICIES) problems.push({ message: `ポリシーは ${MAX_POLICIES} 個までです。` })
  if (choices.length > MAX_CHOICES) problems.push({ message: `ポリシーを選べる directory は ${MAX_CHOICES} 個までです。` })

  const ids = new Set<string>()
  const names = new Map<string, number>()
  const slots = new Set<number>()
  for (const one of policies) {
    names.set(one.name, (names.get(one.name) ?? 0) + 1)
    if (ids.has(one.id) || !isCount(one.slot, 1, MAX_POLICIES) || slots.has(one.slot)) {
      problems.push({ policy: one.id, message: "ポリシーを読めませんでした。画面を読み込み直してください。" })
    }
    ids.add(one.id)
    slots.add(one.slot)
  }

  const hosts = hostsOfPolicies(choices)
  for (const one of policies) {
    const about = { policy: one.id }
    if (!isPolicyName(one.name)) {
      problems.push({ ...about, message: `ポリシーの名前は、英数字と . _ - だけで、${MAX_POLICY_NAME} 文字までで入力してください。` })
    } else if ((names.get(one.name) ?? 0) > 1) {
      problems.push({ ...about, message: `ポリシーの名前 ${one.name} が重なっています。保存先での場所の名前になるので、別の名前にしてください。` })
    }
    if (!isCount(one.everyDays, 1, MAX_EVERY_DAYS)) {
      problems.push({ ...about, message: `${one.name}: 写す間隔は、1 日から ${MAX_EVERY_DAYS} 日までの日数で入力してください。` })
    }
    if (!isCount(one.keepSnapshots, 1, MAX_KEEP_SNAPSHOTS)) {
      problems.push({ ...about, message: `${one.name}: 残す数は、1 個から ${MAX_KEEP_SNAPSHOTS} 個までで入力してください。` })
    }
    if (!isCount(one.startMinute, 0, MINUTES_PER_DAY - 1)) {
      problems.push({ ...about, message: `${one.name}: 起動する時刻を、00:00 から 23:59 までで入力してください。` })
    }
    if (one.everyDays === WEEKLY ? one.weekday === null || !isCount(one.weekday, 0, 6) : one.weekday !== null) {
      problems.push({ ...about, message: `${one.name}: 写す間隔が 7 日のポリシーは、曜日を選んでください。` })
    }
    const copies = hosts.get(one.id) ?? []
    if (copies.length > 0 && one.destination === null) {
      problems.push({ ...about, message: `${one.name}: directory を写すポリシーは、保存先を選んでください。` })
    }
    if (copies.length > 1) {
      problems.push({ ...about, message: `${one.name}: 1 つのポリシーが写せるのは、1 つのホストの directory だけです (${copies.join("、")})。ホストごとに、別のポリシーを選んでください。` })
    }
  }

  const seen = new Set<string>()
  for (const one of choices) {
    const directory = { host: one.host, path: one.path }
    const key = JSON.stringify([one.host, one.path])
    if (one.host === "" || one.path.length > MAX_PATH || !isPlanPath(one.path) || seen.has(key) || (one.policy !== null && !ids.has(one.policy))) {
      problems.push({ directory, message: "directory の選択を読めませんでした。画面を読み込み直してください。" })
    }
    seen.add(key)
  }
  return problems
}
