import fc from "fast-check"
import { describe, expect, it } from "vitest"

import type { Choice, Command, Plan, Policy } from "./model"
import { DETAIL_FIELDS, everyLabel, FIRST_POLICIES, freeName, hasCronPercent, hasUncheckedPipe, isHostPath, isPolicyName, isTimeout, MAX_CHOICES, MAX_COMMAND_LINE, MAX_COMMANDS, MAX_POLICIES, minuteOf, minuteText, type PlanField, problemOf, problemsOf, readEnv, sourceNameOf } from "./names"

/** The rule of `docs/config.md` for the name of a policy and of a source. */
function accepted(name: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(name) && name !== "." && name !== ".."
}

const pathName = fc.oneof(
  fc.constantFrom("a", ".", "..", "...", " ", "日本語", "a b", "-", "_", "*?[", "😀"),
  fc.string({ unit: "binary", minLength: 1, maxLength: 150 }).filter((text) => !text.includes("/")),
)

function policy(over: Partial<Policy> = {}): Policy {
  return { id: "1", name: "daily", everyDays: 1, keepSnapshots: 30, destination: "d", startMinute: 0, weekday: null, slot: 1, maxRemoved: null, lockFile: "", credentialsFile: "", ...over }
}

function command(over: Partial<Command> = {}): Command {
  return { id: "c1", policy: null, line: "true", cwd: "", env: "", timeout: "", ...over }
}

const hostPath = fc.stringMatching(/^\/[A-Za-z0-9 ._/-]{0,40}$/)

const validCommand = fc.record({
  /** Which policy the command is for. A number with no policy means every policy. */
  of: fc.option(fc.nat(MAX_POLICIES - 1)),
  line: fc.stringMatching(/^[!-~][ -~]{0,60}$/),
  cwd: fc.oneof(fc.constant(""), hostPath),
  env: fc.uniqueArray(fc.tuple(fc.stringMatching(/^[A-Za-z_][A-Za-z0-9_]{0,10}$/), fc.stringMatching(/^[ -~]{0,20}$/)), { maxLength: 4, selector: ([name]) => name })
    .map((all) => all.map(([name, value]) => `${name}=${value}`).join("\n")),
  timeout: fc.oneof(fc.constant(""), fc.tuple(fc.integer({ min: 1, max: 100_000 }), fc.constantFrom("s", "m", "h", "d")).map(([count, unit]) => `${count}${unit}`)),
})

/** Plans that have nothing wrong: each policy copies directories of one host. */
const validPolicies = fc.uniqueArray(
  fc.record({
    name: fc.stringMatching(/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}$/),
    everyDays: fc.integer({ min: 1, max: 31 }),
    keepSnapshots: fc.integer({ min: 1, max: 3650 }),
    startMinute: fc.integer({ min: 0, max: 1439 }),
    weekday: fc.integer({ min: 0, max: 6 }),
    directories: fc.uniqueArray(fc.nat(20), { maxLength: 4 }),
    maxRemoved: fc.option(fc.integer({ min: 0, max: 100 })),
    lockFile: fc.oneof(fc.constant(""), hostPath),
    credentialsFile: fc.oneof(fc.constant(""), hostPath),
  }),
  { maxLength: MAX_POLICIES, selector: (one) => one.name },
)

const validPlan: fc.Arbitrary<Plan> = fc.tuple(validPolicies, fc.array(validCommand, { maxLength: MAX_COMMANDS })).map(([all, commands]) => ({
  policies: all.map((one, i) => policy({
    id: String(i),
    slot: i + 1,
    name: one.name,
    everyDays: one.everyDays,
    keepSnapshots: one.keepSnapshots,
    startMinute: one.startMinute,
    weekday: one.everyDays === 7 ? one.weekday : null,
    destination: one.directories.length > 0 ? "d" : null,
    maxRemoved: one.maxRemoved,
    // Each policy has a lock file of its own: two policies of one host cannot lock one file.
    lockFile: one.lockFile === "" ? "" : `/lock-${i}`,
    credentialsFile: one.credentialsFile,
  })),
  choices: all.flatMap((one, i) => one.directories.map((n) => ({ host: `h${i % 2}`, path: `/p${i}/${n}`, policy: String(i) }))),
  commands: commands.map(({ of, ...rest }, i) => ({ ...rest, id: `c${i}`, policy: of !== null && of < all.length ? String(of) : null })),
}))

const one = (over: Partial<Policy>, choices: Choice[] = []): Plan => ({ policies: [policy(over)], choices, commands: [] })

describe("isPolicyName", () => {
  it.each(["a", "A.b_c-1", "...", ".x", "x".repeat(64)])("takes %j", (name) => {
    expect(isPolicyName(name)).toBe(true)
  })

  it.each(["", ".", "..", "a b", "a/b", "日本", "a\n", "x".repeat(65)])("refuses %j", (name) => {
    expect(isPolicyName(name)).toBe(false)
  })
})

describe("sourceNameOf", () => {
  it.each([
    ["/data", "/data/a/b", "a-b"],
    ["/data/", "/data/a b", "a_b"],
    ["/data/my", "/data/my", "my"],
    ["/", "/", "root"],
    ["/", "/etc/x", "etc-x"],
    ["/data", "/data/日本", "__"],
    ["/data", "/data/...", "..."],
  ])("names the directory of the scan %j at %j as %j", (root, path, name) => {
    expect(sourceNameOf(root, path)).toBe(name)
  })

  it("gives a name that zuke accepts for any directory", () => {
    fc.assert(fc.property(fc.array(pathName, { maxLength: 3 }), fc.array(pathName, { maxLength: 4 }), (rootNames, below) => {
      const root = `/${rootNames.join("/")}`
      const path = `/${[...rootNames, ...below].join("/")}`

      expect(accepted(sourceNameOf(root, path))).toBe(true)
    }), { numRuns: 500 })
  })

  it("puts one _ for one character that a name may not have, also outside the basic plane", () => {
    expect(sourceNameOf("/data", "/data/a😀b")).toBe("a_b")
  })
})

describe("freeName", () => {
  it("never returns a taken name, and keeps the name as the start", () => {
    const short = fc.constantFrom("a", "a-2", "a-3", "a-4", "b", "a-2-2")

    fc.assert(fc.property(short, fc.uniqueArray(short), (name, names) => {
      const taken = new Set<string>(names)
      const free = freeName(name, taken)

      expect(taken.has(free)).toBe(false)
      expect(free.startsWith(name)).toBe(true)
      expect(accepted(free)).toBe(true)
      if (!taken.has(name)) expect(free).toBe(name)
    }))
  })

  it("takes the first number that is free", () => {
    expect(freeName("a", new Set(["a", "a-2", "a-4"]))).toBe("a-3")
  })
})

describe("minuteOf and minuteText", () => {
  it("are inverse for every minute of a day", () => {
    for (let minute = 0; minute < 1440; minute++) expect(minuteOf(minuteText(minute))).toBe(minute)
  })

  it.each(["", "24:00", "23:60", "2", "2:5", "-1:00", "002:00", "02:00:00", "ab:cd"])("reads %j as no time", (text) => {
    expect(minuteOf(text)).toBeNull()
  })

  it("reads an hour of one digit and spaces around the time", () => {
    expect(minuteOf(" 2:05 ")).toBe(125)
  })
})

describe("everyLabel and FIRST_POLICIES", () => {
  it.each([[1, "毎日"], [7, "毎週"], [31, "毎月"], [2, "2 日ごと"], [30, "30 日ごと"]])("says %d as %s", (days, words) => {
    expect(everyLabel(days)).toBe(words)
  })

  it("starts a plan with daily 30, weekly 8 and monthly 12", () => {
    expect(FIRST_POLICIES.map((p) => [p.name, p.everyDays, p.keepSnapshots])).toStrictEqual([["daily", 1, 30], ["weekly", 7, 8], ["monthly", 31, 12]])
  })
})

describe("problemsOf", () => {
  it("reports nothing for a valid plan", () => {
    fc.assert(fc.property(validPlan, (plan) => {
      expect(problemsOf(plan)).toStrictEqual([])
    }), { numRuns: 300 })
  })

  it("reports both policies of one name", () => {
    const plan = { policies: [policy(), policy({ id: "2", slot: 2 })], choices: [], commands: [] }

    expect(problemsOf(plan).map((p) => p.policy)).toStrictEqual(["1", "2"])
  })

  it("reports a policy that copies directories of two hosts", () => {
    const plan = one({}, [{ host: "h1", path: "/a", policy: "1" }, { host: "h2", path: "/a", policy: "1" }])

    expect(problemsOf(plan)).toMatchObject([{ policy: "1", message: expect.stringContaining("h1、h2") as string }])
  })

  it("reports a copying policy without a destination, and not one that copies nothing", () => {
    expect(problemsOf(one({ destination: null }, [{ host: "h", path: "/a", policy: "1" }]))).toHaveLength(1)
    expect(problemsOf(one({ destination: null }, [{ host: "h", path: "/a", policy: null }]))).toStrictEqual([])
  })

  it.each<[string, Partial<Policy>]>([
    ["an interval of 0 days", { everyDays: 0 }],
    ["an interval of 32 days", { everyDays: 32 }],
    ["an interval of 1.5 days", { everyDays: 1.5 }],
    ["an interval that is NaN", { everyDays: Number.NaN }],
    ["no snapshot to keep", { keepSnapshots: 0 }],
    ["too many snapshots", { keepSnapshots: 3651 }],
    ["a start before midnight", { startMinute: -1 }],
    ["a start at 24:00", { startMinute: 1440 }],
    ["no weekday for 7 days", { everyDays: 7, weekday: null }],
    ["a weekday of 7", { everyDays: 7, weekday: 7 }],
    ["a weekday of -1", { everyDays: 7, weekday: -1 }],
    ["a weekday for 1 day", { everyDays: 1, weekday: 0 }],
    ["a name with a space", { name: "a b" }],
    ["the name ..", { name: ".." }],
    ["the color 0", { slot: 0 }],
    ["the color 9", { slot: 9 }],
  ])("reports %s", (_, over) => {
    expect(problemsOf(one(over))).toMatchObject([{ policy: "1" }])
  })

  it.each(["", "a", "./a", "/a/..", "/a/../b", "/a/.", "/a/", "//a"])("reports the path %j", (path) => {
    const plan = one({}, [{ host: "h", path, policy: null }])

    expect(problemsOf(plan)).toMatchObject([{ directory: { host: "h", path } }])
  })

  it("takes a path of 4096 code units and reports one that is longer", () => {
    expect(problemsOf(one({}, [{ host: "h", path: `/${"x".repeat(4095)}`, policy: null }]))).toStrictEqual([])
    expect(problemsOf(one({}, [{ host: "h", path: `/${"x".repeat(4096)}`, policy: null }]))).toHaveLength(1)
  })

  it("reports an empty host, an unknown policy and a directory chosen twice", () => {
    expect(problemsOf(one({}, [{ host: "", path: "/a", policy: null }]))).toHaveLength(1)
    expect(problemsOf(one({}, [{ host: "h", path: "/a", policy: "none" }]))).toHaveLength(1)
    expect(problemsOf(one({}, [{ host: "h", path: "/a", policy: "1" }, { host: "h", path: "/a", policy: null }]))).toHaveLength(1)
  })

  it("reports more than 8 policies", () => {
    const policies = Array.from({ length: MAX_POLICIES + 1 }, (_, i) => policy({ id: String(i), name: `p${i}`, slot: i + 1 }))

    expect(problemsOf({ policies, choices: [], commands: [] }).length).toBeGreaterThan(0)
    expect(problemsOf({ policies: policies.slice(0, MAX_POLICIES), choices: [], commands: [] })).toStrictEqual([])
  })

  it("reports more directories than the limit", () => {
    const choices = Array.from({ length: MAX_CHOICES + 1 }, (_, i) => ({ host: "h", path: `/${i}`, policy: null }))

    expect(problemsOf({ policies: [], choices, commands: [] })).toHaveLength(1)
    expect(problemsOf({ policies: [], choices: choices.slice(1), commands: [] })).toStrictEqual([])
  })
})

describe("isHostPath", () => {
  it.each(["/", "/a", "/a b/日本/😀", "/a/../b", `/${"x".repeat(4095)}`])("takes %j", (path) => {
    expect(isHostPath(path)).toBe(true)
  })

  it.each(["", "a", "./a", "~/a", " /a", "C:\\a", `/${"x".repeat(4096)}`, "/a\n", "/a\tb", "/a\u0000", "/a\u001f", "/a\u007f", "/a\ud800", "/\udc00a"])("refuses %j", (path) => {
    expect(isHostPath(path)).toBe(false)
  })
})

/**
 * What `zuke` does with a duration, written from `durationx.Parse` and
 * `parsePositiveDuration`: pairs of ASCII digits and a unit, a total that fits
 * in 63 bits of nanoseconds, and longer than zero.
 */
function zukeTakes(text: string): boolean {
  const seconds: Record<string, bigint> = { s: 1n, m: 60n, h: 3600n, d: 86_400n }
  let digits = ""
  let total = 0n
  for (const char of text) {
    if (char >= "0" && char <= "9") {
      digits += char
      continue
    }
    const unit = Object.hasOwn(seconds, char) ? seconds[char] : undefined
    if (digits === "" || unit === undefined) return false
    total += BigInt(digits) * unit * 1_000_000_000n
    if (total > 9_223_372_036_854_775_807n) return false
    digits = ""
  }
  return digits === "" && total > 0n
}

describe("isTimeout", () => {
  it.each(["1s", "30m", "1h", "1d", "1h30m", "1d2h3m4s", "1s1h", "1h1h", "0h1s", "007m", `${"0".repeat(100)}1s`, "9223372036s", "106751d", "153722867m", "2562047h", "106751d23h47m16s"])("takes %j", (text) => {
    expect(isTimeout(text)).toBe(true)
  })

  it.each([
    "",
    "0s",
    "0h0m",
    "0d",
    "1.5h",
    "1 h",
    " 1h",
    "1h ",
    "1h\n",
    "h",
    "1",
    "1h30",
    "-1s",
    "+1s",
    "1H",
    "1ms",
    "1w",
    "１h",
    "١h",
    "1ｈ",
    "9223372037s",
    "106752d",
    "153722868m",
    "2562048h",
    "106751d23h47m17s",
    "9223372036s1s",
    `${"9".repeat(40)}s`,
  ])("refuses %j", (text) => {
    expect(isTimeout(text)).toBe(false)
  })

  it("answers as the parser of zuke does", () => {
    const piece = fc.oneof(
      fc.constantFrom("0", "1", "9", "s", "m", "h", "d", "h", "s", " ", ".", "-", "H", "１", "\n"),
      fc.constantFrom("106751", "106752", "2562047", "153722867", "9223372036", "9223372037"),
    )

    fc.assert(fc.property(fc.array(piece, { maxLength: 8 }), (pieces) => {
      const text = pieces.join("")

      expect(isTimeout(text)).toBe(zukeTakes(text))
    }), { numRuns: 2000 })
  })
})

describe("readEnv", () => {
  it.each<[string, [string, string][]]>([
    ["", []],
    ["\n  \n\t\n", []],
    ["A=1", [["A", "1"]]],
    ["_a9=", [["_a9", ""]]],
    ["A=b=c", [["A", "b=c"]]],
    ["A= \"x y\" ", [["A", " \"x y\" "]]],
    ["A=1\r\nB=2\rC=3\n", [["A", "1"], ["B", "2"], ["C", "3"]]],
    ["a=1\nA=2", [["a", "1"], ["A", "2"]]],
  ])("reads %j", (text, variables) => {
    expect(readEnv(text)).toStrictEqual({ variables })
  })

  it.each(["A", "=1", "1A=1", "A B=1", " A=1", "A =1", "export A=1", "A-B=1", "Ａ=1", "A=1\nB", "A=1\nA=2", "A=1\r\nA=1"])("refuses %j", (text) => {
    expect(readEnv(text)).toStrictEqual({ error: expect.any(String) as string })
  })

  it("reads back every variable that was written one on a line", () => {
    const name = fc.oneof(fc.stringMatching(/^[A-Za-z_][A-Za-z0-9_]{0,8}$/), fc.constantFrom("__proto__", "constructor"))
    const value = fc.string({ unit: "binary" }).filter((text) => !/[\r\n]/.test(text))

    fc.assert(fc.property(fc.uniqueArray(fc.tuple(name, value), { selector: ([key]) => key }), (variables) => {
      expect(readEnv(variables.map(([key, text]) => `${key}=${text}`).join("\n"))).toStrictEqual({ variables })
    }))
  })
})

describe("hasUncheckedPipe", () => {
  it.each(["a | b", "a|b", "pg_dump mydb | gzip > db.gz", "a || b | c", "a | b || c", "(a | b) && c"])("finds a pipe in %j", (line) => {
    expect(hasUncheckedPipe(line)).toBe(true)
  })

  it.each(["", "a", "a || b", "a >| f", "a > f; b && c", "set -o pipefail; a | b"])("finds none to warn about in %j", (line) => {
    expect(hasUncheckedPipe(line)).toBe(false)
  })

  // A `|` inside quotes, or after a backslash, is a character of an argument and starts no pipe.
  it.each([
    "grep -E 'error|warn' /data/log > /data/errors",
    "grep \"a\\|b\" /data/log",
    "sed -i 's|/old|/new|' /data/file",
    "echo \"a | b\"",
    "echo a \\| b",
    "echo 'it is not closed | b",
    "echo \"$(date)|\" > /data/stamp",
  ])("finds no pipe in %j", (line) => {
    expect(hasUncheckedPipe(line)).toBe(false)
  })

  // A command inside another text has pipes of its own.
  it.each([
    "echo \"$(pg_dump mydb | gzip -c | wc -c)\" > /data/size",
    "echo \"`a | b`\"",
    "x=$(a | b)",
    "echo `a | b`",
    "echo \"$(echo \")\" | cat)\"",
    "echo 'a' | cat",
    "echo \"a\" | cat",
    "a |& b",
    "(a; b) | c",
  ])("finds the pipe of %j", (line) => {
    expect(hasUncheckedPipe(line)).toBe(true)
  })

  it("answers for any text", () => {
    fc.assert(fc.property(fc.string({ unit: fc.constantFrom("a", " ", "|", "'", "\"", "\\", "`", "$", "(", ")", ">") }), (line) => {
      expect(typeof hasUncheckedPipe(line)).toBe("boolean")
    }))
  })

  it("finds a pipe between two commands, whatever is quoted in them", () => {
    const word = fc.constantFrom("a", "'x|y'", "\"x|y\"", "\\|", "$(b)", "\"$(b)\"", "`b`", "> f")
    const words = fc.array(word, { minLength: 1, maxLength: 4 }).map((all) => all.join(" "))
    fc.assert(fc.property(words, words, (left, right) => {
      expect(hasUncheckedPipe(`${left} | ${right}`)).toBe(true)
      expect(hasUncheckedPipe(`${left} || ${right}`)).toBe(false)
      expect(hasUncheckedPipe(`${left} ; ${right}`)).toBe(false)
    }))
  })
})

describe("hasCronPercent", () => {
  it.each(["date '+\\%Y\\%m\\%d'", "a \\% b", "\\%"])("finds the percent sign of a crontab in %j", (line) => {
    expect(hasCronPercent(line)).toBe(true)
  })

  it.each(["", "date +%Y%m%d", "printf '%s\\n' a", "a \\ % b", "100%"])("finds none in %j", (line) => {
    expect(hasCronPercent(line)).toBe(false)
  })
})

describe("problemsOf, the lock files of the policies of one host", () => {
  const two = (first: string, second: string, hosts: [string, string] = ["h", "h"]): Plan => ({
    policies: [policy({ id: "1", name: "daily", slot: 1, lockFile: first }), policy({ id: "2", name: "weekly", slot: 2, lockFile: second })],
    choices: [{ host: hosts[0], path: "/a", policy: "1" }, { host: hosts[1], path: "/b", policy: "2" }],
    commands: [],
  })

  it("reports both policies of one host that lock the same file, at the box of each", () => {
    expect(problemsOf(two("/var/lock/zuke.lock", "/var/lock/zuke.lock"))).toMatchObject([{ policy: "1", field: "lockFile" }, { policy: "2", field: "lockFile" }])
  })

  it.each<[string, Plan]>([
    ["different files", two("/var/lock/a.lock", "/var/lock/b.lock")],
    ["one file on two hosts", two("/var/lock/zuke.lock", "/var/lock/zuke.lock", ["h1", "h2"])],
    ["no file for either", two("", "")],
    ["a file for one only", two("/var/lock/zuke.lock", "")],
    ["files that differ in case", two("/var/lock/zuke.lock", "/var/lock/Zuke.lock")],
  ])("takes %s", (_, plan) => {
    expect(problemsOf(plan)).toStrictEqual([])
  })

  it("takes one file for two policies when one of them copies no directory, and is in no configuration file", () => {
    const plan = two("/var/lock/zuke.lock", "/var/lock/zuke.lock")

    expect(problemsOf({ ...plan, choices: plan.choices.slice(0, 1) })).toStrictEqual([])
  })

  it("reports three policies that lock one file once each", () => {
    const plan = two("/l", "/l")
    const third = policy({ id: "3", name: "monthly", slot: 3, lockFile: "/l" })

    expect(problemsOf({ ...plan, policies: [...plan.policies, third], choices: [...plan.choices, { host: "h", path: "/c", policy: "3" }] }).map((one) => one.policy)).toStrictEqual(["1", "2", "3"])
  })
})

describe("problemsOf, the values of a policy that an open row shows", () => {
  it.each<[string, Partial<Policy>]>([
    ["no upper limit of removed files", { maxRemoved: null }],
    ["a limit of 0", { maxRemoved: 0 }],
    ["a limit of 100", { maxRemoved: 100 }],
    ["an absolute lock file", { lockFile: "/run/zuke.lock" }],
    ["an absolute credentials file", { credentialsFile: "/etc/zuke/key" }],
  ])("takes %s", (_, over) => {
    expect(problemsOf(one(over))).toStrictEqual([])
  })

  it.each<[PlanField, string, Partial<Policy>]>([
    ["maxRemoved", "a limit below 0", { maxRemoved: -1 }],
    ["maxRemoved", "a limit above 100", { maxRemoved: 101 }],
    ["maxRemoved", "a limit of 1.5", { maxRemoved: 1.5 }],
    ["maxRemoved", "a limit that is NaN", { maxRemoved: Number.NaN }],
    ["maxRemoved", "a limit that is infinite", { maxRemoved: Number.POSITIVE_INFINITY }],
    ["lockFile", "a relative lock file", { lockFile: "zuke.lock" }],
    ["lockFile", "a lock file of one space", { lockFile: " " }],
    ["lockFile", "a lock file with a line break", { lockFile: "/a\nb" }],
    ["credentialsFile", "a credentials file under ~", { credentialsFile: "~/key" }],
    ["credentialsFile", "a credentials file that is too long", { credentialsFile: `/${"x".repeat(4096)}` }],
  ])("reports at the box %s: %s", (field, _, over) => {
    const problems = problemsOf(one(over))

    expect(problems).toMatchObject([{ policy: "1", field }])
    expect(problemOf(problems, { policy: "1" }, field)).toBe(problems[0]?.message)
    expect(problemOf(problems, { policy: "2" }, field)).toBeNull()
    expect(problemOf(problems, { command: "1" }, field)).toBeNull()
  })

  it("names the three values that an open row shows", () => {
    expect(DETAIL_FIELDS).toStrictEqual(["maxRemoved", "lockFile", "credentialsFile"])
  })
})

describe("problemsOf, the commands before the copy", () => {
  const withCommands = (...commands: Command[]): Plan => ({ policies: [policy()], choices: [], commands })

  it.each<[string, Partial<Command>]>([
    ["a command for every policy", {}],
    ["a command of a policy of the plan", { policy: "1" }],
    ["a line of the longest length", { line: "x".repeat(MAX_COMMAND_LINE) }],
    ["a line with quotes, a pipe and a redirect", { line: "pg_dump -Fc 'my db' | gzip > \"/data/a b.gz\"" }],
    ["an absolute directory", { cwd: "/srv" }],
    ["variables of the longest length", { env: `A=${"x".repeat(MAX_COMMAND_LINE - 2)}` }],
    ["a timeout", { timeout: "1h30m" }],
  ])("takes %s", (_, over) => {
    expect(problemsOf(withCommands(command(over)))).toStrictEqual([])
  })

  it.each<[PlanField, string, Partial<Command>]>([
    ["line", "an empty line", { line: "" }],
    ["line", "a line of spaces", { line: " \t " }],
    ["line", "two lines", { line: "a\nb" }],
    ["line", "a carriage return", { line: "a\rb" }],
    ["line", "a line that is too long", { line: "x".repeat(MAX_COMMAND_LINE + 1) }],
    ["cwd", "a relative directory", { cwd: "srv" }],
    ["cwd", "a directory with a tab", { cwd: "/a\tb" }],
    ["env", "a variable without =", { env: "A" }],
    ["env", "a variable twice", { env: "A=1\nA=2" }],
    ["env", "variables that are too long", { env: `A=${"x".repeat(MAX_COMMAND_LINE - 1)}` }],
    ["timeout", "a timeout of zero", { timeout: "0s" }],
    ["timeout", "a timeout without a unit", { timeout: "30" }],
    ["timeout", "a timeout that zuke cannot count", { timeout: "106752d" }],
  ])("reports at the box %s: %s", (field, _, over) => {
    const problems = problemsOf(withCommands(command(over)))

    expect(problems).toMatchObject([{ command: "c1", field }])
    expect(problemOf(problems, { command: "c1" }, field)).toBe(problems[0]?.message)
    expect(problemOf(problems, { command: "c2" }, field)).toBeNull()
    expect(problemOf(problems, { policy: "c1" }, field)).toBeNull()
  })

  it("says which row a problem is in", () => {
    const problems = problemsOf(withCommands(command(), command({ id: "c2", line: "" })))

    expect(problems).toMatchObject([{ command: "c2", message: expect.stringContaining("2 行目") as string }])
  })

  it.each<[string, Command[]]>([
    ["a command of a policy that the plan does not have", [command({ policy: "none" })]],
    ["a command without an id", [command({ id: "" })]],
    ["two commands with one id", [command(), command()]],
  ])("reports %s", (_, commands) => {
    expect(problemsOf(withCommands(...commands))).toMatchObject([{ command: commands[0]?.id }])
  })

  it("takes the most commands and reports one more", () => {
    const commands = Array.from({ length: MAX_COMMANDS + 1 }, (_, i) => command({ id: `c${i}` }))

    expect(problemsOf(withCommands(...commands.slice(1)))).toStrictEqual([])
    expect(problemsOf(withCommands(...commands))).toHaveLength(1)
  })
})
