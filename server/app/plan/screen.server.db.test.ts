import { createHash } from "node:crypto"

import { beforeEach, describe, expect, it } from "vitest"

import { scanLimits, storeScan } from "~/api/scans.server"
import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { storeTestRun } from "~/db/_runs.server"
import { seedService } from "~/db/_seed.server"
import { createDestination, setDestinationClosed } from "~/destinations/destinations.server"
import type { DestinationInput } from "~/destinations/names"

import type { Choice, Policy } from "./model"
import { directoriesUnder, savePlan, scansForPlan } from "./plan.server"
import { slotOf } from "./schedule"
import { planScreen } from "./screen.server"

/** What the screen of the policies is given. */
const db = getDb()
const ADMIN = { sub: "sub-admin", accountName: "admin", name: "Admin" }
const BY = { accountName: "owner" }

function registered(name: string, over: Partial<DestinationInput> = {}): DestinationInput {
  return {
    name,
    label: name,
    place: { type: "local", path: "/path/to/mount" },
    capacityBytes: null,
    prices: { source: "manual", storageYenPerTibMonth: 300, restoreYenPerTib: 7 },
    description: "",
    ...over,
  }
}

async function scanned(serviceId: string, sketch: { host?: string, root?: string, at?: string }, paths: string[]): Promise<void> {
  const text = [
    JSON.stringify({ zuke_scan: 1, zuke_version: "1.2.3", host: sketch.host ?? "host-a", root: sketch.root ?? "/data", scanned_at: sketch.at ?? "2026-12-24T03:15:00Z" }),
    ...[...paths, "."].map((path) => JSON.stringify({ path, files: 1, size: 10, changed: { "1d": 1, "7d": 2, "30d": 3 } })),
  ]
  const source = (async function* () {
    for (const line of text) yield await Promise.resolve(line)
  })()
  await storeScan(db, serviceId, source, createHash("sha256").update(text.join("\n")).digest("hex"), scanLimits(10_000))
}

const P: Policy = { id: "p", name: "p", everyDays: 1, keepSnapshots: 3, destination: "d1", startMinute: 60, weekday: null, slot: 1, maxRemoved: null, lockFile: "", credentialsFile: "" }

async function saved(serviceId: string, revision: number, policies: Policy[], choices: Choice[]) {
  expect(await savePlan(db, BY, serviceId, revision, { policies, choices, commands: [] })).toStrictEqual({ saved: true })
}

const choice = (path: string, by: string | null = "p", host = "host-a"): Choice => ({ host, path, policy: by })

beforeEach(async () => {
  await emptyDatabase()
})

describe("planScreen with no plan", () => {
  it("starts with the three first policies at different times and no destination when there are several", async () => {
    await createDestination(db, ADMIN, registered("d1"))
    await createDestination(db, ADMIN, registered("d2"))
    const service = await seedService()

    const screen = await planScreen(db, service.id)

    expect([screen.revision, screen.saved, screen.choices, screen.trees, screen.scans]).toStrictEqual([0, null, [], [], []])
    expect(screen.policies.map((one) => [one.id, one.name, one.everyDays, one.keepSnapshots, one.destination, one.weekday, one.slot])).toStrictEqual([
      ["new-1", "daily", 1, 30, null, null, 1],
      ["new-2", "weekly", 7, 8, null, 0, 2],
      ["new-3", "monthly", 31, 12, null, null, 3],
    ])
    expect(new Set(screen.policies.map((one) => slotOf(one.startMinute))).size).toBe(3)
  })

  it("puts in the only destination that is open", async () => {
    await createDestination(db, ADMIN, registered("d1"))
    await createDestination(db, ADMIN, registered("d2"))
    await setDestinationClosed(db, ADMIN, "d1", true)
    const service = await seedService()

    expect((await planScreen(db, service.id)).policies.map((one) => one.destination)).toStrictEqual(["d2", "d2", "d2"])
  })

  it("keeps a saved plan with no policy empty", async () => {
    const service = await seedService()
    await saved(service.id, 0, [], [])

    const screen = await planScreen(db, service.id)

    expect([screen.revision, screen.saved?.by, screen.policies]).toStrictEqual([1, "owner", []])
  })
})

describe("planScreen with a plan", () => {
  beforeEach(async () => {
    await createDestination(db, ADMIN, registered("d1"))
  })

  it("opens the trees of the scan results in use down to every choice", async () => {
    const service = await seedService()
    await scanned(service.id, { root: "/old", at: "2026-12-01T00:00:00Z" }, ["a"])
    await scanned(service.id, { root: "/old/a" }, [])
    await scanned(service.id, { root: "/data" }, ["a/b/c", "a/b", "a", "z/y", "z"])
    await saved(service.id, 0, [P], [choice("/data/a/b/c")])

    const screen = await planScreen(db, service.id)

    expect(screen.trees.map((tree) => tree.root).sort()).toStrictEqual(["/data", "/old/a"])
    const tree = screen.trees.find((one) => one.root === "/data")
    expect(tree?.top).toMatchObject({ relative: ".", path: "/data", children: 2 })
    expect(Object.keys(tree?.branches ?? {}).sort()).toStrictEqual([".", "a", "a/b"])
    expect(tree?.branches["."]?.rows.map((row) => [row.relative, row.children])).toStrictEqual([["a", 1], ["z", 1]])
    expect(screen.chosen.map((row) => [row.host, row.path])).toStrictEqual([["host-a", "/data/a/b/c"]])
    expect(screen.choices).toStrictEqual([choice("/data/a/b/c", screen.policies[0]?.id)])
  })

  it("has a chosen directory beyond the first 100 names among the rows of its parent", async () => {
    const service = await seedService()
    const names = Array.from({ length: 150 }, (_, i) => `n/${String(i).padStart(3, "0")}`)
    await scanned(service.id, {}, [...names, "n"])
    await saved(service.id, 0, [P], [choice("/data/n/149"), choice("/data/n/000")])

    const [tree] = (await planScreen(db, service.id)).trees
    const branch = tree?.branches.n

    expect(branch?.rows.map((row) => row.relative)).toStrictEqual([...names.slice(0, 100), "n/149"])
    expect([branch?.total, branch?.totalSize, branch?.next]).toStrictEqual([150, 1500, 100])
  })

  it("lists the rows of a branch in the same order of names as a page of the directories", async () => {
    const service = await seedService()
    await scanned(service.id, {}, ["\u{1F600}", "\uFF21", "a"])
    const [scan] = await scansForPlan(db, service.id)
    if (scan === undefined) throw new Error("no scan")

    const page = await directoriesUnder(db, scan, ".", { offset: 0, limit: 100 })
    const [tree] = (await planScreen(db, service.id)).trees

    expect(tree?.branches["."]?.rows.map((row) => row.relative)).toStrictEqual(page.rows.map((row) => row.relative))
  })

  it("has no row for a choice that no scan result in use has", async () => {
    const service = await seedService()
    await scanned(service.id, {}, ["a", "b"])
    await saved(service.id, 0, [P], [choice("/data/a"), choice("/data/b")])
    await scanned(service.id, { at: "2026-12-25T00:00:00Z" }, ["b"])

    const screen = await planScreen(db, service.id)

    expect(screen.choices.map((one) => one.path)).toStrictEqual(["/data/a", "/data/b"])
    expect(screen.chosen.map((one) => one.path)).toStrictEqual(["/data/b"])
  })

  it("gives the destinations what they hold and what their prices are", async () => {
    await createDestination(db, ADMIN, registered("aws", {
      place: { type: "s3", endpoint: "https://s3.ap-northeast-1.amazonaws.com", bucket: "b", prefix: null, region: "ap-northeast-1", storageClass: "GLACIER_IR" },
      prices: { source: "aws" },
      capacityBytes: 1000,
    }))
    const service = await seedService()
    const other = await seedService("other")
    await storeTestRun(service.id, { minute: 1, status: "success", currentBytes: 100, historyBytes: 1, policies: [{ name: "daily", destination: { name: "d1" } }] })
    await storeTestRun(other.id, { minute: 2, status: "success", currentBytes: 200, historyBytes: 2, policies: [{ name: "daily", destination: { name: "d1" } }] })

    const screen = await planScreen(db, service.id)
    const by = new Map(screen.destinations.map((one) => [one.name, one]))

    expect(by.get("d1")).toMatchObject({ usageBytes: 303, capacityBytes: null, closed: false, pricing: { source: "manual", storageYenPerTibMonth: 300, restoreYenPerTib: 7 } })
    expect(by.get("aws")).toMatchObject({ usageBytes: 0, capacityBytes: 1000, pricing: { source: "aws", minStorageDays: 90, minObjectBytes: 128 * 1024 } })
    expect(screen.held).toStrictEqual([{ host: "host-a", policy: "daily", destination: "d1", bytes: 101 }])
  })
})
