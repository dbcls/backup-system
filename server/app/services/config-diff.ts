/**
 * Whether the configuration file on a host is the one that the Zuke server
 * puts out now, and the lines that are not (`docs/server.md`).
 *
 * **What is compared is the copy that `zuke run` sends.** A copy has no
 * token, and the values of the environment variables of its commands are
 * null. The file that the Zuke server puts out is brought into the same
 * shape before the two are compared, so neither a token nor a value of a
 * variable is ever in what is shown.
 *
 * **The name of the service is not compared.** An owner who renames a
 * service does not have to replace the files on the hosts.
 *
 * **The two are compared as the text of a configuration file**, line by
 * line, as an owner would compare two files with `diff`: replacing the file
 * on the host with the one that is put out changes exactly these lines.
 *
 * The functions are pure.
 */

import { configCopyText } from "./config-copy"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function withoutValues(commands: unknown): unknown {
  if (!Array.isArray(commands)) return commands
  return commands.map((one: unknown) => {
    if (!isRecord(one) || !isRecord(one.env)) return one
    return { ...one, env: Object.fromEntries(Object.keys(one.env).map((name) => [name, null])) }
  })
}

/**
 * A configuration file as `zuke run` would send it: without the token, and
 * with the names of the environment variables only.
 */
export function sentCopy(config: unknown): unknown {
  if (!isRecord(config)) return config
  const sent: Record<string, unknown> = { ...config }
  if (isRecord(config.server)) {
    const { token: _token, ...server } = config.server
    sent.server = server
  }
  if (Object.hasOwn(config, "before")) sent.before = withoutValues(config.before)
  if (Array.isArray(config.policies)) {
    sent.policies = config.policies.map((policy: unknown) =>
      isRecord(policy) && Object.hasOwn(policy, "before") ? { ...policy, before: withoutValues(policy.before) } : policy)
  }
  return sent
}

/** `expected` with the name that the copy has for the service, when both have one. */
function withLabelOf(copy: unknown, expected: unknown): unknown {
  if (!isRecord(copy) || !isRecord(expected) || !isRecord(copy.service) || !isRecord(expected.service)) return expected
  if (typeof copy.service.label !== "string" || typeof expected.service.label !== "string") return expected
  return { ...expected, service: { ...expected.service, label: copy.service.label } }
}

export type DiffKind =
  /** In both. */
  | "same"
  /** In the first only: replacing the first with the second takes the line away. */
  | "removed"
  /** In the second only: replacing the first with the second puts the line in. */
  | "added"
  /** Lines of both that are left out, far from a line that differs. `text` is how many. */
  | "skipped"

export interface DiffLine {
  kind: DiffKind
  text: string
}

/** The cells of the table that the longest common run of lines is found with. Past it, the lines between the two ends are not matched. */
const MATCH_CELLS = 1_000_000

/**
 * Every line of `before` and of `after`, in an order that reads as both:
 * the lines without the added ones are `before`, and the lines without the
 * removed ones are `after`. The lines that are in both are as many as there
 * can be. Where lines were replaced, the removed ones come first.
 */
export function diffLines(before: string[], after: string[]): DiffLine[] {
  let head = 0
  while (head < before.length && head < after.length && before[head] === after[head]) head++
  let tail = 0
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++

  const a = before.slice(head, before.length - tail)
  const b = after.slice(head, after.length - tail)
  const same = (text: string): DiffLine => ({ kind: "same", text })
  const middle: DiffLine[] = []

  if (a.length * b.length > MATCH_CELLS) {
    // Too much differs to say which lines stayed: all of the one, then all of the other.
    middle.push(...a.map((text): DiffLine => ({ kind: "removed", text })), ...b.map((text): DiffLine => ({ kind: "added", text })))
  } else {
    // common[i * width + j] is how many lines the first i of `a` and the first j of `b` have in common, in order.
    // No value is over a thousand: the shorter of the two has at most that many lines.
    const width = b.length + 1
    const common = new Uint16Array((a.length + 1) * width)
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        common[i * width + j] = a[i - 1] === b[j - 1]
          ? (common[(i - 1) * width + j - 1] ?? 0) + 1
          : Math.max(common[(i - 1) * width + j] ?? 0, common[i * width + j - 1] ?? 0)
      }
    }
    // From the end to the start. The added lines of a place are taken first, so they come last when the order is turned round.
    const backwards: DiffLine[] = []
    let i = a.length
    let j = b.length
    while (i > 0 || j > 0) {
      if (i > 0 && j > 0 && a[i - 1] === b[j - 1]) {
        backwards.push(same(a[i - 1] ?? ""))
        i--
        j--
      } else if (j > 0 && (i === 0 || (common[i * width + j - 1] ?? 0) >= (common[(i - 1) * width + j] ?? 0))) {
        backwards.push({ kind: "added", text: b[j - 1] ?? "" })
        j--
      } else {
        backwards.push({ kind: "removed", text: a[i - 1] ?? "" })
        i--
      }
    }
    middle.push(...backwards.reverse())
  }

  return [...before.slice(0, head).map(same), ...middle, ...before.slice(before.length - tail).map(same)]
}

/** The lines around a difference that are shown with it. */
export const DIFF_CONTEXT = 3

/**
 * The lines that differ, with `context` lines of both before and after each,
 * and one line in the place of every run of lines that is left out.
 */
export function nearDifferences(lines: DiffLine[], context = DIFF_CONTEXT): DiffLine[] {
  const shown = new Array<boolean>(lines.length).fill(false)
  lines.forEach((line, index) => {
    if (line.kind === "same") return
    for (let near = Math.max(0, index - context); near <= Math.min(lines.length - 1, index + context); near++) shown[near] = true
  })
  const kept: DiffLine[] = []
  let left = 0
  lines.forEach((line, index) => {
    if (shown[index] === true) {
      if (left > 0) kept.push({ kind: "skipped", text: String(left) })
      left = 0
      kept.push(line)
    } else {
      left++
    }
  })
  if (left > 0 && kept.length > 0) kept.push({ kind: "skipped", text: String(left) })
  return kept
}

export type Compared =
  | { same: true }
  /** `lines` are the lines of the copy and of the file, each said to be in one or in both. Null when they were not asked for. */
  | { same: false, lines: DiffLine[] | null }

/**
 * The copy that a host sent, compared with the configuration file that the
 * Zuke server puts out for the host. A removed line is on the host only, and
 * an added line is in the file that is put out only.
 *
 * `lines: false` says only whether the two are the same: matching the lines
 * of two large files takes time that a screen without them need not spend.
 */
export function compareCopy(copy: unknown, put: unknown, more: { lines: boolean }): Compared {
  const onHost = configCopyText(copy)
  const expected = configCopyText(withLabelOf(copy, sentCopy(put)))
  if (onHost === expected) return { same: true }
  if (!more.lines) return { same: false, lines: null }
  const linesOf = (text: string) => text.replace(/\n$/, "").split("\n")
  return { same: false, lines: diffLines(linesOf(onHost), linesOf(expected)) }
}
