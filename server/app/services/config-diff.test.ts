import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { compareCopy, DIFF_CONTEXT, type DiffLine, diffLines, nearDifferences, sentCopy } from "./config-diff"

const textsOf = (lines: DiffLine[], without: DiffLine["kind"]) => lines.filter((line) => line.kind !== without).map((line) => line.text)

/** The length of the longest common subsequence, by trying both ways. */
function lcs(a: string[], b: string[]): number {
  const memo = new Map<string, number>()
  const from = (i: number, j: number): number => {
    if (i === a.length || j === b.length) return 0
    const key = `${i},${j}`
    const held = memo.get(key)
    if (held !== undefined) return held
    const found = a[i] === b[j] ? 1 + from(i + 1, j + 1) : Math.max(from(i + 1, j), from(i, j + 1))
    memo.set(key, found)
    return found
  }
  return from(0, 0)
}

const lines = fc.array(fc.constantFrom("a", "b", "c", ""), { maxLength: 14 })

const config = {
  service: { id: "id-1", label: "a service" },
  server: { url: "https://zuke.example.jp", token: "secret-token" },
  before: [{ command: ["/bin/sh", "-c", "true"], env: { PGHOST: "db-value", A: "" } }],
  policies: [{
    name: "daily",
    every: "1d",
    keep_snapshots: 30,
    before: [{ command: ["/bin/sh", "-c", "dump"], env: { PGPASSWORD: "hunter2" } }],
    sources: [{ name: "data", path: "/data" }],
    destination: { name: "s3", type: "s3", endpoint: "https://s3.example.jp", bucket: "zuke", prefix: "id-1" },
  }],
}

/** An object as `jsonb` gives it back: the keys by their length in bytes, and then by their bytes. */
function asStored(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(asStored)
  if (typeof value !== "object" || value === null) return value
  const entries = Object.entries(value).sort(([a], [b]) => Buffer.byteLength(a) - Buffer.byteLength(b) || Buffer.compare(Buffer.from(a), Buffer.from(b)))
  return Object.fromEntries(entries.map(([key, inner]) => [key, asStored(inner)]))
}

const word = fc.string({ minLength: 1, maxLength: 8 })
const envName = fc.stringMatching(/^[A-Z_][A-Z0-9_]{0,7}$/)
const commandOf = fc.record({
  command: fc.tuple(fc.constant("/bin/sh"), fc.constant("-c"), word),
  cwd: word,
  env: fc.dictionary(envName, fc.string(), { maxKeys: 4 }),
  timeout: fc.constantFrom("30s", "1h30m"),
}, { requiredKeys: ["command"] })
const configFile = fc.record({
  service: fc.record({ id: fc.uuid(), label: word }),
  server: fc.record({ url: fc.constant("https://zuke.example.jp"), token: word }),
  before: fc.array(commandOf, { maxLength: 2 }),
  policies: fc.array(fc.record({
    name: word,
    every: fc.constantFrom("1d", "7d"),
    keep_snapshots: fc.integer({ min: 1, max: 100 }),
    before: fc.array(commandOf, { maxLength: 2 }),
    sources: fc.array(fc.record({ name: word, path: word, exclude: fc.array(word, { maxLength: 2 }) }, { requiredKeys: ["name", "path"] }), { minLength: 1, maxLength: 2 }),
    destination: fc.record({ name: word, type: fc.constant("s3"), bucket: word }),
  }, { requiredKeys: ["name", "every", "keep_snapshots", "sources", "destination"] }), { minLength: 1, maxLength: 3 }),
}, { requiredKeys: ["service", "server", "policies"] })

describe("sentCopy", () => {
  it("drops the token, and keeps the names of the environment variables with null for their values", () => {
    const sent = sentCopy(config) as typeof config

    expect(sent.server).toStrictEqual({ url: "https://zuke.example.jp" })
    expect(sent.before[0]?.env).toStrictEqual({ PGHOST: null, A: null })
    expect(sent.policies[0]?.before[0]?.env).toStrictEqual({ PGPASSWORD: null })
    expect(JSON.stringify(sent)).not.toMatch(/secret-token|db-value|hunter2/)
  })

  it("does not change the file that it was given", () => {
    const given = structuredClone(config)

    sentCopy(given)

    expect(given).toStrictEqual(config)
  })

  it("adds no field that the file does not have", () => {
    expect(sentCopy({ service: { id: "i" } })).toStrictEqual({ service: { id: "i" } })
    expect(sentCopy({ policies: [{ name: "p" }] })).toStrictEqual({ policies: [{ name: "p" }] })
  })

  it.each([null, "text", 5, [1], { server: "url", before: "x", policies: {} }, { before: [null, 5, "x", { env: null }, { env: ["A=1"] }, { env: "A=1" }], policies: [null, "x", [], { before: 5 }] }])("leaves another shape as it is: %j", (other) => {
    expect(sentCopy(other)).toStrictEqual(other)
  })

  it("never keeps a token or a value of a variable", () => {
    fc.assert(fc.property(fc.uuid(), fc.uuid(), envName, (token, value, name) => {
      const commands = [{ command: ["x"], env: { [name]: `v-${value}` } }]
      const text = JSON.stringify(sentCopy({ server: { token: `t-${token}` }, before: commands, policies: [{ before: commands }] }))

      expect(text).not.toContain(`t-${token}`)
      expect(text).not.toContain(`v-${value}`)
    }))
  })
})

describe("diffLines", () => {
  it.each([
    [[], [], []],
    [[], ["a"], ["+a"]],
    [["a"], [], ["-a"]],
    [["a", "b", "c"], ["a", "x", "c"], [" a", "-b", "+x", " c"]],
    [["a", "a"], ["a"], null],
  ])("reads %j and %j", (before, after, expected) => {
    const signs = { same: " ", removed: "-", added: "+", skipped: "~" }
    const got = diffLines(before, after).map((line) => `${signs[line.kind]}${line.text}`)

    if (expected === null) expect(got.sort()).toStrictEqual([" a", "-a"])
    else expect(got).toStrictEqual(expected)
  })

  it("reads as both texts, with as many lines in both as there can be", () => {
    fc.assert(fc.property(lines, lines, (a, b) => {
      const diff = diffLines(a, b)

      expect(textsOf(diff, "added")).toStrictEqual(a)
      expect(textsOf(diff, "removed")).toStrictEqual(b)
      expect(diff.filter((line) => line.kind === "same")).toHaveLength(lcs(a, b))
      expect(diff.filter((line) => line.kind === "skipped")).toHaveLength(0)
    }), { numRuns: 500 })
  })

  it("has only lines of both for a text beside itself", () => {
    fc.assert(fc.property(lines, (a) => {
      expect(diffLines(a, a)).toStrictEqual(a.map((text) => ({ kind: "same", text })))
    }))
  })

  it.each([
    [1000, 1000],
    [1001, 1000],
  ])("reads as both texts when %d and %d lines differ between the two ends", (countA, countB) => {
    const a = ["head", ...Array.from({ length: countA }, (_, i) => i === 500 ? "kept" : `a${i}`), "tail"]
    const b = ["head", ...Array.from({ length: countB }, (_, i) => i === 500 ? "kept" : `b${i}`), "tail"]

    const diff = diffLines(a, b)

    expect(textsOf(diff, "added")).toStrictEqual(a)
    expect(textsOf(diff, "removed")).toStrictEqual(b)
    expect(diff[0]).toStrictEqual({ kind: "same", text: "head" })
    expect(diff.at(-1)).toStrictEqual({ kind: "same", text: "tail" })
    // Past a million cells the lines between the ends are not matched.
    expect(diff.filter((line) => line.kind === "same")).toHaveLength(countA * countB > 1_000_000 ? 2 : 3)
  })
})

describe("nearDifferences", () => {
  const same = (text: string): DiffLine => ({ kind: "same", text })
  const added: DiffLine = { kind: "added", text: "+" }

  it("shows 3 lines on each side of a difference, and counts what it leaves out", () => {
    const numbered = (from: number) => Array.from({ length: 5 }, (_, i) => same(String(from + i)))
    const given = [...numbered(0), added, ...numbered(5)]

    expect(DIFF_CONTEXT).toBe(3)
    expect(nearDifferences(given)).toStrictEqual([{ kind: "skipped", text: "2" }, ...given.slice(2, 9), { kind: "skipped", text: "2" }])
  })

  it("leaves nothing out between two differences that are two contexts apart, and one line when they are one more", () => {
    const between = (count: number) => [added, ...Array.from({ length: count }, (_, i) => same(String(i))), added]

    expect(nearDifferences(between(6))).toStrictEqual(between(6))
    expect(nearDifferences(between(7)).filter((line) => line.kind === "skipped")).toStrictEqual([{ kind: "skipped", text: "1" }])
  })

  it("is empty for no line, and for lines that have no difference", () => {
    expect(nearDifferences([])).toStrictEqual([])
    expect(nearDifferences([same("a"), same("b")])).toStrictEqual([])
  })

  it("keeps every difference, and counts every line that it leaves out when there is a difference", () => {
    const line = fc.record({ kind: fc.constantFrom("same" as const, "same" as const, "same" as const, "added" as const, "removed" as const), text: fc.string({ maxLength: 3 }) })
    fc.assert(fc.property(fc.array(line, { maxLength: 40 }), fc.integer({ min: 0, max: 5 }), (given, context) => {
      const near = nearDifferences(given, context)
      const differs = given.some((one) => one.kind !== "same")

      if (!differs) {
        expect(near).toStrictEqual([])
        return
      }
      expect(near.filter((one) => one.kind === "added" || one.kind === "removed")).toStrictEqual(given.filter((one) => one.kind !== "same"))
      // Putting the left out lines back gives the input, line for line.
      let at = 0
      near.forEach((one, index) => {
        if (one.kind === "skipped") {
          expect(Number(one.text)).toBeGreaterThan(0)
          expect(near[index + 1]?.kind).not.toBe("skipped")
          at += Number(one.text)
          return
        }
        expect(one).toBe(given[at])
        if (one.kind === "same") expect(given.slice(Math.max(0, at - context), at + context + 1).some((other) => other.kind !== "same")).toBe(true)
        at++
      })
      expect(at).toBe(given.length)
    }))
  })
})

/** The parts of a copy that the cases below change. */
interface Sent {
  service: { id: string, label?: string }
  policies: [{ keep_snapshots: number, before: [{ env: Record<string, null> }] }]
}

describe("compareCopy", () => {
  const change = (edit: (copy: Sent) => void) => {
    const copy = structuredClone(sentCopy(config)) as Sent
    edit(copy)
    return compareCopy(copy, config, { lines: true })
  }

  it("does not compare the name of the service or the token", () => {
    expect(change((copy) => {
      copy.service.label = "another name"
    })).toStrictEqual({ same: true })
    expect(compareCopy(sentCopy(config), { ...config, server: { ...config.server, token: "new" } }, { lines: true })).toStrictEqual({ same: true })
  })

  it("does not compare the values of the variables", () => {
    const policies = config.policies.map((policy) => ({ ...policy, before: [{ command: ["/bin/sh", "-c", "dump"], env: { PGPASSWORD: "changed" } }] }))
    const other = { ...config, policies }

    expect(compareCopy(sentCopy(config), other, { lines: true })).toStrictEqual({ same: true })
  })

  it("says that a copy differs when the name of a variable differs", () => {
    expect(change((copy) => {
      copy.policies[0].before[0].env = { PGUSER: null }
    })).toMatchObject({ same: false })
  })

  it("says that a copy differs when it has no name of the service, and the file has one", () => {
    expect(change((copy) => {
      delete copy.service.label
    })).toMatchObject({ same: false })
  })

  it("says that a copy differs when the id of the service differs", () => {
    expect(change((copy) => {
      copy.service.id = "id-2"
    })).toMatchObject({ same: false })
  })

  it("has the line of the host as removed and the line of the file as added, and no line of the token", () => {
    const result = change((copy) => {
      copy.policies[0].keep_snapshots = 7
    })
    if (result.same || result.lines === null) throw new Error("no lines")

    expect(result.lines.filter((line) => line.kind !== "same")).toStrictEqual([
      { kind: "removed", text: "      \"keep_snapshots\": 7," },
      { kind: "added", text: "      \"keep_snapshots\": 30," },
    ])
    expect(JSON.stringify(result.lines)).not.toMatch(/secret-token|hunter2|db-value/)
    // The line break at the end of the file is no line.
    expect(result.lines.at(-1)).toStrictEqual({ kind: "same", text: "}" })
  })

  it("gives no lines when they are not asked for", () => {
    expect(compareCopy({}, config, { lines: false })).toStrictEqual({ same: false, lines: null })
    expect(compareCopy(sentCopy(config), config, { lines: false })).toStrictEqual({ same: true })
  })

  it.each([null, "text", 5, [], {}])("says that %j is not the file, and does not fail", (copy) => {
    expect(compareCopy(copy, config, { lines: true })).toMatchObject({ same: false })
  })

  it("says that the copy of a file is the file", () => {
    fc.assert(fc.property(configFile, (file) => {
      expect(compareCopy(sentCopy(file), file, { lines: true })).toStrictEqual({ same: true })
    }))
  })

  it("says that the copy of a file is the file after the database gave it back with its keys sorted", () => {
    expect(compareCopy(asStored(sentCopy(config)), config, { lines: true })).toStrictEqual({ same: true })
  })
})
