import { eq } from "drizzle-orm"
import { beforeEach, describe, expect, it } from "vitest"

import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { type RunSketch, storeTestRun } from "~/db/_runs.server"
import { seedService } from "~/db/_seed.server"
import { service, serviceOwner } from "~/db/schema"

import { createDestination } from "./destinations.server"
import type { DestinationInput } from "./names"
import { ownedServiceIds, type ServiceUsage, unregisteredUsage, usageByDestination, usageByService, usageForReader } from "./usage.server"

/** How much each destination holds, as the runs say it. */
const db = getDb()

const ADMIN = { sub: "sub-admin", accountName: "admin", name: "Admin" }

function registered(name: string): DestinationInput {
  return {
    name,
    label: `the destination ${name}`,
    place: { type: "local", path: "/path/to/mount" },
    capacityBytes: null,
    prices: { source: "manual", storageYenPerTibMonth: 0, restoreYenPerTib: 0 },
    description: "",
  }
}

/** A run of a policy that copies to the named destination. */
async function ran(serviceId: string, to: string, sketch: RunSketch): Promise<void> {
  const policy = sketch.policy ?? "daily"
  await storeTestRun(serviceId, { ...sketch, policies: [{ name: policy, every: "1d", keep_snapshots: 30, destination: { name: to } }] })
}

beforeEach(async () => {
  await emptyDatabase()
})

describe("usageByDestination", () => {
  it("is empty when there is no run", async () => {
    await seedService()

    expect(await usageByDestination(db)).toStrictEqual(new Map())
  })

  it("has a service at a destination that its runs name, with no size, when no run said one", async () => {
    const one = await seedService()
    await ran(one.id, "d1", { minute: 1, status: "running" })
    await ran(one.id, "d1", { minute: 2, status: "failure" })
    await ran(one.id, "d1", { minute: 3, status: "skipped" })

    expect(await usageByDestination(db)).toStrictEqual(new Map([["d1", { bytes: 0, services: 1 }]]))
  })

  it("counts a service whose runs all failed among the services of a destination, and adds nothing for it", async () => {
    const sized = await seedService("sized")
    const failing = await seedService("failing")
    await ran(sized.id, "d1", { minute: 1, status: "success", currentBytes: 100, historyBytes: 1 })
    await ran(failing.id, "d1", { minute: 2, status: "failure" })

    expect(await usageByDestination(db)).toStrictEqual(new Map([["d1", { bytes: 101, services: 2 }]]))
  })

  it("counts the newest run of a policy that says both sizes, and not the ones before", async () => {
    const one = await seedService()
    await ran(one.id, "d1", { minute: 1, status: "success", currentBytes: 1000, historyBytes: 200 })
    await ran(one.id, "d1", { minute: 2, status: "success", currentBytes: 2000, historyBytes: 300 })

    expect(await usageByDestination(db)).toStrictEqual(new Map([["d1", { bytes: 2300, services: 1 }]]))
  })

  it("keeps the size of the last run that said it, whatever came after", async () => {
    const one = await seedService()
    await ran(one.id, "d1", { minute: 1, status: "success", currentBytes: 2000, historyBytes: 300 })
    await ran(one.id, "d1", { minute: 2, status: "failure" })
    // A partial run that failed after its snapshot says the size of the newest copy only.
    await ran(one.id, "d1", { minute: 3, status: "partial", currentBytes: 9000, historyBytes: null })
    await ran(one.id, "d1", { minute: 4, status: "running" })

    expect((await usageByDestination(db)).get("d1")).toStrictEqual({ bytes: 2300, services: 1 })
  })

  it("counts a partial run that says both sizes", async () => {
    const one = await seedService()
    await ran(one.id, "d1", { minute: 1, status: "partial", currentBytes: 10, historyBytes: 5 })

    expect((await usageByDestination(db)).get("d1")?.bytes).toBe(15)
  })

  it("adds up the hosts, the policies and the services of a destination", async () => {
    const one = await seedService("one")
    const two = await seedService("two")
    await ran(one.id, "d1", { minute: 1, status: "success", host: "host-a", policy: "daily", currentBytes: 100, historyBytes: 1 })
    await ran(one.id, "d1", { minute: 2, status: "success", host: "host-b", policy: "daily", currentBytes: 200, historyBytes: 2 })
    await ran(one.id, "d1", { minute: 3, status: "success", host: "host-a", policy: "weekly", currentBytes: 400, historyBytes: 4 })
    await ran(two.id, "d1", { minute: 4, status: "success", currentBytes: 800, historyBytes: 8 })
    await ran(two.id, "d2", { minute: 5, status: "success", policy: "weekly", currentBytes: 1600, historyBytes: 16 })

    expect(await usageByDestination(db)).toStrictEqual(new Map([
      ["d1", { bytes: 1515, services: 2 }],
      ["d2", { bytes: 1616, services: 1 }],
    ]))
  })

  it("goes on counting a policy at the destination that it was moved away from", async () => {
    const one = await seedService()
    await ran(one.id, "d1", { minute: 1, status: "success", currentBytes: 1000, historyBytes: 200 })
    await ran(one.id, "d2", { minute: 2, status: "success", currentBytes: 3000, historyBytes: 0 })
    await ran(one.id, "d2", { minute: 3, status: "success", currentBytes: 3100, historyBytes: 50 })

    expect(await usageByDestination(db)).toStrictEqual(new Map([
      ["d1", { bytes: 1200, services: 1 }],
      ["d2", { bytes: 3150, services: 1 }],
    ]))
  })

  it("takes the run that started last, and not the one that arrived last", async () => {
    const one = await seedService()
    await ran(one.id, "d1", { minute: 5, status: "success", currentBytes: 500, historyBytes: 0 })
    await ran(one.id, "d1", { minute: 2, status: "success", currentBytes: 200, historyBytes: 0 })

    expect((await usageByDestination(db)).get("d1")?.bytes).toBe(500)
  })

  it("counts sizes that are larger than 32 bits and sums that are larger than one size", async () => {
    const one = await seedService()
    const large = 2 ** 50
    await ran(one.id, "d1", { minute: 1, status: "success", policy: "a", currentBytes: large, historyBytes: large })
    await ran(one.id, "d1", { minute: 2, status: "success", policy: "b", currentBytes: large, historyBytes: 1 })

    expect((await usageByDestination(db)).get("d1")?.bytes).toBe(3 * large + 1)
  })
})

describe("usageByService", () => {
  it("lists what each service holds at the destination, the largest first", async () => {
    const small = await seedService("small")
    const large = await seedService("large")
    const elsewhere = await seedService("elsewhere")
    await ran(small.id, "d1", { minute: 1, status: "success", currentBytes: 10, historyBytes: 1 })
    await ran(large.id, "d1", { minute: 2, status: "success", policy: "a", currentBytes: 100, historyBytes: 0 })
    await ran(large.id, "d1", { minute: 3, status: "success", policy: "b", currentBytes: 100, historyBytes: 0 })
    await ran(elsewhere.id, "d2", { minute: 4, status: "success", currentBytes: 999, historyBytes: 0 })

    expect(await usageByService(db, "d1")).toStrictEqual([
      { serviceId: large.id, label: "large", endedAt: null, bytes: 200 },
      { serviceId: small.id, label: "small", endedAt: null, bytes: 11 },
    ])
  })

  it("goes on listing a service that ended, with the time that it ended", async () => {
    const ended = await seedService("ended")
    await ran(ended.id, "d1", { minute: 1, status: "success", currentBytes: 10, historyBytes: 1 })
    const endedAt = new Date("2026-12-20T00:00:00Z")
    await db.update(service).set({ endedAt }).where(eq(service.id, ended.id))

    expect(await usageByService(db, "d1")).toStrictEqual([{ serviceId: ended.id, label: "ended", endedAt, bytes: 11 }])
  })

  it("orders services of one size by their names", async () => {
    const b = await seedService("b")
    const a = await seedService("a")
    await ran(b.id, "d1", { minute: 1, status: "success", currentBytes: 10, historyBytes: 0 })
    await ran(a.id, "d1", { minute: 2, status: "success", currentBytes: 10, historyBytes: 0 })

    expect((await usageByService(db, "d1")).map((one) => one.label)).toStrictEqual(["a", "b"])
  })

  it("is empty for a name that no run has", async () => {
    expect(await usageByService(db, "nothing")).toStrictEqual([])
  })

  it("lists a service whose runs said no size after the others, with no size", async () => {
    const failing = await seedService("a fails")
    const empty = await seedService("holds nothing")
    await ran(failing.id, "d1", { minute: 1, status: "failure" })
    await ran(empty.id, "d1", { minute: 2, status: "success", currentBytes: 0, historyBytes: 0 })

    expect(await usageByService(db, "d1")).toStrictEqual([
      { serviceId: empty.id, label: "holds nothing", endedAt: null, bytes: 0 },
      { serviceId: failing.id, label: "a fails", endedAt: null, bytes: null },
    ])
  })

  it("takes the name as text and not as a pattern or a statement", async () => {
    const one = await seedService()
    await ran(one.id, "d1", { minute: 1, status: "success" })

    expect(await usageByService(db, "d%")).toStrictEqual([])
    expect(await usageByService(db, "d1' or '1'='1")).toStrictEqual([])
  })
})

describe("unregisteredUsage", () => {
  it("lists the names that runs have and nobody registered, with what each service holds there", async () => {
    await createDestination(db, ADMIN, registered("d1"))
    const one = await seedService("one")
    const two = await seedService("two")
    await ran(one.id, "d1", { minute: 1, status: "success", currentBytes: 10, historyBytes: 0 })
    await ran(one.id, "typo", { minute: 2, status: "success", policy: "weekly", currentBytes: 20, historyBytes: 2 })
    await ran(two.id, "typo", { minute: 3, status: "success", currentBytes: 300, historyBytes: 0 })
    await ran(two.id, "another", { minute: 4, status: "success", policy: "weekly", currentBytes: 4, historyBytes: 0 })

    expect(await unregisteredUsage(db)).toStrictEqual([
      { name: "another", serviceId: two.id, label: "two", bytes: 4 },
      { name: "typo", serviceId: two.id, label: "two", bytes: 300 },
      { name: "typo", serviceId: one.id, label: "one", bytes: 22 },
    ])
  })

  it("lists a name that only failed runs have, with no size", async () => {
    const one = await seedService("one")
    await ran(one.id, "typo", { minute: 1, status: "failure" })
    await ran(one.id, "typo", { minute: 2, status: "running" })

    expect(await unregisteredUsage(db)).toStrictEqual([{ name: "typo", serviceId: one.id, label: "one", bytes: null }])
  })

  it("is empty when every name is registered", async () => {
    await createDestination(db, ADMIN, registered("d1"))
    const one = await seedService()
    await ran(one.id, "d1", { minute: 1, status: "success" })

    expect(await unregisteredUsage(db)).toStrictEqual([])
  })

  it("does not take a name that differs from a registered one in case as registered", async () => {
    await createDestination(db, ADMIN, registered("d1"))
    const one = await seedService()
    await ran(one.id, "D1", { minute: 1, status: "success" })

    expect((await unregisteredUsage(db)).map((row) => row.name)).toStrictEqual(["D1"])
  })
})

describe("ownedServiceIds", () => {
  it("gives the services that have an owner row with the sub", async () => {
    const mine = await seedService("mine")
    const waiting = await seedService("waiting")
    await seedService("of somebody else")
    await db.insert(serviceOwner).values([
      { serviceId: mine.id, accountName: "alice", keycloakSub: "sub-alice" },
      // Added by name, and nobody was signed in under the name yet.
      { serviceId: waiting.id, accountName: "alice" },
    ])

    expect(await ownedServiceIds(db, "sub-alice")).toStrictEqual(new Set([mine.id]))
    expect(await ownedServiceIds(db, "sub-bob")).toStrictEqual(new Set())
  })
})

describe("usageForReader", () => {
  const all: ServiceUsage[] = [
    { serviceId: "a", label: "a", endedAt: null, bytes: 100 },
    { serviceId: "b", label: "b", endedAt: null, bytes: 20 },
    { serviceId: "c", label: "c", endedAt: new Date("2026-12-20T00:00:00Z"), bytes: 3 },
  ]

  it("shows an administrator every service", () => {
    expect(usageForReader(all, { isAdmin: true, owned: new Set() })).toStrictEqual({ services: all, othersBytes: null })
  })

  it("shows somebody else the services that they own, and one number for the others", () => {
    expect(usageForReader(all, { isAdmin: false, owned: new Set(["b"]) })).toStrictEqual({ services: [all[1]], othersBytes: 103 })
  })

  it("shows somebody who owns none of them the sum alone", () => {
    expect(usageForReader(all, { isAdmin: false, owned: new Set(["z"]) })).toStrictEqual({ services: [], othersBytes: 123 })
  })

  it("adds nothing for a service of somebody else that has no size", () => {
    const withNone: ServiceUsage[] = [...all, { serviceId: "d", label: "d", endedAt: null, bytes: null }]

    expect(usageForReader(withNone, { isAdmin: false, owned: new Set(["b"]) })).toStrictEqual({ services: [all[1]], othersBytes: 103 })
    expect(usageForReader(withNone, { isAdmin: false, owned: new Set(["d"]) })).toStrictEqual({ services: [withNone[3]], othersBytes: 123 })
  })

  it("has no others when the reader owns them all", () => {
    expect(usageForReader(all, { isAdmin: false, owned: new Set(["a", "b", "c"]) })).toStrictEqual({ services: all, othersBytes: 0 })
  })
})
