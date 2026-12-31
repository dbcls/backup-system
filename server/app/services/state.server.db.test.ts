import { beforeEach, describe, expect, it } from "vitest"

import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { runIdOf, storeTestRun } from "~/db/_runs.server"
import { seedService } from "~/db/_seed.server"

import { configCopiesOf, currentPolicies, failedFilesOf, findRun, HOSTS_READ, pairRuns, POLICIES_READ, runGroups, runsOf, summariesOf } from "./state.server"

/** What the screens read of the runs and of the copies of the configuration files, against the test database. */
const db = getDb()

beforeEach(async () => {
  await emptyDatabase()
})

function at(minute: number): Date {
  return new Date(Date.UTC(2026, 11, 1, 0, minute))
}

describe("currentPolicies", () => {
  it("reads the policies of the newest copy of each host", async () => {
    const service = await seedService()
    await storeTestRun(service.id, { minute: 1, status: "success", policies: [{ name: "old-name", every: "1d", keep_snapshots: 3, destination: { name: "tape" } }], policy: "old-name" })
    await storeTestRun(service.id, {
      minute: 2,
      status: "success",
      policies: [
        { name: "daily", every: "1d", keep_snapshots: 30, destination: { name: "object-storage", type: "s3" } },
        { name: "weekly", every: "7d", keep_snapshots: 8, destination: { name: "tape" } },
      ],
    })
    await storeTestRun(service.id, { minute: 3, status: "running", host: "host-b" })

    expect((await currentPolicies(db, [service.id])).get(service.id)).toStrictEqual([
      { host: "host-a", name: "daily", every: "1d", keepSnapshots: 30, destination: "object-storage" },
      { host: "host-a", name: "weekly", every: "7d", keepSnapshots: 8, destination: "tape" },
      { host: "host-b", name: "daily", every: "1d", keepSnapshots: 30, destination: "object-storage" },
    ])
  })

  it("reads a field of another type as absent, and leaves out a policy with no name", async () => {
    const service = await seedService()
    await storeTestRun(service.id, {
      minute: 1,
      status: "running",
      policies: [
        { name: "daily", every: 86_400, keep_snapshots: "30", destination: "tape" },
        { name: 5 },
        "not a policy",
        null,
        { name: "weekly", keep_snapshots: 1.5, destination: { name: ["tape"] } },
        { name: "huge", keep_snapshots: 1e30 },
        { name: "daily", every: "9d" },
      ],
    })

    expect((await currentPolicies(db, [service.id])).get(service.id)).toStrictEqual([
      { host: "host-a", name: "daily", every: null, keepSnapshots: null, destination: null },
      { host: "host-a", name: "weekly", every: null, keepSnapshots: null, destination: null },
      { host: "host-a", name: "huge", every: null, keepSnapshots: null, destination: null },
    ])
  })

  it.each([[{ a: 1 }], ["text"], [null], [undefined]])("reads no policy from a copy whose policies are %j", async (policies) => {
    const service = await seedService()
    await storeTestRun(service.id, { minute: 1, status: "running", policies: policies ?? [] })

    expect(await currentPolicies(db, [service.id])).toStrictEqual(new Map())
  })

  it("reads a bounded number of policies of a copy, and of copies of a service", async () => {
    const service = await seedService()
    const many = Array.from({ length: POLICIES_READ + 5 }, (_, index) => ({ name: `p${index}` }))
    for (let host = 0; host < HOSTS_READ + 2; host++) {
      await storeTestRun(service.id, { minute: host, status: "running", host: `host-${host.toString().padStart(3, "0")}`, policy: "p0", policies: host === HOSTS_READ + 1 ? many : [{ name: "p0" }] })
    }

    const read = (await currentPolicies(db, [service.id])).get(service.id) ?? []

    // The newest copy is of the last host, and the two oldest copies are not read.
    expect(new Set(read.map((one) => one.host)).size).toBe(HOSTS_READ)
    expect(read.some((one) => one.host === "host-000" || one.host === "host-001")).toBe(false)
    expect(read.filter((one) => one.host === `host-${(HOSTS_READ + 1).toString().padStart(3, "0")}`)).toHaveLength(POLICIES_READ)
  })

  it("keeps the services apart, and asks nothing for no service", async () => {
    const mine = await seedService("mine")
    const theirs = await seedService("theirs")
    await storeTestRun(theirs.id, { minute: 1, status: "running" })

    expect((await currentPolicies(db, [mine.id, theirs.id])).has(mine.id)).toBe(false)
    expect((await currentPolicies(db, [mine.id, theirs.id])).get(theirs.id)).toHaveLength(1)
    expect(await currentPolicies(db, [])).toStrictEqual(new Map())
  })
})

describe("pairRuns", () => {
  it("returns the newest run of each kind for each host and policy", async () => {
    const service = await seedService()
    await storeTestRun(service.id, { minute: 10, status: "success", currentBytes: 100, historyBytes: 10 })
    await storeTestRun(service.id, { minute: 20, status: "partial", currentBytes: 200, historyBytes: null })
    await storeTestRun(service.id, { minute: 30, status: "failure" })
    await storeTestRun(service.id, { minute: 40, status: "running" })
    await storeTestRun(service.id, { minute: 50, status: "skipped" })

    const [pair, ...others] = (await pairRuns(db, [service.id])).get(service.id) ?? []

    expect(others).toStrictEqual([])
    expect(pair?.latest).toMatchObject({ id: runIdOf(40), status: "running", startedAt: at(40), finishedAt: null })
    expect(pair?.finished).toMatchObject({ id: runIdOf(30), status: "failure", reason: "the destination refused the connection" })
    expect(pair?.restorable).toMatchObject({ id: runIdOf(20), status: "partial", destination: "object-storage" })
    // The partial run that failed after its snapshot says no size of the history.
    expect(pair?.sized).toStrictEqual({ startedAt: at(10), currentBytes: 100, historyBytes: 10, snapshotsCount: 3, snapshotsOldest: "20261201T000000Z", snapshotsNewest: "20261201T001000Z" })
  })

  it("keeps the hosts, the policies and the services apart", async () => {
    const mine = await seedService("mine")
    const theirs = await seedService("theirs")
    await storeTestRun(mine.id, { minute: 1, status: "success" })
    await storeTestRun(mine.id, { minute: 2, status: "failure", policy: "weekly" })
    await storeTestRun(mine.id, { minute: 3, status: "running", host: "host-b" })
    await storeTestRun(theirs.id, { minute: 4, status: "failure" })

    const pairs = await pairRuns(db, [mine.id, theirs.id])

    expect((pairs.get(mine.id) ?? []).map((one) => [one.host, one.policy, one.latest?.status]).sort()).toStrictEqual([
      ["host-a", "daily", "success"],
      ["host-a", "weekly", "failure"],
      ["host-b", "daily", "running"],
    ])
    expect((pairs.get(theirs.id) ?? []).map((one) => one.latest?.id)).toStrictEqual([runIdOf(4)])
  })

  it("has nothing for a pair that only skipped", async () => {
    const service = await seedService()
    await storeTestRun(service.id, { minute: 1, status: "skipped" })

    expect(await pairRuns(db, [service.id])).toStrictEqual(new Map())
    expect(await pairRuns(db, [])).toStrictEqual(new Map())
  })
})

describe("summariesOf", () => {
  it("decides the state of each service from what its hosts sent", async () => {
    const good = await seedService("good")
    const bad = await seedService("bad")
    const silent = await seedService("silent")
    await storeTestRun(good.id, { minute: 1, status: "success", currentBytes: 1000, historyBytes: 24 })
    await storeTestRun(bad.id, { minute: 2, status: "success" })
    await storeTestRun(bad.id, { minute: 3, status: "failure" })

    const summaries = await summariesOf(db, [good, bad, silent].map((one) => ({ id: one.id, backup: true, endedAt: null })))

    expect(summaries.get(good.id)).toMatchObject({ status: "success", restorableAt: at(1), destinations: ["object-storage"], totalBytes: 1024 })
    expect(summaries.get(bad.id)).toMatchObject({ status: "failure", restorableAt: at(2) })
    expect(summaries.get(silent.id)).toStrictEqual({ status: "not-installed", restorableAt: null, destinations: [], totalBytes: null, rows: [] })
  })

  it("does not count a policy that the newest copy of the configuration file does not have", async () => {
    const service = await seedService()
    await storeTestRun(service.id, { minute: 1, status: "failure", policy: "old-name" })
    await storeTestRun(service.id, { minute: 2, status: "success" })

    const summary = (await summariesOf(db, [{ id: service.id, backup: true, endedAt: null }])).get(service.id)

    expect(summary?.status).toBe("success")
    expect(summary?.rows.map((row) => [row.policy, row.inConfig])).toStrictEqual([["daily", true], ["old-name", false]])
  })

  it("shows an ended service as ended", async () => {
    const service = await seedService()
    await storeTestRun(service.id, { minute: 1, status: "failure" })

    expect((await summariesOf(db, [{ id: service.id, backup: true, endedAt: at(9) }])).get(service.id)?.status).toBe("ended")
  })
})

describe("failedFilesOf", () => {
  it("adds up the files that a run could not copy, and leaves out a run that said nothing of them", async () => {
    const service = await seedService()
    await storeTestRun(service.id, { minute: 1, status: "partial" })
    await storeTestRun(service.id, { minute: 2, status: "success" })
    await storeTestRun(service.id, { minute: 3, status: "failure" })

    expect(await failedFilesOf(db, [1, 2, 3].map(runIdOf))).toStrictEqual(new Map([[runIdOf(1), 1], [runIdOf(2), 0]]))
    expect(await failedFilesOf(db, [])).toStrictEqual(new Map())
  })
})

describe("runsOf", () => {
  it("returns the runs newest first, a page at a time, with the count of them all", async () => {
    const service = await seedService()
    // Stored in another order than they started in.
    for (const minute of [3, 1, 5, 2, 4]) await storeTestRun(service.id, { minute, status: "success", sentBytes: minute })
    await storeTestRun((await seedService("another")).id, { minute: 9, status: "success" })

    expect((await runsOf(db, service.id, { offset: 0, limit: 2 })).map((one) => one.sentBytes)).toStrictEqual([5, 4])
    expect((await runsOf(db, service.id, { offset: 4, limit: 2 })).map((one) => one.sentBytes)).toStrictEqual([1])
    expect(await runsOf(db, service.id, { offset: 5, limit: 2 })).toStrictEqual([])
    expect(await runGroups(db, service.id)).toStrictEqual([{ host: "host-a", policy: "daily", status: "success", count: 5 }])
  })

  it("marks a run with no result as stopped once a later run of the same host and policy exists", async () => {
    const service = await seedService()
    await storeTestRun(service.id, { minute: 1, status: "running" })
    await storeTestRun(service.id, { minute: 2, status: "skipped" })
    await storeTestRun(service.id, { minute: 3, status: "running", policy: "weekly" })
    await storeTestRun(service.id, { minute: 4, status: "running", host: "host-b" })

    const stopped = async () => Object.fromEntries((await runsOf(db, service.id, { offset: 0, limit: 10 })).map((one) => [one.id, one.stopped]))

    // A skipped run, a run of another policy and a run of another host are no later run of the pair.
    expect(await stopped()).toStrictEqual({ [runIdOf(1)]: false, [runIdOf(2)]: false, [runIdOf(3)]: false, [runIdOf(4)]: false })

    await storeTestRun(service.id, { minute: 5, status: "running" })

    expect(await stopped()).toMatchObject({ [runIdOf(1)]: true, [runIdOf(5)]: false })
  })

  it("keeps to the results, the policies and the hosts that are asked for", async () => {
    const service = await seedService()
    await storeTestRun(service.id, { minute: 1, status: "running" })
    await storeTestRun(service.id, { minute: 2, status: "success" })
    await storeTestRun(service.id, { minute: 3, status: "failure", policy: "weekly" })
    await storeTestRun(service.id, { minute: 4, status: "running", host: "host-b" })
    const found = async (only: Parameters<typeof runsOf>[3]) => (await runsOf(db, service.id, { offset: 0, limit: 10 }, only)).map((one) => one.id)

    // A run that a later one followed is a stopped one, and not one that is going on.
    expect(await found({ statuses: ["running"] })).toStrictEqual([runIdOf(4)])
    expect(await found({ statuses: ["stopped"] })).toStrictEqual([runIdOf(1)])
    expect(await found({ statuses: ["failure", "stopped"] })).toStrictEqual([runIdOf(3), runIdOf(1)])
    expect(await found({ policies: ["daily"], hosts: ["host-a"] })).toStrictEqual([runIdOf(2), runIdOf(1)])
    expect(await found({ policies: ["weekly"], hosts: ["host-b"] })).toStrictEqual([])
    expect(await found({ statuses: [], policies: [], hosts: [] })).toHaveLength(4)
  })

  it("has as many runs in the groups as each condition lists", async () => {
    const service = await seedService()
    await storeTestRun(service.id, { minute: 1, status: "running" })
    await storeTestRun(service.id, { minute: 2, status: "success" })
    await storeTestRun(service.id, { minute: 3, status: "success" })
    await storeTestRun(service.id, { minute: 4, status: "running", host: "host-b" })
    await storeTestRun((await seedService("another")).id, { minute: 9, status: "failure" })

    const groups = await runGroups(db, service.id)

    expect(groups).toHaveLength(3)
    for (const group of groups) {
      const listed = await runsOf(db, service.id, { offset: 0, limit: 10 }, { statuses: [group.status], policies: [group.policy], hosts: [group.host] })
      expect(listed).toHaveLength(group.count)
    }
    expect(await runGroups(db, (await seedService("silent")).id)).toStrictEqual([])
  })

  it("does not mark a run that has its result", async () => {
    const service = await seedService()
    await storeTestRun(service.id, { minute: 1, status: "failure" })
    await storeTestRun(service.id, { minute: 2, status: "success" })

    expect((await runsOf(db, service.id, { offset: 0, limit: 10 })).map((one) => one.stopped)).toStrictEqual([false, false])
  })
})

describe("findRun", () => {
  it("returns the run of the service with everything that the host sent", async () => {
    const service = await seedService()
    const id = await storeTestRun(service.id, { minute: 7, status: "partial", reason: "3 files could not be read" })

    expect(await findRun(db, service.id, id.toUpperCase())).toMatchObject({
      id,
      status: "partial",
      stopped: false,
      reason: "3 files could not be read",
      zukeVersion: "1.2.3",
      changesNew: 1,
      changesChanged: 2,
      changesRemoved: 3,
      changesUnchanged: 4,
      problemsUnreadable: 1,
      snapshot: "20261201T000700Z",
    })
  })

  it("returns null for the run of another service, an id that no run has, and a text that is no id", async () => {
    const mine = await seedService("mine")
    const theirs = await seedService("theirs")
    const id = await storeTestRun(theirs.id, { minute: 1, status: "success" })

    expect(await findRun(db, mine.id, id)).toBeNull()
    expect(await findRun(db, mine.id, runIdOf(999))).toBeNull()
    expect(await findRun(db, mine.id, "not-an-id")).toBeNull()
  })
})

describe("configCopiesOf", () => {
  it("returns the copy of each host, by host", async () => {
    const service = await seedService()
    await storeTestRun(service.id, { minute: 1, status: "success", host: "host-b" })
    await storeTestRun(service.id, { minute: 2, status: "success", host: "host-a" })
    await storeTestRun((await seedService("another")).id, { minute: 3, status: "success", host: "host-c" })

    const copies = await configCopiesOf(db, service.id)

    expect(copies.map((one) => [one.host, one.startedAt])).toStrictEqual([["host-a", at(2)], ["host-b", at(1)]])
    expect(copies[0]?.config).toMatchObject({ service: { id: service.id }, policies: [{ name: "daily" }] })
  })
})
