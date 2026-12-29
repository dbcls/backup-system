import fc from "fast-check"
import { describe, expect, it } from "vitest"

import type { Choice, Plan, Policy } from "./model"
import { everyLabel, FIRST_POLICIES, freeName, isPolicyName, MAX_CHOICES, MAX_POLICIES, minuteOf, minuteText, problemsOf, sourceNameOf } from "./names"

/** The rule of `docs/config.md` for the name of a policy and of a source. */
function accepted(name: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(name) && name !== "." && name !== ".."
}

const pathName = fc.oneof(
  fc.constantFrom("a", ".", "..", "...", " ", "日本語", "a b", "-", "_", "*?[", "😀"),
  fc.string({ unit: "binary", minLength: 1, maxLength: 150 }).filter((text) => !text.includes("/")),
)

function policy(over: Partial<Policy> = {}): Policy {
  return { id: "1", name: "daily", everyDays: 1, keepSnapshots: 30, destination: "d", startMinute: 0, weekday: null, slot: 1, ...over }
}

/** Plans that have nothing wrong: each policy copies directories of one host. */
const validPlan: fc.Arbitrary<Plan> = fc.uniqueArray(
  fc.record({
    name: fc.stringMatching(/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}$/),
    everyDays: fc.integer({ min: 1, max: 31 }),
    keepSnapshots: fc.integer({ min: 1, max: 3650 }),
    startMinute: fc.integer({ min: 0, max: 1439 }),
    weekday: fc.integer({ min: 0, max: 6 }),
    directories: fc.uniqueArray(fc.nat(20), { maxLength: 4 }),
  }),
  { maxLength: MAX_POLICIES, selector: (one) => one.name },
).map((all) => ({
  policies: all.map((one, i) => policy({
    id: String(i),
    slot: i + 1,
    name: one.name,
    everyDays: one.everyDays,
    keepSnapshots: one.keepSnapshots,
    startMinute: one.startMinute,
    weekday: one.everyDays === 7 ? one.weekday : null,
    destination: one.directories.length > 0 ? "d" : null,
  })),
  choices: all.flatMap((one, i) => one.directories.map((n) => ({ host: `h${i % 2}`, path: `/p${i}/${n}`, policy: String(i) }))),
}))

const one = (over: Partial<Policy>, choices: Choice[] = []): Plan => ({ policies: [policy(over)], choices })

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
    const plan = { policies: [policy(), policy({ id: "2", slot: 2 })], choices: [] }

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

    expect(problemsOf({ policies, choices: [] }).length).toBeGreaterThan(0)
    expect(problemsOf({ policies: policies.slice(0, MAX_POLICIES), choices: [] })).toStrictEqual([])
  })

  it("reports more directories than the limit", () => {
    const choices = Array.from({ length: MAX_CHOICES + 1 }, (_, i) => ({ host: "h", path: `/${i}`, policy: null }))

    expect(problemsOf({ policies: [], choices })).toHaveLength(1)
    expect(problemsOf({ policies: [], choices: choices.slice(1) })).toStrictEqual([])
  })
})
