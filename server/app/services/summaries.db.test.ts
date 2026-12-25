import { createHash } from "node:crypto"

import { beforeEach, describe, expect, it } from "vitest"

import { parseRunReport } from "~/api/run-report"
import { storeRun } from "~/api/runs.server"
import { scanLimits, storeScan } from "~/api/scans.server"
import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { seedService } from "~/db/_seed.server"

import { directoriesUnder, recentRuns, scansOf } from "./services.server"

/** What the pages of a service read of the scan results and the runs that the hosts sent. */
const db = getDb()

interface Line {
  path: string
  files?: number
  size?: number
  unreadable?: number
}

async function storeResult(serviceId: string, sketch: { host?: string, root?: string, depth?: number }, lines: Line[]): Promise<void> {
  const text = [
    JSON.stringify({
      zuke_scan: 1,
      zuke_version: "1.2.3",
      host: sketch.host ?? "host-a",
      root: sketch.root ?? "/path/to/data",
      scanned_at: "2026-12-24T03:15:00Z",
      ...(sketch.depth === undefined ? {} : { depth: sketch.depth }),
    }),
    ...lines.map((line) => JSON.stringify({
      path: line.path,
      files: line.files ?? 1,
      size: line.size ?? 10,
      changed: { "1d": 1, "7d": 2, "30d": 3 },
      ...(line.unreadable === undefined ? {} : { unreadable: line.unreadable }),
    })),
  ]
  const source = (async function* () {
    for (const line of text) yield await Promise.resolve(line)
  })()
  await storeScan(db, serviceId, source, createHash("sha256").update(text.join("\n")).digest("hex"), scanLimits(1000))
}

async function storeStart(serviceId: string, index: number, sketch: { host?: string, policy?: string } = {}): Promise<string> {
  const id = `00000000-0000-4000-8000-${index.toString().padStart(12, "0")}`
  const parsed = parseRunReport({
    zuke_version: "1.2.3",
    host: sketch.host ?? "host-a",
    policy: sketch.policy ?? "daily",
    status: "running",
    started_at: new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString(),
    config: { service: { id: serviceId }, policies: [{ name: sketch.policy ?? "daily", destination: { name: "object-storage" } }] },
  })
  if (!parsed.ok) throw new Error(parsed.message)
  await storeRun(db, serviceId, id, parsed.report)
  return id
}

beforeEach(async () => {
  await emptyDatabase()
})

describe("scansOf", () => {
  it("returns each scan result with the numbers of the scanned directory as a whole", async () => {
    const service = await seedService()
    await storeResult(service.id, { host: "host-b", root: "/b", depth: 1 }, [{ path: "x", size: 7 }, { path: ".", files: 40, size: 4000, unreadable: 2 }])
    await storeResult(service.id, { host: "host-a", root: "/z" }, [{ path: ".", files: 1, size: 1 }])
    await storeResult(service.id, { host: "host-a", root: "/a" }, [{ path: "x/y" }, { path: "x" }, { path: ".", files: 9, size: 900 }])

    const scans = await scansOf(db, service.id)

    expect(scans.map((one) => [one.host, one.root, one.depth, one.directories, one.files, one.size, one.unreadable])).toStrictEqual([
      ["host-a", "/a", null, 3, 9, 900, 0],
      ["host-a", "/z", null, 1, 1, 1, 0],
      ["host-b", "/b", 1, 2, 40, 4000, 2],
    ])
    expect(scans[0]?.scannedAt).toStrictEqual(new Date("2026-12-24T03:15:00Z"))
  })

  it("returns nothing for a service with no scan result, and nothing of another service", async () => {
    const mine = await seedService("mine")
    const theirs = await seedService("theirs")
    await storeResult(theirs.id, {}, [{ path: "." }])

    expect(await scansOf(db, mine.id)).toStrictEqual([])
  })
})

describe("directoriesUnder", () => {
  it("returns the directories directly under a directory, largest first and then by name", async () => {
    const service = await seedService()
    await storeResult(service.id, {}, [
      { path: "small", size: 1 },
      { path: "large/inner/deep", size: 5 },
      { path: "large/inner", size: 50 },
      { path: "large/other", size: 60 },
      { path: "large", size: 500 },
      { path: "b-same", size: 20 },
      { path: "a-same", size: 20 },
      { path: ".", size: 541 },
    ])
    const [stored] = await scansOf(db, service.id)
    const id = stored?.id ?? ""

    expect((await directoriesUnder(db, id, ".", 100)).directories.map((one) => [one.path, one.size])).toStrictEqual([["large", 500], ["a-same", 20], ["b-same", 20], ["small", 1]])
    expect((await directoriesUnder(db, id, "large", 100)).directories.map((one) => one.path)).toStrictEqual(["large/other", "large/inner"])
    expect((await directoriesUnder(db, id, "large/inner", 100)).directories.map((one) => one.path)).toStrictEqual(["large/inner/deep"])
    expect(await directoriesUnder(db, id, "large/inner/deep", 100)).toStrictEqual({ directories: [], total: 0 })
    expect(await directoriesUnder(db, id, "no-such", 100)).toStrictEqual({ directories: [], total: 0 })
  })

  it("does not take a directory for one under another whose name it starts with", async () => {
    const service = await seedService()
    await storeResult(service.id, {}, [{ path: "data/x" }, { path: "data" }, { path: "data-old/y" }, { path: "data-old" }, { path: "." }])
    const [stored] = await scansOf(db, service.id)

    expect((await directoriesUnder(db, stored?.id ?? "", "data", 100)).directories.map((one) => one.path)).toStrictEqual(["data/x"])
  })

  it("returns the numbers of the line", async () => {
    const service = await seedService()
    await storeResult(service.id, {}, [{ path: "a", files: 3, size: 30, unreadable: 1 }, { path: "." }])
    const [stored] = await scansOf(db, service.id)

    expect(await directoriesUnder(db, stored?.id ?? "", ".", 100)).toStrictEqual({
      directories: [{ path: "a", files: 3, size: 30, changed1d: 1, changed7d: 2, changed30d: 3, unreadable: 1 }],
      total: 1,
    })
  })

  it("returns the largest directories up to the limit, and counts them all", async () => {
    const service = await seedService()
    await storeResult(service.id, {}, [...Array.from({ length: 7 }, (_, index) => ({ path: `d${index}`, size: index })), { path: "." }])
    const [stored] = await scansOf(db, service.id)
    const id = stored?.id ?? ""

    expect(await directoriesUnder(db, id, ".", 3)).toMatchObject({ directories: [{ path: "d6" }, { path: "d5" }, { path: "d4" }], total: 7 })
    expect((await directoriesUnder(db, id, ".", 7)).total).toBe(7)
    expect((await directoriesUnder(db, id, ".", 8))).toMatchObject({ total: 7 })
    expect((await directoriesUnder(db, id, ".", 8)).directories).toHaveLength(7)
  })

  it("keeps the directories of two scan results apart", async () => {
    const service = await seedService()
    await storeResult(service.id, { root: "/first" }, [{ path: "only-in-first" }, { path: "." }])
    await storeResult(service.id, { root: "/second" }, [{ path: "only-in-second" }, { path: "." }])
    const [first, second] = await scansOf(db, service.id)

    expect((await directoriesUnder(db, first?.id ?? "", ".", 100)).directories.map((one) => one.path)).toStrictEqual(["only-in-first"])
    expect((await directoriesUnder(db, second?.id ?? "", ".", 100)).directories.map((one) => one.path)).toStrictEqual(["only-in-second"])
  })
})

describe("recentRuns", () => {
  it("returns the newest runs first, as many as asked for", async () => {
    const service = await seedService()
    const ids: string[] = []
    for (const index of [3, 1, 5, 2, 4]) ids[index] = await storeStart(service.id, index)

    const runs = await recentRuns(db, service.id, 3)

    expect(runs.map((one) => one.id)).toStrictEqual([ids[5], ids[4], ids[3]])
    expect(runs[0]).toMatchObject({ host: "host-a", policy: "daily", status: "running", destination: "object-storage", finishedAt: null, sentBytes: null })
  })

  it("returns every run when there are fewer than asked for, and none of another service", async () => {
    const mine = await seedService("mine")
    const theirs = await seedService("theirs")
    const id = await storeStart(mine.id, 1)
    await storeStart(theirs.id, 2)

    expect((await recentRuns(db, mine.id, 20)).map((one) => one.id)).toStrictEqual([id])
  })
})
