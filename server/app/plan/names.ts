/**
 * The limits and the names of a plan: what a policy may be called and what
 * its numbers may be, the three policies that a new plan starts with, and
 * the name that a directory gets in a configuration file.
 *
 * The screen and the server use the same checks, so this file has nothing
 * that only the server can load.
 */

import type { Command, Plan, Policy } from "./model"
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

/** The commands that one plan has before the copies, for every policy and for each one together. */
export const MAX_COMMANDS = 32

/** The longest line of a command, and the longest text of its environment variables, in UTF-16 code units. */
export const MAX_COMMAND_LINE = 4000

/** What `zuke` uses for a policy that says nothing: the percentage of the files that one run may remove, and the time that it waits for a command. */
export const DEFAULT_MAX_REMOVED = 50
export const DEFAULT_TIMEOUT = "1h"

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

/**
 * Whether a text is a path of a host as a configuration file takes one: it is
 * absolute, so that it means the same place whatever directory cron starts
 * `zuke` in. It is typed into a box of one line, so it has no control
 * character.
 */
export function isHostPath(text: string): boolean {
  // eslint-disable-next-line no-control-regex
  return text.startsWith("/") && text.length <= MAX_PATH && !/[\u0000-\u001f\u007f]/.test(text) && text.isWellFormed()
}

const DURATION = /^(?:[0-9]+[smhd])+$/
const UNIT_NANOSECONDS = { s: 1_000_000_000n, m: 60_000_000_000n, h: 3_600_000_000_000n, d: 86_400_000_000_000n }

/** The longest duration that `zuke` reads: it counts in nanoseconds, in 63 bits. */
const MAX_NANOSECONDS = 2n ** 63n - 1n

/** Whether `zuke` takes a text as the time that it waits for a command: a duration such as `30m` or `1h30m` that is longer than zero. */
export function isTimeout(text: string): boolean {
  if (!DURATION.test(text)) return false
  let total = 0n
  for (const [, digits, unit] of text.matchAll(/([0-9]+)([smhd])/g)) {
    total += BigInt(digits ?? "0") * UNIT_NANOSECONDS[unit as keyof typeof UNIT_NANOSECONDS]
  }
  return total > 0n && total <= MAX_NANOSECONDS
}

/** The name of an environment variable that a shell can read. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * The environment variables of a command, from the lines that an owner typed:
 * `NAME=value` on a line each. A value is everything after the first `=`, as
 * it is. A line with nothing on it is passed over.
 */
export function readEnv(text: string): { variables: [name: string, value: string][] } | { error: string } {
  const variables: [string, string][] = []
  const names = new Set<string>()
  for (const line of text.split(/\r\n?|\n/)) {
    if (line.trim() === "") continue
    const cut = line.indexOf("=")
    const name = cut === -1 ? line : line.slice(0, cut)
    if (cut === -1 || !ENV_NAME.test(name)) return { error: "環境変数は、1 行に 1 つ、名前=値 の形で入力してください。名前に使えるのは、英数字と _ です。" }
    if (names.has(name)) return { error: `環境変数 ${name} が重なっています。` }
    names.add(name)
    variables.push([name, line.slice(cut + 1)])
  }
  return { variables }
}

/**
 * Whether a command line has `\\%`, which is how a crontab writes a `%`. cron
 * takes the backslash away before it hands the line to the shell. A line
 * here goes to the shell as it is, and the backslash stays where a shell
 * keeps one: `date '+\\%Y'` prints `\\2026`.
 */
export function hasCronPercent(line: string): boolean {
  return line.includes("\\%")
}

/** What a place of a command line is inside of: the words of a command, or a text in double quotes. */
type Inside =
  /** `close` is what ends a command that is inside another text: `)` for `$( )`, a back quote, or null for the line itself. */
  | { kind: "words", close: ")" | "`" | null, depth: number }
  | { kind: "quoted" }

/**
 * Whether a command line has a pipe whose left side can fail without the
 * line failing: `/bin/sh` answers with the result of the last command of a
 * pipe. A line that turns `pipefail` on says that its writer knows.
 *
 * A `|` in quotes or after a backslash is a character of an argument
 * (`grep -E 'a|b'`, `sed 's|a|b|'`) and is no pipe. A command in `$( )` or in
 * back quotes has pipes of its own, also inside double quotes.
 */
export function hasUncheckedPipe(line: string): boolean {
  if (line.includes("pipefail")) return false
  const stack: Inside[] = [{ kind: "words", close: null, depth: 0 }]
  for (let at = 0; at < line.length; at++) {
    const top = stack.at(-1)
    if (top === undefined) return false
    const here = line[at]
    const opensCommand = here === "$" && line[at + 1] === "("
    if (here === "\\") {
      at++
    } else if (top.kind === "quoted") {
      if (here === "\"") stack.pop()
      else if (here === "`") stack.push({ kind: "words", close: "`", depth: 0 })
      else if (opensCommand) stack.push({ kind: "words", close: ")", depth: 0 })
      if (opensCommand) at++
    } else if (here === "'") {
      const end = line.indexOf("'", at + 1)
      at = end === -1 ? line.length : end
    } else if (here === "\"") {
      stack.push({ kind: "quoted" })
    } else if (here === "`") {
      if (top.close === "`") stack.pop()
      else stack.push({ kind: "words", close: "`", depth: 0 })
    } else if (opensCommand) {
      stack.push({ kind: "words", close: ")", depth: 0 })
      at++
    } else if (here === "(" && top.close === ")") {
      top.depth++
    } else if (here === ")" && top.close === ")") {
      if (top.depth === 0) stack.pop()
      else top.depth--
    } else if (here === "|") {
      // `||` is an or, and `>|` writes over a file.
      if (line[at + 1] === "|") at++
      else if (line[at - 1] !== ">") return true
    }
  }
  return false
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
  /** The id of the command, when the problem is about one. */
  command?: string
  /** The value of the policy or of the command that the problem is about, when it is about one that has a box of its own. */
  field?: PlanField
  message: string
}

/** The values of a policy that its row shows only when it is open. */
export const DETAIL_FIELDS = ["maxRemoved", "lockFile", "credentialsFile"] as const

export type PlanField = typeof DETAIL_FIELDS[number] | "line" | "cwd" | "env" | "timeout"

/** What is wrong with one value of a policy or of a command, or null. */
export function problemOf(problems: PlanProblem[], about: { policy: string } | { command: string }, field: PlanField): string | null {
  const found = problems.find((one) => one.field === field && ("policy" in about ? one.policy === about.policy : one.command === about.command))
  return found?.message ?? null
}

function isCount(value: number, least: number, most: number): boolean {
  return Number.isInteger(value) && value >= least && value <= most
}

/** What is wrong with the commands of a plan. `policies` are the ids of its policies. */
function commandProblems(commands: Command[], policies: ReadonlySet<string>): PlanProblem[] {
  const problems: PlanProblem[] = []
  if (commands.length > MAX_COMMANDS) problems.push({ message: `コピーの前のコマンドは ${MAX_COMMANDS} 個までです。` })
  const seen = new Set<string>()
  commands.forEach((one, index) => {
    const about = { command: one.id }
    const row = `コピーの前のコマンド (${index + 1} 行目)`
    if (one.id === "" || seen.has(one.id) || (one.policy !== null && !policies.has(one.policy))) {
      problems.push({ ...about, message: "コピーの前のコマンドを読めませんでした。画面を読み込み直してください。" })
    }
    seen.add(one.id)
    if (one.line.trim() === "") {
      problems.push({ ...about, field: "line", message: `${row}: コマンドを入力してください。要らない行は、消してください。` })
    } else if (/[\r\n]/.test(one.line) || one.line.length > MAX_COMMAND_LINE) {
      problems.push({ ...about, field: "line", message: `${row}: コマンドは、1 行で、${MAX_COMMAND_LINE} 文字までで入力してください。` })
    }
    if (one.cwd !== "" && !isHostPath(one.cwd)) {
      problems.push({ ...about, field: "cwd", message: `${row}: 実行する directory は、/ で始まる path で入力してください。` })
    }
    const env = one.env.length > MAX_COMMAND_LINE ? { error: `環境変数は、${MAX_COMMAND_LINE} 文字までで入力してください。` } : readEnv(one.env)
    if ("error" in env) problems.push({ ...about, field: "env", message: `${row}: ${env.error}` })
    if (one.timeout !== "" && !isTimeout(one.timeout)) {
      problems.push({ ...about, field: "timeout", message: `${row}: 待つ時間の上限は、30m や 1h のように、数と単位 (s、m、h、d) を並べて入力してください。` })
    }
  })
  return problems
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
    if (one.maxRemoved !== null && !isCount(one.maxRemoved, 0, 100)) {
      problems.push({ ...about, field: "maxRemoved", message: `${one.name}: 消えるファイルの上限は、0 から 100 までの整数で入力してください。` })
    }
    if (one.lockFile !== "" && !isHostPath(one.lockFile)) {
      problems.push({ ...about, field: "lockFile", message: `${one.name}: lock のファイルは、/ で始まる path で入力してください。` })
    }
    if (one.credentialsFile !== "" && !isHostPath(one.credentialsFile)) {
      problems.push({ ...about, field: "credentialsFile", message: `${one.name}: 鍵のファイルは、/ で始まる path で入力してください。` })
    }
  }

  // Two policies of one host that lock one file each take a run of the other for a run of their own, and copy nothing.
  const locks = new Map<string, Policy[]>()
  for (const one of policies) {
    if (one.lockFile === "") continue
    for (const host of hosts.get(one.id) ?? []) {
      const key = JSON.stringify([host, one.lockFile])
      locks.set(key, [...locks.get(key) ?? [], one])
    }
  }
  const sharing = new Set([...locks.values()].filter((same) => same.length > 1).flat())
  for (const one of sharing) {
    problems.push({ policy: one.id, field: "lockFile", message: `${one.name}: lock のファイルが、同じホストの別のポリシーと同じです。ポリシーごとに、別のファイルにしてください。` })
  }

  problems.push(...commandProblems(plan.commands, ids))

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
