import { createHash } from "node:crypto"

import { beforeEach, describe, expect, it } from "vitest"

import { scanLimits, storeScan } from "~/api/scans.server"
import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { seedService } from "~/db/_seed.server"

import { scansOf } from "./services.server"

/** What the screens of a service read of the scan results that the hosts sent. */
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
