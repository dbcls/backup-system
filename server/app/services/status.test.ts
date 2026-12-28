import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { type CurrentPolicy, type PairRuns, pairState, type RunFacts, type RunStatus, SERVICE_STATUSES, type SizedRun, statusRank, summarize } from "./status"

let counter = 0

function run(status: RunStatus, minute: number, more: Partial<RunFacts> = {}): RunFacts {
  counter += 1
  return {
    id: `00000000-0000-4000-8000-${counter.toString().padStart(12, "0")}`,
    status,
    startedAt: new Date(Date.UTC(2026, 11, 24, 0, minute)),
    finishedAt: status === "running" ? null : new Date(Date.UTC(2026, 11, 24, 0, minute + 1)),
    reason: null,
    destination: "object-storage",
    ...more,
  }
}

function sized(currentBytes: number, historyBytes: number, minute = 0): SizedRun {
  return { startedAt: new Date(Date.UTC(2026, 11, 24, 0, minute)), currentBytes, historyBytes, snapshotsCount: 3, snapshotsOldest: "a", snapshotsNewest: "c" }
}

function policy(host: string, name: string, more: Partial<CurrentPolicy> = {}): CurrentPolicy {
  return { host, name, every: "1d", keepSnapshots: 30, destination: "object-storage", ...more }
}

function pair(host: string, name: string, more: Partial<PairRuns> = {}): PairRuns {
  return { host, policy: name, latest: null, finished: null, restorable: null, sized: null, ...more }
}

/** The runs of a pair whose newest run is the given one and ended. */
function ended(host: string, name: string, status: "success" | "partial" | "failure", minute = 0): PairRuns {
  const last = run(status, minute)
  return pair(host, name, { latest: last, finished: last, restorable: status === "failure" ? null : last })
}

const BACKED_UP = { backup: true, ended: false }

describe("pairState", () => {
  it("is none for a pair that sent nothing", () => {
    expect(pairState({ latest: null, finished: null })).toBe("none")
  })

  it.each<["success" | "partial" | "failure", string]>([
    ["success", "success"],
    ["partial", "failure"],
    ["failure", "failure"],
  ])("is decided by the newest run that ended: %s is %s", (status, state) => {
    const last = run(status, 0)

    expect(pairState({ latest: last, finished: last })).toBe(state)
  })

  it("is running while the first run has no result", () => {
    expect(pairState({ latest: run("running", 0), finished: null })).toBe("running")
  })

  it("is running after a success while the next run has no result", () => {
    expect(pairState({ latest: run("running", 5), finished: run("success", 0) })).toBe("running")
  })

  it("stays a failure while the run after the failure has no result", () => {
    expect(pairState({ latest: run("running", 5), finished: run("failure", 0) })).toBe("failure")
    expect(pairState({ latest: run("running", 5), finished: run("partial", 0) })).toBe("failure")
  })
})

describe("summarize", () => {
  it("is not installed for a service that sent nothing", () => {
    const summary = summarize({ ...BACKED_UP, policies: [], pairs: [] })

    expect(summary).toStrictEqual({ status: "not-installed", restorableAt: null, destinations: [], totalBytes: null, rows: [] })
  })

  it("is not installed for a policy of the configuration file that has not run", () => {
    const summary = summarize({ ...BACKED_UP, policies: [policy("host-a", "daily")], pairs: [] })

    expect(summary.status).toBe("not-installed")
    expect(summary.rows).toHaveLength(1)
    expect(summary.rows[0]).toMatchObject({ host: "host-a", policy: "daily", inConfig: true, state: "none", every: "1d", keepSnapshots: 30 })
    expect(summary.destinations).toStrictEqual(["object-storage"])
  })

  it("takes the heaviest state of the policies", () => {
    const policies = [policy("host-a", "daily"), policy("host-a", "weekly"), policy("host-b", "daily")]
    const good = ended("host-a", "daily", "success")
    const going = pair("host-a", "weekly", { latest: run("running", 3) })
    const bad = ended("host-b", "daily", "partial")

    expect(summarize({ ...BACKED_UP, policies, pairs: [good] }).status).toBe("success")
    expect(summarize({ ...BACKED_UP, policies, pairs: [good, going] }).status).toBe("running")
    expect(summarize({ ...BACKED_UP, policies, pairs: [good, going, bad] }).status).toBe("failure")
  })

  it("shows that a service is ended or not backed up, whatever its hosts sent", () => {
    const policies = [policy("host-a", "daily")]
    const pairs = [ended("host-a", "daily", "failure")]

    expect(summarize({ backup: true, ended: true, policies, pairs }).status).toBe("ended")
    expect(summarize({ backup: false, ended: false, policies, pairs }).status).toBe("no-backup")
    expect(summarize({ backup: false, ended: true, policies, pairs }).status).toBe("ended")
  })

  it("does not count the failure of a policy that the configuration file does not have any more", () => {
    const summary = summarize({
      ...BACKED_UP,
      policies: [policy("host-a", "daily")],
      pairs: [ended("host-a", "daily", "success"), ended("host-a", "old-name", "failure")],
    })

    expect(summary.status).toBe("success")
    expect(summary.rows.map((row) => [row.policy, row.inConfig, row.state])).toStrictEqual([["daily", true, "success"], ["old-name", false, "failure"]])
  })

  it("counts every policy of a host that has no copy of its configuration file", () => {
    const summary = summarize({
      ...BACKED_UP,
      policies: [policy("host-a", "daily")],
      pairs: [ended("host-a", "daily", "success"), ended("host-b", "daily", "failure")],
    })

    expect(summary.status).toBe("failure")
    expect(summary.rows.find((row) => row.host === "host-b")?.inConfig).toBe(true)
  })

  it("adds the sizes of every policy, the ones that the configuration file does not have included", () => {
    const summary = summarize({
      ...BACKED_UP,
      policies: [policy("host-a", "daily")],
      pairs: [
        { ...ended("host-a", "daily", "success"), sized: sized(100, 20) },
        { ...ended("host-a", "old-name", "success"), sized: sized(7, 0) },
      ],
    })

    expect(summary.totalBytes).toBe(127)
  })

  it("has no total while no run said a size", () => {
    expect(summarize({ ...BACKED_UP, policies: [policy("host-a", "daily")], pairs: [ended("host-a", "daily", "failure")] }).totalBytes).toBeNull()
  })

  it("takes the time of the newest snapshot of the policies of the configuration file", () => {
    const summary = summarize({
      ...BACKED_UP,
      policies: [policy("host-a", "daily"), policy("host-a", "weekly")],
      pairs: [ended("host-a", "daily", "success", 10), ended("host-a", "weekly", "partial", 30), ended("host-a", "old-name", "success", 50)],
    })

    expect(summary.restorableAt).toStrictEqual(new Date(Date.UTC(2026, 11, 24, 0, 30)))
  })

  it("names each destination once, in the order of the names", () => {
    const summary = summarize({
      ...BACKED_UP,
      policies: [policy("host-a", "daily", { destination: "tape" }), policy("host-a", "weekly", { destination: "object-storage" }), policy("host-b", "daily", { destination: "tape" })],
      pairs: [],
    })

    expect(summary.destinations).toStrictEqual(["object-storage", "tape"])
  })

  it("takes the destination from the run when the configuration file names none", () => {
    const summary = summarize({
      ...BACKED_UP,
      policies: [policy("host-a", "daily", { destination: null })],
      pairs: [{ ...ended("host-a", "daily", "success"), finished: run("success", 0, { destination: "tape" }) }],
    })

    expect(summary.rows[0]?.destination).toBe("tape")
  })

  it("lists the policies of the configuration file first, by host and by name", () => {
    const summary = summarize({
      ...BACKED_UP,
      policies: [policy("host-b", "daily"), policy("host-a", "weekly"), policy("host-a", "daily")],
      pairs: [ended("host-a", "a-removed-policy", "success")],
    })

    expect(summary.rows.map((row) => `${row.host}/${row.policy}`)).toStrictEqual(["host-a/daily", "host-a/weekly", "host-b/daily", "host-a/a-removed-policy"])
  })

  it("keeps apart a host and a policy whose names run into each other", () => {
    const summary = summarize({
      ...BACKED_UP,
      policies: [policy("a", "b-c"), policy("a-b", "c")],
      pairs: [ended("a", "b-c", "failure"), ended("a-b", "c", "success")],
    })

    expect(summary.rows.map((row) => row.state)).toStrictEqual(["failure", "success"])
  })
})

describe("summarize, for any runs", () => {
  const name = fc.constantFrom("host-a", "host-b", "daily", "weekly", "x")
  const anyRun = fc.record({
    status: fc.constantFrom<RunStatus>("running", "success", "partial", "failure"),
    minute: fc.integer({ min: 0, max: 500 }),
  })
  const anyPair = fc.record({ host: name, policy: name, runs: fc.array(anyRun, { maxLength: 6 }), size: fc.option(fc.nat(1_000_000), { nil: null }) })
  const anyInput = fc.record({
    backup: fc.boolean(),
    ended: fc.boolean(),
    policies: fc.uniqueArray(fc.record({ host: name, name }), { selector: (one) => `${one.host}\n${one.name}`, maxLength: 6 }),
    pairs: fc.uniqueArray(anyPair, { selector: (one) => `${one.host}\n${one.policy}`, maxLength: 6 }),
  })

  /** The runs of a pair as the database gives them: the newest of each kind. */
  function build(input: typeof anyInput extends fc.Arbitrary<infer T> ? T : never) {
    const pairs: PairRuns[] = input.pairs.map((one) => {
      const runs = one.runs.map((each) => run(each.status, each.minute)).sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
      return {
        host: one.host,
        policy: one.policy,
        latest: runs[0] ?? null,
        finished: runs.find((each) => each.status !== "running") ?? null,
        restorable: runs.find((each) => each.status === "success" || each.status === "partial") ?? null,
        sized: one.size === null ? null : sized(one.size, 0),
      }
    })
    return { backup: input.backup, ended: input.ended, policies: input.policies.map((one) => policy(one.host, one.name)), pairs }
  }

  it("gives the same summary whatever the order of the policies and the pairs is", () => {
    fc.assert(fc.property(anyInput, (input) => {
      const built = build(input)
      const turned = { ...built, policies: [...built.policies].reverse(), pairs: [...built.pairs].reverse() }

      expect(summarize(turned)).toStrictEqual(summarize(built))
    }))
  })

  it("has one row for each pair of a host and a policy, and a state that the service can show", () => {
    fc.assert(fc.property(anyInput, (input) => {
      const built = build(input)
      const summary = summarize(built)
      const expected = new Set([...built.policies.map((one) => `${one.host}\n${one.name}`), ...built.pairs.map((one) => `${one.host}\n${one.policy}`)])

      expect(new Set(summary.rows.map((row) => `${row.host}\n${row.policy}`))).toStrictEqual(expected)
      expect(summary.rows).toHaveLength(expected.size)
      expect(SERVICE_STATUSES).toContain(summary.status)
      if (built.ended) expect(summary.status).toBe("ended")
      else if (!built.backup) expect(summary.status).toBe("no-backup")
    }))
  })

  it("is a failure exactly when a counted policy ended its newest ended run without a success", () => {
    fc.assert(fc.property(anyInput, (input) => {
      const built = { ...build(input), backup: true, ended: false }
      const summary = summarize(built)
      const failing = summary.rows.some((row) => row.inConfig && (row.finished?.status === "failure" || row.finished?.status === "partial"))

      expect(summary.status === "failure").toBe(failing)
    }))
  })

  it("never gets lighter when a policy is added that fails", () => {
    fc.assert(fc.property(anyInput, (input) => {
      const built = { ...build(input), backup: true, ended: false }
      const more = {
        ...built,
        policies: [...built.policies, policy("another-host", "another-policy")],
        pairs: [...built.pairs, ended("another-host", "another-policy", "failure")],
      }

      expect(statusRank(summarize(more).status)).toBeLessThanOrEqual(statusRank(summarize(built).status))
      expect(summarize(more).status).toBe("failure")
    }))
  })
})
