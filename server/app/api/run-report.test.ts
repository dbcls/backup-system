import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { destinationOf, isResult, parseRunReport, storable } from "./run-report"

const SERVICE = "0199b0a0-0000-7000-8000-000000000001"

const CONFIG = {
  service: { id: SERVICE, label: "myservice" },
  server: { url: "https://zuke.example.org" },
  policies: [
    { name: "daily", every: "1d", keep_snapshots: 30, sources: [{ name: "dump", path: "/path/to/dump" }], destination: { name: "object-storage", type: "s3" } },
    { name: "weekly", every: "7d", keep_snapshots: 8, sources: [{ name: "runs", path: "/path/to/runs" }], destination: { name: "other-site", type: "remote" } },
  ],
}

const START = {
  zuke_version: "1.2.3",
  host: "host-a",
  policy: "daily",
  status: "running",
  started_at: "2026-12-24T03:15:00Z",
  config: CONFIG,
}

const STORED = {
  ...START,
  status: "partial",
  finished_at: "2026-12-24T03:21:40Z",
  snapshot: "20261224T031500Z",
  after_stopped_run: false,
  changes: { new: 12, changed: 3, removed: 1, unchanged: 11439 },
  sent: { files: 15, bytes: 15728640 },
  problems: { unreadable: 2, changing: 0, name_too_long: 1, missing_at_destination: 0 },
  history_added: { files: 4, bytes: 15204352 },
  current: { files: 11454, bytes: 2870000000000 },
  history: { files: 37, bytes: 329000000 },
  snapshots: { count: 30, oldest: "20261124T031500Z", newest: "20261224T031500Z" },
}

const FAILURE = { ...START, status: "failure", finished_at: "2026-12-24T03:15:02Z", reason: "the destination did not answer" }

function refusalOf(body: unknown): string {
  const parsed = parseRunReport(body)
  if (parsed.ok) throw new Error("the body was accepted")
  return parsed.message
}

function accepted(body: unknown) {
  const parsed = parseRunReport(body)
  if (!parsed.ok) throw new Error(`the body was refused: ${parsed.message}`)
  return parsed.report
}

function without(body: Record<string, unknown>, field: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(body).filter(([name]) => name !== field))
}

describe("parseRunReport", () => {
  it("reads a start", () => {
    expect(accepted(START)).toStrictEqual({ ...START, started_at: new Date("2026-12-24T03:15:00Z") })
  })

  it("reads a skip", () => {
    expect(accepted({ ...START, status: "skipped" }).status).toBe("skipped")
  })

  it("reads a failure, with or without the reason", () => {
    expect(accepted(FAILURE)).toMatchObject({ status: "failure", reason: "the destination did not answer", finished_at: new Date("2026-12-24T03:15:02Z") })
    expect(accepted(without(FAILURE, "reason")).status).toBe("failure")
  })

  it("reads a partial result with every number", () => {
    expect(accepted(STORED)).toStrictEqual({
      ...STORED,
      started_at: new Date("2026-12-24T03:15:00Z"),
      finished_at: new Date("2026-12-24T03:21:40Z"),
    })
  })

  it("reads a partial result that could not count the history and the snapshots", () => {
    const report = accepted(without(without({ ...STORED, reason: "remove the old snapshots: timeout" }, "history"), "snapshots"))

    expect(report).not.toHaveProperty("history")
    expect(report).not.toHaveProperty("snapshots")
  })

  it("reads a success", () => {
    expect(accepted({ ...STORED, status: "success" }).status).toBe("success")
  })

  it.each(["history", "snapshots"])("refuses a success without %s", (field) => {
    expect(refusalOf(without({ ...STORED, status: "success" }, field))).toMatch(new RegExp(`^${field}: `))
  })

  it.each(["zuke_version", "host", "policy", "started_at", "config"])("refuses a start without %s", (field) => {
    expect(refusalOf(without(START, field))).toMatch(new RegExp(`^${field}: `))
  })

  it.each(["finished_at", "snapshot", "after_stopped_run", "changes", "sent", "problems", "history_added", "current"])(
    "refuses a result that stored a snapshot without %s",
    (field) => {
      for (const status of ["success", "partial"]) {
        expect(refusalOf(without({ ...STORED, status }, field))).toMatch(new RegExp(`^${field}: `))
      }
    },
  )

  it("refuses a failure without the time it finished", () => {
    expect(refusalOf(without(FAILURE, "finished_at"))).toMatch(/^finished_at: /)
  })

  it.each(["stopped", "", "RUNNING", null, 1, undefined])("refuses the status %j", (status) => {
    expect(refusalOf({ ...START, status })).toMatch(/^status: /)
  })

  it("drops the fields that it does not know, at the top and inside a group of numbers", () => {
    const report = accepted({ ...STORED, later: 1, sent: { ...STORED.sent, later: 2 } })

    expect(report).not.toHaveProperty("later")
    expect(report).toMatchObject({ sent: { files: 15, bytes: 15728640 } })
    expect((report as { sent: object }).sent).not.toHaveProperty("later")
  })

  it("keeps the copy of the configuration as it came, with the fields that it does not know", () => {
    const config = { ...CONFIG, later: { a: [1, 2] } }
    expect(accepted({ ...START, config }).config).toStrictEqual(config)
  })

  it.each([
    ["no service in the configuration", { config: { policies: [] } }, /^config\.service: /],
    ["no id of the service", { config: { service: { label: "l" } } }, /^config\.service\.id: /],
    ["a configuration that is text", { config: "{}" }, /^config: /],
    ["a policy name with a slash", { policy: "a/b" }, /^policy: /],
    ["an empty policy name", { policy: "" }, /^policy: /],
    ["a host with a NUL", { host: "a\u0000b" }, /^host: /],
    ["an empty host", { host: "" }, /^host: /],
    ["a host of 256 characters", { host: "h".repeat(256) }, /^host: /],
    ["a start time without a zone", { started_at: "2026-12-24T03:15:00" }, /^started_at: /],
    ["a start time that is a number", { started_at: 1798082100 }, /^started_at: /],
    ["a start time that the database cannot store", { started_at: "0000-01-01T00:00:00Z" }, /^started_at: /],
    ["a host with half of a surrogate pair", { host: "a\ud800" }, /^host: /],
  ])("refuses %s", (_what, change, message) => {
    expect(refusalOf({ ...START, ...change })).toMatch(message)
  })

  it.each([
    ["a negative count", { changes: { ...STORED.changes, removed: -1 } }, /^changes\.removed: /],
    ["a count with a fraction", { sent: { files: 1.5, bytes: 1 } }, /^sent\.files: /],
    ["a count that is text", { current: { files: "1", bytes: 1 } }, /^current\.files: /],
    ["a count beyond what a number holds exactly", { current: { files: 1, bytes: 2 ** 53 } }, /^current\.bytes: /],
    ["a group of numbers without one of them", { problems: { unreadable: 0, changing: 0, name_too_long: 0 } }, /^problems\.missing_at_destination: /],
    ["a snapshot name in another form", { snapshot: "2026-12-24T03:15:00Z" }, /^snapshot: /],
    ["an oldest snapshot in another form", { snapshots: { ...STORED.snapshots, oldest: "first" } }, /^snapshots\.oldest: /],
    ["a reason with a NUL", { reason: "a\u0000b" }, /^reason: /],
    ["an empty reason", { reason: "" }, /^reason: /],
    ["after_stopped_run that is text", { after_stopped_run: "false" }, /^after_stopped_run: /],
  ])("refuses a result with %s", (_what, change, message) => {
    expect(refusalOf({ ...STORED, ...change })).toMatch(message)
  })

  it.each([null, undefined, 1, "text", [], [START]])("refuses the body %j", (body) => {
    expect(parseRunReport(body).ok).toBe(false)
  })

  it("accepts the largest count that a number holds exactly", () => {
    expect(accepted({ ...STORED, current: { files: 1, bytes: Number.MAX_SAFE_INTEGER } })).toMatchObject({ current: { bytes: Number.MAX_SAFE_INTEGER } })
  })

  it("answers any JSON value with a report or a message, and never throws", () => {
    fc.assert(fc.property(fc.jsonValue(), (body) => {
      const parsed = parseRunReport(body)
      expect(parsed.ok || parsed.message.length > 0).toBe(true)
    }))
  })

  it("answers a start with any one field replaced, and accepts it only when a text or a time is in its place", () => {
    fc.assert(fc.property(
      fc.constantFrom("zuke_version", "host", "policy", "status", "started_at", "config"),
      fc.jsonValue(),
      (field, value) => {
        const parsed = parseRunReport({ ...START, [field]: value })
        if (parsed.ok && field !== "config") expect(typeof value).toBe("string")
      },
    ))
  })
})

describe("storable", () => {
  /** A value that nests `levels` arrays around a number. */
  function nested(levels: number): unknown {
    let value: unknown = 1
    for (let level = 0; level < levels; level++) value = [value]
    return value
  }

  it.each([null, 1, "text", true, [], {}, { a: [1, "b", { c: null }] }])("accepts %j", (value) => {
    expect(storable(value)).toBe(true)
  })

  it.each([
    ["a text", "a\u0000b"],
    ["a text in a list", ["a", "\u0000"]],
    ["a name", { "a\u0000": 1 }],
    ["a name deep inside", { a: [{ b: { "\u0000": 1 } }] }],
  ])("refuses a NUL character in %s", (_what, value) => {
    expect(storable(value)).toBe(false)
  })

  it.each([
    ["a text", { a: "\ud800" }],
    ["a name", { "\udc00": 1 }],
    ["a text in a list deep inside", { a: [{ b: ["ok", "x\ud83d"] }] }],
  ])("refuses half of a surrogate pair in %s, which the JSON column refuses", (_what, value) => {
    expect(storable(value)).toBe(false)
  })

  it("accepts a whole surrogate pair", () => {
    expect(storable({ "😀": ["\ud83d\ude00"] })).toBe(true)
  })

  it("accepts a value that nests exactly as deep as the limit and refuses one level more", () => {
    expect(storable(nested(32))).toBe(true)
    expect(storable(nested(33))).toBe(false)
  })

  it("refuses a value that nests a hundred thousand levels, without an overflow of the stack", () => {
    expect(storable(nested(100_000))).toBe(false)
  })

  it("accepts exactly the JSON values that have no NUL character, among those that do not nest deep", () => {
    /** The texts and the names of a value, found the plain way. */
    function texts(value: unknown): string[] {
      if (typeof value === "string") return [value]
      if (typeof value !== "object" || value === null) return []
      return Object.entries(value).flatMap(([key, inner]) => [key, ...texts(inner)])
    }
    // Half of the texts get a NUL character, which a random text rarely has.
    const text = fc.oneof(fc.string(), fc.string().map((value) => `${value}\u0000`))
    const json = fc.letrec<{ value: unknown }>((tie) => ({
      value: fc.oneof({ maxDepth: 5 }, text, fc.integer(), fc.constant(null), fc.array(tie("value"), { maxLength: 4 }), fc.dictionary(text, tie("value"), { maxKeys: 4 })),
    })).value

    fc.assert(fc.property(json, (value) => {
      expect(storable(value)).toBe(!texts(value).some((one) => one.includes("\u0000")))
    }))
  })

  it("refuses a start whose configuration has a NUL character, and names the configuration", () => {
    expect(refusalOf({ ...START, config: { ...CONFIG, before: [{ command: ["a\u0000"] }] } })).toMatch(/^config: /)
  })
})

describe("isResult", () => {
  it("is true for the three statuses that end a run", () => {
    expect(["running", "success", "partial", "failure", "skipped"].filter((status) => isResult(status as never))).toStrictEqual(["success", "partial", "failure"])
  })
})

describe("destinationOf", () => {
  it("returns the name of the destination of the policy", () => {
    expect(destinationOf(CONFIG, "daily")).toBe("object-storage")
    expect(destinationOf(CONFIG, "weekly")).toBe("other-site")
  })

  it.each([
    ["a policy that the copy does not have", CONFIG, "monthly"],
    ["a copy without policies", { service: { id: SERVICE } }, "daily"],
    ["policies that are not a list", { policies: { daily: {} } }, "daily"],
    ["a policy without a destination", { policies: [{ name: "daily" }] }, "daily"],
    ["a destination without a name", { policies: [{ name: "daily", destination: { type: "s3" } }] }, "daily"],
    ["a destination name that is not text", { policies: [{ name: "daily", destination: { name: 1 } }] }, "daily"],
    ["an empty destination name", { policies: [{ name: "daily", destination: { name: "" } }] }, "daily"],
    ["a destination name with a NUL", { policies: [{ name: "daily", destination: { name: "a\u0000" } }] }, "daily"],
    ["a copy that is null", null, "daily"],
  ])("returns nothing for %s", (_what, config, policy) => {
    expect(destinationOf(config, policy)).toBeNull()
  })

  it("looks through half a million entries that are not policies in the time of one request", () => {
    const policies: unknown[] = Array.from({ length: 500_000 }, () => 0)
    policies.push({ name: "daily", destination: { name: "last" } })
    const started = performance.now()

    expect(destinationOf({ policies }, "daily")).toBe("last")

    // With a schema built for every entry, this took five seconds.
    expect(performance.now() - started).toBeLessThan(500)
  })

  it("returns nothing for a destination name with half of a surrogate pair", () => {
    expect(destinationOf({ policies: [{ name: "daily", destination: { name: "a\ud800" } }] }, "daily")).toBeNull()
  })

  it("skips an entry of the policies that is not a policy", () => {
    expect(destinationOf({ policies: [null, "daily", { name: "daily", destination: { name: "d" } }] }, "daily")).toBe("d")
  })

  it("returns nothing or a text that the database can store, for any copy", () => {
    fc.assert(fc.property(fc.jsonValue(), fc.string(), (config, policy) => {
      const name = destinationOf(config, policy)
      if (name !== null) {
        expect(name.length).toBeGreaterThan(0)
        expect(name).not.toContain("\u0000")
      }
    }))
  })
})
