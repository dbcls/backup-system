import { createHash } from "node:crypto"

import { beforeEach, describe, expect, it } from "vitest"

import { scanLimits, storeScan } from "~/api/scans.server"
import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { seedService } from "~/db/_seed.server"
import { createDestination } from "~/destinations/destinations.server"

import type { Choice, Policy } from "./model"
import { pairEstimates } from "./overview.server"
import { deleteScan, readPlan, savePlan, scansForPlan } from "./plan.server"

/** The estimates of the saved plan, as `docs/estimate.md` defines them. */
const db = getDb()
const ADMIN = { sub: "sub-admin", accountName: "admin", name: "Admin" }
const BY = { accountName: "owner" }

interface Line {
  path: string
  size: number
  changed?: [day: number, week: number, month: number]
}

async function scanned(serviceId: string, lines: Line[], sketch: { host?: string, root?: string, at?: string } = {}): Promise<void> {
  // The line of the scanned directory is the last one.
  const ordered = [...lines].sort((a, b) => Number(a.path === ".") - Number(b.path === "."))
  const text = [
    JSON.stringify({ zuke_scan: 1, zuke_version: "1.2.3", host: sketch.host ?? "host-a", root: sketch.root ?? "/data", scanned_at: sketch.at ?? "2026-12-24T03:15:00Z" }),
    ...ordered.map((one) => {
      const [day, week, month] = one.changed ?? [0, 0, 0]
      return JSON.stringify({ path: one.path, files: 10, size: one.size, changed: { "1d": day, "7d": week, "30d": month } })
    }),
  ]
  const source = (async function* () {
    for (const line of text) yield await Promise.resolve(line)
  })()
  await storeScan(db, serviceId, source, createHash("sha256").update(text.join("\n")).digest("hex"), scanLimits(10_000))
}

function policy(name: string, slot: number, over: Partial<Policy> = {}): Policy {
  return { id: name, name, everyDays: 1, keepSnapshots: 2, destination: "d1", startMinute: 0, weekday: null, slot, maxRemoved: null, lockFile: "", credentialsFile: "", ...over }
}

function choice(path: string, by: string | null, host = "host-a"): Choice {
  return { host, path, policy: by }
}

async function save(serviceId: string, policies: Policy[], choices: Choice[]): Promise<void> {
  const revision = (await readPlan(db, serviceId))?.revision ?? 0
  expect(await savePlan(db, BY, serviceId, revision, { policies, choices, commands: [] })).toStrictEqual({ saved: true })
}

beforeEach(async () => {
  await emptyDatabase()
  await createDestination(db, ADMIN, {
    name: "d1",
    label: "d1",
    place: { type: "local", path: "/path/to/mount" },
    capacityBytes: null,
    prices: { source: "manual", storageYenPerTibMonth: 1, restoreYenPerTib: 0 },
    description: "",
  })
})

describe("pairEstimates", () => {
  it("is empty when no owner saved a plan", async () => {
    const service = await seedService()
    await scanned(service.id, [{ path: ".", size: 100 }])

    expect(await pairEstimates(db, service.id)).toStrictEqual([])
  })

  it("has no entry for a policy that copies no directory", async () => {
    const service = await seedService()
    await scanned(service.id, [{ path: "a", size: 10 }, { path: ".", size: 100 }])
    await save(service.id, [policy("copies", 1), policy("idle", 2)], [choice("/data/a", "copies"), choice("/data", null)])

    expect((await pairEstimates(db, service.id)).map((one) => one.policy)).toStrictEqual(["copies"])
  })

  it.each<[string, [number, number, number], number]>([
    ["the day", [300, 1400, 3000], 300],
    ["the week", [100, 1400, 3000], 200],
    ["the month", [100, 700, 12_000], 400],
  ])("takes the daily change from %s when that rate is the largest", async (_what, changed, daily) => {
    const service = await seedService()
    await scanned(service.id, [{ path: ".", size: 1_000_000, changed }])
    await save(service.id, [policy("p", 1, { everyDays: 7, weekday: 0, keepSnapshots: 8 })], [choice("/data", "p")])

    expect(await pairEstimates(db, service.id)).toStrictEqual([
      { host: "host-a", policy: "p", totalBytes: 1_000_000 + daily * 7 * 8, dailyBytes: daily, partial: false },
    ])
  })

  it("does not put more into the history by one run than the directory holds", async () => {
    const service = await seedService()
    await scanned(service.id, [{ path: ".", size: 1000, changed: [900, 900, 900] }])
    await save(service.id, [policy("p", 1, { everyDays: 31, keepSnapshots: 12 })], [choice("/data", "p")])

    expect(await pairEstimates(db, service.id)).toStrictEqual([{ host: "host-a", policy: "p", totalBytes: 13_000, dailyBytes: 900, partial: false }])
  })

  it("adds up the directories of a policy, each with its own largest rate and its own limit", async () => {
    const service = await seedService()
    await scanned(service.id, [
      { path: "a", size: 100, changed: [90, 90, 90] },
      { path: "b", size: 100_000, changed: [0, 0, 3000] },
      { path: ".", size: 200_000 },
    ])
    await save(service.id, [policy("p", 1, { everyDays: 3, keepSnapshots: 2 })], [choice("/data/a", "p"), choice("/data/b", "p")])

    expect(await pairEstimates(db, service.id)).toStrictEqual([
      { host: "host-a", policy: "p", totalBytes: 100_100 + (100 + 300) * 2, dailyBytes: 190, partial: false },
    ])
  })

  it.each<[string, string | null]>([["another policy", "q"], ["no copy", null]])("takes a directory below with %s off the one above", async (_what, below) => {
    const service = await seedService()
    await scanned(service.id, [{ path: "a", size: 3000, changed: [200, 0, 0] }, { path: ".", size: 10_000, changed: [500, 0, 0] }])
    await save(service.id, [policy("p", 1), policy("q", 2, { keepSnapshots: 10 })], [choice("/data", "p"), choice("/data/a", below)])

    expect(await pairEstimates(db, service.id)).toStrictEqual([
      { host: "host-a", policy: "p", totalBytes: 7000 + 300 * 2, dailyBytes: 300, partial: false },
      ...(below === null ? [] : [{ host: "host-a", policy: "q", totalBytes: 3000 + 200 * 10, dailyBytes: 200, partial: false }]),
    ])
  })

  it("names the host of each policy, with the numbers of that host", async () => {
    const service = await seedService()
    await scanned(service.id, [{ path: ".", size: 100 }])
    await scanned(service.id, [{ path: ".", size: 7000 }], { host: "host-b" })
    await save(service.id, [policy("p", 1), policy("q", 2)], [choice("/data", "p"), choice("/data", "q", "host-b")])

    expect((await pairEstimates(db, service.id)).map((one) => [one.host, one.policy, one.totalBytes])).toStrictEqual([["host-a", "p", 100], ["host-b", "q", 7000]])
  })

  it("is partial for a policy whose scan result was removed, and not for the others", async () => {
    const service = await seedService()
    await scanned(service.id, [{ path: ".", size: 100 }])
    await scanned(service.id, [{ path: ".", size: 7000 }], { host: "host-b" })
    await save(service.id, [policy("p", 1), policy("q", 2)], [choice("/data", "p"), choice("/data", "q", "host-b")])
    const [first] = (await scansForPlan(db, service.id)).filter((one) => one.host === "host-a")

    expect(await deleteScan(db, service.id, first?.id ?? "")).toBe(true)

    expect(await pairEstimates(db, service.id)).toStrictEqual([
      { host: "host-a", policy: "p", totalBytes: 0, dailyBytes: 0, partial: true },
      { host: "host-b", policy: "q", totalBytes: 7000, dailyBytes: 0, partial: false },
    ])
  })

  it("is partial when a newer scan result does not have a directory of the policy, and counts the others", async () => {
    const service = await seedService()
    await scanned(service.id, [{ path: "a", size: 10 }, { path: "b", size: 20 }, { path: ".", size: 30 }])
    await save(service.id, [policy("p", 1)], [choice("/data/a", "p"), choice("/data/b", "p")])

    await scanned(service.id, [{ path: "b", size: 25 }, { path: ".", size: 25 }], { at: "2026-12-25T00:00:00Z" })

    expect(await pairEstimates(db, service.id)).toStrictEqual([{ host: "host-a", policy: "p", totalBytes: 25, dailyBytes: 0, partial: true }])
  })

  it("does not use a scan result that a newer scan of a directory under it sets aside", async () => {
    const service = await seedService()
    await scanned(service.id, [{ path: "a", size: 500 }, { path: "b", size: 900 }, { path: ".", size: 1400 }], { at: "2026-12-20T00:00:00Z" })
    await save(service.id, [policy("p", 1), policy("q", 2)], [choice("/data/a", "p"), choice("/data/b", "q")])

    await scanned(service.id, [{ path: ".", size: 70 }], { root: "/data/a", at: "2026-12-21T00:00:00Z" })

    expect(await pairEstimates(db, service.id)).toStrictEqual([
      { host: "host-a", policy: "p", totalBytes: 70, dailyBytes: 0, partial: false },
      { host: "host-a", policy: "q", totalBytes: 0, dailyBytes: 0, partial: true },
    ])
  })

  it("does not use an older scan result under a newer and wider one", async () => {
    const service = await seedService()
    await scanned(service.id, [{ path: ".", size: 70 }], { root: "/data/a", at: "2026-12-20T00:00:00Z" })
    await save(service.id, [policy("p", 1)], [choice("/data/a", "p")])

    await scanned(service.id, [{ path: "a", size: 500 }, { path: ".", size: 1400 }], { at: "2026-12-21T00:00:00Z" })

    expect(await pairEstimates(db, service.id)).toStrictEqual([{ host: "host-a", policy: "p", totalBytes: 500, dailyBytes: 0, partial: false }])
  })

  it("does not use the plan or the scan results of another service", async () => {
    const mine = await seedService("mine")
    const other = await seedService("other")
    await scanned(mine.id, [{ path: ".", size: 100 }])
    await scanned(other.id, [{ path: ".", size: 9000 }], { at: "2026-12-25T00:00:00Z" })
    await save(mine.id, [policy("p", 1)], [choice("/data", "p")])

    expect((await pairEstimates(db, mine.id)).map((one) => one.totalBytes)).toStrictEqual([100])
    expect(await pairEstimates(db, other.id)).toStrictEqual([])
  })
})
