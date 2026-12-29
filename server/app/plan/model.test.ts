import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { type Choice, choiceMap, type Command, decidingChoice, type DirectoryNumbers, directoryKey, hostsOfPolicies, inRunOrder, isUnderScanned, policyOf, sourcesOf, withoutRepeats } from "./model"
import { isAbove, parentPath } from "./paths"

const HOSTS = ["h1", "h2"]

/** Few names, so that the choices of a case are often above and below each other. */
const path = fc.array(fc.constantFrom("a", "ab", "b"), { maxLength: 4 }).map((all) => `/${all.join("/")}`)
const policy = fc.constantFrom("p1", "p2", null)
const choice = fc.record({ host: fc.constantFrom(...HOSTS), path, policy })

/** Choices with one choice for a directory, as a plan has them. */
const choices = fc.uniqueArray(choice, { maxLength: 15, selector: (one) => directoryKey(one.host, one.path) })

/** Every directory of the generated choices and one level deeper than any of them. */
const EVERY_PATH: string[] = (() => {
  let level = ["/"]
  const all = [...level]
  for (let depth = 0; depth < 5; depth++) {
    level = level.flatMap((parent) => ["a", "ab", "b"].map((one) => parent === "/" ? `/${one}` : `${parent}/${one}`))
    all.push(...level)
  }
  return all
})()

const DIRECTORIES = HOSTS.flatMap((host) => EVERY_PATH.map((one) => [host, one] as const))

function decided(all: Choice[]): (string | null)[] {
  const map = choiceMap(all)
  return DIRECTORIES.map(([host, one]) => policyOf(map, host, one))
}

const FIELDS = ["files", "size", "changed1d", "changed7d", "changed30d", "smallFiles", "smallBytes"] as const

/** A tree of one scan result: the own numbers of each directory, to which the numbers of its children are added. */
const tree = fc.uniqueArray(
  fc.tuple(
    fc.array(fc.constantFrom("a", "ab", "b"), { maxLength: 3 }),
    fc.array(fc.nat(1_000_000), { minLength: FIELDS.length, maxLength: FIELDS.length }),
  ),
  { maxLength: 20, selector: ([all]) => all.join("/") },
).map((rows) => {
  const totals = new Map<string, number[]>([["/", FIELDS.map(() => 0)]])
  for (const [names, own] of rows) {
    for (let depth = 0; depth <= names.length; depth++) {
      const at = `/${names.slice(0, depth).join("/")}`
      totals.set(at, FIELDS.map((_, i) => (totals.get(at)?.[i] ?? 0) + (own[i] ?? 0)))
    }
  }
  return new Map([...totals].map(([at, sums]) => [at, Object.fromEntries(FIELDS.map((field, i) => [field, sums[i] ?? 0])) as unknown as DirectoryNumbers]))
})

/** A directory of the tree at `/srv`. */
const inTree = (at: string): string => at === "/" ? "/srv" : `/srv${at}`

function numbers(size: number, over: Partial<DirectoryNumbers> = {}): DirectoryNumbers {
  return { files: 1, size, changed1d: 0, changed7d: 0, changed30d: 0, smallFiles: 0, smallBytes: 0, ...over }
}

describe("decidingChoice and policyOf", () => {
  const map = choiceMap([
    { host: "h1", path: "/data", policy: "p1" },
    { host: "h1", path: "/data/a", policy: null },
    { host: "h1", path: "/data/a/b", policy: "p2" },
  ])

  it.each([
    ["/", null],
    ["/data", "p1"],
    ["/data/ab", "p1"],
    ["/data/a", null],
    ["/data/a/c/d", null],
    ["/data/a/b/c", "p2"],
  ])("gives %j the policy %j", (at, expected) => {
    expect(policyOf(map, "h1", at)).toBe(expected)
    expect(policyOf(map, "h2", at)).toBeNull()
  })

  it("lets a choice for the root decide for every directory of its host", () => {
    const root = choiceMap([{ host: "h1", path: "/", policy: "p1" }])

    expect(decidingChoice(root, "h1", "/x/y/z")?.path).toBe("/")
    expect(decidingChoice(root, "h2", "/x")).toBeUndefined()
  })

  it("does not mix hosts whose names could join with a path", () => {
    expect(directoryKey("a\",\"/b", "/c")).not.toBe(directoryKey("a", "/b\",\"/c"))
  })
})

describe("withoutRepeats", () => {
  it("keeps the policy of every directory", () => {
    fc.assert(fc.property(choices, (all) => {
      expect(decided(withoutRepeats(all))).toStrictEqual(decided(all))
    }), { numRuns: 300 })
  })

  it("is idempotent and leaves no choice that says what the directory above says", () => {
    fc.assert(fc.property(choices, (all) => {
      const kept = withoutRepeats(all)
      const map = choiceMap(kept)

      expect(withoutRepeats(kept)).toStrictEqual(kept)
      for (const one of kept) {
        const parent = parentPath(one.path)
        expect(one.policy).not.toBe(parent === null ? null : policyOf(map, one.host, parent))
      }
    }))
  })

  it("drops a repeat below a repeat, whatever the order", () => {
    const all = [
      { host: "h1", path: "/a/b/c", policy: "p1" },
      { host: "h1", path: "/a/b", policy: "p1" },
      { host: "h1", path: "/a", policy: "p1" },
    ]

    expect(withoutRepeats(all)).toStrictEqual([all[2]])
  })
})

describe("sourcesOf", () => {
  const scanned = [{ host: "h1", path: "/srv" }]

  it("counts every byte, file and changed byte of a scanned tree exactly once", () => {
    fc.assert(fc.property(tree, fc.uniqueArray(fc.tuple(fc.nat(), policy), { maxLength: 12, selector: ([i]) => i }), (totals, picks) => {
      const directories = [...totals.keys()]
      const chosen = new Map(picks.map(([i, one]) => [directories[i % directories.length] ?? "/", one]))
      const all = [...chosen].map(([at, one]) => ({ host: "h1", path: inTree(at), policy: one }))
      const lookup = new Map([...totals].map(([at, one]) => [inTree(at), one]))

      const sources = sourcesOf(all, scanned, (_, at) => lookup.get(at))

      for (const field of FIELDS) {
        const values = sources.map((one) => one.numbers?.[field] ?? Number.NaN)
        expect(Math.min(...values)).toBeGreaterThanOrEqual(0)
        expect(values.reduce((a, b) => a + b, 0)).toBe(totals.get("/")?.[field])
      }
      expect(sources.filter((one) => one.implied)).toHaveLength(chosen.has("/") ? 0 : 1)
    }), { numRuns: 300 })
  })

  it("lists the nearest chosen directories below, each under one source only", () => {
    fc.assert(fc.property(choices, (all) => {
      const sources = sourcesOf(all, [], () => undefined)

      for (const one of sources) {
        const expected = all.filter((other) => other.host === one.host && isAbove(one.path, other.path)
          && !all.some((between) => between.host === one.host && isAbove(one.path, between.path) && isAbove(between.path, other.path)))
        expect(one.below).toStrictEqual(expected.map((other) => other.path).sort())
        expect(one.numbers).toBeNull()
      }
    }))
  })

  it("adds a scanned directory that nobody chose, with the policy of the directory above", () => {
    const sources = sourcesOf([{ host: "h1", path: "/", policy: "p1" }], scanned, (_, at) => at === "/srv" ? numbers(10) : undefined)

    expect(sources).toMatchObject([
      { path: "/", policy: "p1", implied: false, numbers: null, below: ["/srv"] },
      { path: "/srv", policy: "p1", implied: true, numbers: { size: 10 }, below: [] },
    ])
  })

  it("lets the directory above count a directory below that has no numbers", () => {
    const sources = sourcesOf(
      [{ host: "h1", path: "/srv", policy: "p1" }, { host: "h1", path: "/srv/gone", policy: "p2" }],
      scanned,
      (_, at) => at === "/srv" ? numbers(10) : undefined,
    )

    expect(sources.map((one) => one.numbers?.size ?? null)).toStrictEqual([10, null])
  })

  it("never gives a negative number when a directory below is larger than the one above", () => {
    const sources = sourcesOf(
      [{ host: "h1", path: "/srv", policy: "p1" }, { host: "h1", path: "/srv/a", policy: "p2" }],
      scanned,
      (_, at) => numbers(at === "/srv" ? 1 : 100),
    )

    expect(sources[0]?.numbers?.size).toBe(0)
  })

  it.each(["/srv", "/srv/a"])("does not know the small files when %s did not count them", (uncounted) => {
    const sources = sourcesOf(
      [{ host: "h1", path: "/srv", policy: "p1" }, { host: "h1", path: "/srv/a", policy: "p2" }],
      scanned,
      (_, at) => at === uncounted ? numbers(1, { smallFiles: null, smallBytes: null }) : numbers(5),
    )

    expect(sources[0]?.numbers).toMatchObject({ smallFiles: null, smallBytes: null })
  })

  it("does not mix two hosts that have the same paths", () => {
    const sources = sourcesOf(
      [{ host: "h1", path: "/srv", policy: "p1" }, { host: "h2", path: "/srv/a", policy: "p2" }],
      [{ host: "h1", path: "/srv" }, { host: "h2", path: "/srv" }],
      (host, at) => host === "h1" ? (at === "/srv" ? numbers(100) : numbers(40)) : (at === "/srv" ? numbers(7) : numbers(3)),
    )

    expect(sources.map((one) => [one.host, one.path, one.policy, one.numbers?.size])).toStrictEqual([
      ["h1", "/srv", "p1", 100],
      ["h2", "/srv/a", "p2", 3],
      ["h2", "/srv", null, 4],
    ])
  })
})

describe("hostsOfPolicies and isUnderScanned", () => {
  it("lists each host of a policy once, and nothing for directories that are not copied", () => {
    fc.assert(fc.property(fc.array(choice), (all) => {
      const hosts = hostsOfPolicies(all)

      for (const id of ["p1", "p2"]) {
        const expected = [...new Set(all.filter((one) => one.policy === id).map((one) => one.host))].sort()
        expect(hosts.get(id) ?? []).toStrictEqual(expected)
      }
      expect([...hosts.keys()].every((one) => one === "p1" || one === "p2")).toBe(true)
    }))
  })

  it.each([
    ["h1", "/srv", true],
    ["h1", "/srv/a", true],
    ["h1", "/srvx", false],
    ["h1", "/", false],
    ["h2", "/srv", false],
  ])("says for %s:%s that it is under the scanned directory: %s", (host, at, expected) => {
    expect(isUnderScanned([{ host: "h1", path: "/srv" }], host, at)).toBe(expected)
  })
})

describe("inRunOrder", () => {
  const command = (id: string, of: string | null): Command => ({ id, policy: of, line: id, cwd: "", env: "", timeout: "" })

  /** Policies in any order, and commands for them and for every policy. */
  const plan = fc.shuffledSubarray(["p1", "p2", "p3", "p4"]).chain((ids) => fc.record({
    policies: fc.constant(ids.map((id) => ({ id }))),
    commands: fc.array(fc.constantFrom(null, ...ids), { maxLength: 20 }).map((all) => all.map((of, i) => command(`c${i}`, of))),
  }))

  it("puts the commands for every policy first and then each policy, and keeps the order in each group", () => {
    fc.assert(fc.property(plan, ({ policies, commands }) => {
      const before = [...commands]
      const expected = [null, ...policies.map((one) => one.id)].flatMap((of) => commands.filter((one) => one.policy === of))
      const ordered = inRunOrder(commands, policies)

      expect(ordered).toStrictEqual(expected)
      expect(ordered).toHaveLength(commands.length)
      expect(new Set(ordered)).toStrictEqual(new Set(commands))
      expect(commands).toStrictEqual(before)
      expect(inRunOrder(ordered, policies)).toStrictEqual(ordered)
    }))
  })

  it("puts a command of a policy that is not there last, and loses none", () => {
    const commands = [command("a", "gone"), command("b", "p1"), command("c", null), command("d", "other")]

    expect(inRunOrder(commands, [{ id: "p1" }]).map((one) => one.id)).toStrictEqual(["c", "b", "a", "d"])
  })
})
