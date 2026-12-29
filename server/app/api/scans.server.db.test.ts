import { createHash } from "node:crypto"
import { readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { gzipSync } from "node:zlib"

import { and, asc, eq, sql } from "drizzle-orm"
import fc from "fast-check"
import { beforeEach, describe, expect, it } from "vitest"

import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { seedService } from "~/db/_seed.server"
import { scan, scanDirectory } from "~/db/schema"

import { Refused } from "./errors"
import { parentOf } from "./scan-lines"
import { scanLimits, storeScan, storeScanBody } from "./scans.server"

const LIMITS = scanLimits(1000)

interface Sketch {
  host?: string
  root?: string
  scannedAt?: string
  depth?: number
}

function header(sketch: Sketch = {}): string {
  return JSON.stringify({
    zuke_scan: 1,
    zuke_version: "1.2.3",
    host: sketch.host ?? "host-a",
    root: sketch.root ?? "/path/to/data",
    scanned_at: sketch.scannedAt ?? "2026-12-24T03:15:00Z",
    ...(sketch.depth === undefined ? {} : { depth: sketch.depth }),
  })
}

function directory(path: string, size = 10): string {
  return JSON.stringify({ path, files: 1, size, changed: { "1d": 1, "7d": 2, "30d": 3 } })
}

/** A whole result: the first line, the lines of the directories, and the line of the scanned directory last. */
function result(sketch: Sketch = {}, paths: string[] = ["a/b", "a"], size = 10): string[] {
  return [header(sketch), ...paths.map((path) => directory(path, size)), directory(".", size)]
}

/** The lines as a stream brings them. */
function stream(lines: string[]): AsyncIterable<string> {
  return (async function* () {
    for (const line of lines) yield await Promise.resolve(line)
  })()
}

/** Stores the lines with the hash that a body of exactly these lines has. */
function store(serviceId: string, lines: string[], limits = LIMITS) {
  const sha256 = createHash("sha256").update(lines.join("\n")).digest("hex")
  return storeScan(getDb(), serviceId, stream(lines), sha256, limits)
}

async function refusalOf(storing: Promise<unknown>): Promise<{ status: number, message: string }> {
  try {
    await storing
  } catch (error) {
    if (error instanceof Refused) return { status: error.status, message: error.message }
    throw error
  }
  throw new Error("the result was stored")
}

async function scans(serviceId: string) {
  return getDb().select().from(scan).where(eq(scan.serviceId, serviceId)).orderBy(asc(scan.host), asc(scan.root))
}

async function directoriesOf(scanId: string) {
  return getDb().select().from(scanDirectory).where(eq(scanDirectory.scanId, scanId)).orderBy(asc(scanDirectory.seq))
}

/** Every row of both tables, to tell that a refused result left nothing behind and changed nothing. */
async function everything() {
  const db = getDb()
  return {
    scans: await db.select().from(scan).orderBy(asc(scan.id)),
    directories: await db.select().from(scanDirectory).orderBy(asc(scanDirectory.scanId), asc(scanDirectory.seq)),
  }
}

function body(lines: string[]): ReadableStream<Uint8Array> {
  return bytesBody(gzipSync(lines.join("\n") + "\n"))
}

function bytesBody(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      // In two pieces, as a connection brings a body.
      const half = Math.floor(bytes.length / 2)
      controller.enqueue(bytes.subarray(0, half))
      controller.enqueue(bytes.subarray(half))
      controller.close()
    },
  })
}

/** The bytes without the end of the gzip stream, as a connection that broke leaves them. */
function cutOff(bytes: Uint8Array): Uint8Array {
  return bytes.subarray(0, bytes.length - 6)
}

async function workingDirectories(): Promise<string[]> {
  return (await readdir(tmpdir())).filter((name) => name.startsWith("zuke-scan-"))
}

beforeEach(async () => {
  await emptyDatabase()
})

describe("storeScan", () => {
  it("stores the first line as the scan and every other line as a directory, in the order of the lines", async () => {
    const service = await seedService()

    expect(await store(service.id, result({ depth: 2 }))).toBe("stored")

    const [stored, ...others] = await scans(service.id)
    expect(others).toHaveLength(0)
    expect(stored).toMatchObject({
      host: "host-a",
      root: "/path/to/data",
      scannedAt: new Date("2026-12-24T03:15:00Z"),
      depth: 2,
      zukeVersion: "1.2.3",
      directories: 3,
    })
    expect((await directoriesOf(stored?.id ?? "")).map((row) => [row.seq, row.path, row.parent, row.files, row.size, row.changed1d, row.changed7d, row.changed30d, row.unreadable])).toStrictEqual([
      [1, "a/b", "a", 1, 10, 1, 2, 3, 0],
      [2, "a", ".", 1, 10, 1, 2, 3, 0],
      [3, ".", null, 1, 10, 1, 2, 3, 0],
    ])
  })

  it("stores a result that has the scanned directory alone, with no depth", async () => {
    const service = await seedService()

    await store(service.id, result({}, []))

    const [stored] = await scans(service.id)
    expect(stored).toMatchObject({ depth: null, directories: 1 })
  })

  it("replaces the result of the same host and directory with a newer one, rows and all", async () => {
    const service = await seedService()
    await store(service.id, result({ scannedAt: "2026-12-24T03:15:00Z" }, ["old/x", "old"]))

    expect(await store(service.id, result({ scannedAt: "2026-12-24T03:15:01Z" }, ["new"]))).toBe("stored")

    const all = await everything()
    expect(all.scans).toHaveLength(1)
    expect(all.scans[0]?.scannedAt).toStrictEqual(new Date("2026-12-24T03:15:01Z"))
    expect(all.directories.map((row) => row.path)).toStrictEqual(["new", "."])
  })

  it("keeps the stored result when an older one arrives", async () => {
    const service = await seedService()
    await store(service.id, result({ scannedAt: "2026-12-24T03:15:00Z" }, ["kept"]))
    const before = await everything()

    expect(await store(service.id, result({ scannedAt: "2026-12-24T03:14:59Z" }, ["other"]))).toBe("kept")

    expect(await everything()).toStrictEqual(before)
  })

  it.each([
    ["ends before the line of the scanned directory", (lines: string[]) => lines.slice(0, -1)],
    ["has a line that is not JSON", (lines: string[]) => [lines[0] ?? "", "{", ...lines.slice(1)]],
    ["has a path that leaves the scanned directory", (lines: string[]) => [lines[0] ?? "", directory("../etc"), ...lines.slice(1)]],
  ])("refuses an older result that %s, and leaves the stored result as it is", async (_what, broken) => {
    const service = await seedService()
    await store(service.id, result({ scannedAt: "2026-12-24T03:15:00Z" }, ["kept"]))
    const before = await everything()

    const refusal = await refusalOf(store(service.id, broken(result({ scannedAt: "2026-12-23T03:15:00Z" }, ["x/y", "x"]))))

    expect(refusal.status).toBe(400)
    expect(await everything()).toStrictEqual(before)
  })

  it("refuses with 413 an older result of more directories than the limit", async () => {
    const service = await seedService()
    const limits = scanLimits(3)
    await store(service.id, result({ scannedAt: "2026-12-24T03:15:00Z" }, ["kept"]), limits)

    expect((await refusalOf(store(service.id, result({ scannedAt: "2026-12-23T03:15:00Z" }, ["a", "b", "c"]), limits))).status).toBe(413)
  })

  it("changes nothing when the stored result arrives again", async () => {
    const service = await seedService()
    const lines = result({ scannedAt: "2026-12-24T03:15:00Z" }, ["kept"])
    await store(service.id, lines)
    const before = await everything()

    expect(await store(service.id, lines)).toBe("kept")

    expect(await everything()).toStrictEqual(before)
  })

  it("replaces the stored result with another scan of the same second", async () => {
    const service = await seedService()
    await store(service.id, result({ scannedAt: "2026-12-24T03:15:00Z" }, ["a/b", "a"]))

    // The same directory scanned again at once, with `--depth 1`.
    expect(await store(service.id, result({ scannedAt: "2026-12-24T03:15:00Z", depth: 1 }, ["a"]))).toBe("stored")

    const all = await everything()
    expect(all.scans.map((row) => [row.depth, row.directories])).toStrictEqual([[1, 2]])
    expect(all.directories.map((row) => row.path)).toStrictEqual(["a", "."])
  })

  it("keeps a result for each host, each scanned directory and each service", async () => {
    const first = await seedService("first")
    const second = await seedService("second")
    await store(first.id, result({ host: "host-a", root: "/data" }))
    await store(first.id, result({ host: "host-b", root: "/data" }))
    await store(first.id, result({ host: "host-a", root: "/data/sub" }))
    await store(second.id, result({ host: "host-a", root: "/data" }))

    expect((await scans(first.id)).map((row) => [row.host, row.root])).toStrictEqual([
      ["host-a", "/data"],
      ["host-a", "/data/sub"],
      ["host-b", "/data"],
    ])
    expect(await scans(second.id)).toHaveLength(1)
  })

  it("stores a scanned directory whose path is as long as a path can be", async () => {
    const service = await seedService()
    const root = "/" + "a".repeat(4095)

    await store(service.id, result({ root, scannedAt: "2026-12-24T03:15:00Z" }))
    expect(await store(service.id, result({ root, scannedAt: "2026-12-24T03:15:00Z" }))).toBe("kept")

    expect((await scans(service.id)).map((row) => row.root)).toStrictEqual([root])
  })

  it("stores the directories of paths that are as long as a path can be and differ at their end", async () => {
    const service = await seedService()
    const long = "d".repeat(255)
    const paths = [`${long}/${long}/${long}/a`, `${long}/${long}/${long}/b`, `${long}/${long}/${long}`, `${long}/${long}`, long]

    await store(service.id, result({}, paths))

    const [stored] = await scans(service.id)
    expect((await directoriesOf(stored?.id ?? "")).map((row) => row.path)).toStrictEqual([...paths, "."])
  })

  it("refuses no lines at all", async () => {
    const service = await seedService()

    expect(await refusalOf(store(service.id, []))).toStrictEqual({ status: 400, message: "the scan result is empty" })
  })

  it("refuses a result that has the first line alone", async () => {
    const service = await seedService()

    expect((await refusalOf(store(service.id, [header()]))).status).toBe(400)
    expect((await everything()).scans).toHaveLength(0)
  })

  it.each([
    ["ends before the line of the scanned directory", (lines: string[]) => lines.slice(0, -1)],
    ["has a line after the line of the scanned directory", (lines: string[]) => [...lines, directory("late")]],
    ["has the line of the scanned directory twice", (lines: string[]) => [...lines, directory(".")]],
    ["has a line that is not JSON", (lines: string[]) => [lines[0] ?? "", "{", ...lines.slice(1)]],
    ["has a path that leaves the scanned directory", (lines: string[]) => [lines[0] ?? "", directory("../etc"), ...lines.slice(1)]],
    ["has a second first line", (lines: string[]) => [lines[0] ?? "", header(), ...lines.slice(1)]],
  ])("refuses a result that %s, stores none of it, and leaves the stored result as it is", async (_what, broken) => {
    const service = await seedService()
    await store(service.id, result({ scannedAt: "2026-12-24T03:15:00Z" }, ["kept"]))
    const before = await everything()

    const refusal = await refusalOf(store(service.id, broken(result({ scannedAt: "2026-12-25T03:15:00Z" }, ["x/y", "x"]))))

    expect(refusal.status).toBe(400)
    expect(await everything()).toStrictEqual(before)
  })

  it("names the line of the result that is wrong", async () => {
    const service = await seedService()
    const lines = [header(), directory("a"), JSON.stringify({ path: "b", files: -1, size: 1, changed: { "1d": 0, "7d": 0, "30d": 0 } }), directory(".")]

    expect((await refusalOf(store(service.id, lines))).message).toMatch(/^line 3 of the scan result: files: /)
  })

  it("stores a result of exactly as many directories as the limit, and refuses one more with 413", async () => {
    const service = await seedService()
    const limits = scanLimits(4)

    expect(await store(service.id, result({ root: "/fits" }, ["a", "b", "c"]), limits)).toBe("stored")
    const refusal = await refusalOf(store(service.id, result({ root: "/too-many" }, ["a", "b", "c", "d"]), limits))

    expect(refusal).toStrictEqual({ status: 413, message: "the scan result has more directories than the Zuke server accepts" })
    expect((await scans(service.id)).map((row) => row.root)).toStrictEqual(["/fits"])
  })

  it("stores more directories than one statement writes", async () => {
    const service = await seedService()
    const paths = Array.from({ length: 2500 }, (_, index) => `d${index}`)

    await store(service.id, result({}, paths), scanLimits(5000))

    const [stored] = await scans(service.id)
    expect(stored?.directories).toBe(2501)
    const [counted] = await getDb()
      .select({ rows: sql<number>`count(*)::int`, first: sql<number>`min(${scanDirectory.seq})`, last: sql<number>`max(${scanDirectory.seq})` })
      .from(scanDirectory)
      .where(eq(scanDirectory.scanId, stored?.id ?? ""))
    expect(counted).toStrictEqual({ rows: 2501, first: 1, last: 2501 })
  })

  it("ends with the newest of the results that arrive at the same moment", async () => {
    const service = await seedService()
    const seconds = [5, 1, 9, 3, 7, 2, 8]

    const outcomes = await Promise.all(seconds.map((second) =>
      store(service.id, result({ scannedAt: `2026-12-24T03:15:0${second}Z` }, [`at-${second}`]))))

    expect(outcomes.filter((outcome) => outcome === "stored").length).toBeGreaterThanOrEqual(1)
    const all = await everything()
    expect(all.scans).toHaveLength(1)
    expect(all.scans[0]?.scannedAt).toStrictEqual(new Date("2026-12-24T03:15:09Z"))
    expect(all.directories.map((row) => row.path)).toStrictEqual(["at-9", "."])
  })

  it("stops reading the lines when it refuses the result", async () => {
    const service = await seedService()
    let read = 0
    const endless = (async function* () {
      yield await Promise.resolve(header())
      for (;;) {
        read++
        yield await Promise.resolve(directory(`d${read}`))
      }
    })()

    expect((await refusalOf(storeScan(getDb(), service.id, endless, "0".repeat(64), scanLimits(10)))).status).toBe(413)
    expect(read).toBe(11)
  })
})

describe("storeScan, for any tree of directories", () => {
  /** A name of a directory, among few, so that the trees have depth. */
  const name = fc.constantFrom("a", "b", "c", "データ", "x y", "%41", "..data")

  /** The paths of a tree in the order `zuke scan` writes them: a directory after everything under it. */
  function postOrder(paths: Set<string>): string[] {
    const under = (parent: string): string[] =>
      [...paths].filter((path) => parentOf(path) === parent).sort().flatMap((path) => [...under(path), path])
    return under(".")
  }

  it("stores every line, and the rows directly under a directory are found by its path", async () => {
    await fc.assert(fc.asyncProperty(
      fc.array(fc.array(name, { minLength: 1, maxLength: 4 }), { maxLength: 12 }),
      async (branches) => {
        await emptyDatabase()
        const service = await seedService()
        // Every directory above a directory is a directory of the tree too.
        const paths = new Set<string>()
        for (const branch of branches) {
          for (let depth = 1; depth <= branch.length; depth++) paths.add(branch.slice(0, depth).join("/"))
        }
        const ordered = postOrder(paths)

        await store(service.id, result({}, ordered))

        const [stored] = await scans(service.id)
        const rows = await directoriesOf(stored?.id ?? "")
        expect(rows.map((row) => row.path)).toStrictEqual([...ordered, "."])
        for (const parent of [".", ...paths]) {
          const below = await getDb()
            .select({ path: scanDirectory.path })
            .from(scanDirectory)
            .where(and(
              eq(scanDirectory.scanId, stored?.id ?? ""),
              sql`md5(${scanDirectory.parent}) = md5(${parent})`,
              eq(scanDirectory.parent, parent),
            ))
          expect(below.map((row) => row.path).sort()).toStrictEqual([...paths].filter((path) => parentOf(path) === parent).sort())
        }
      },
    ), { numRuns: 30 })
  })
})

describe("storeScanBody", () => {
  it("stores a gzip body and leaves no working file", async () => {
    const service = await seedService()
    const before = await workingDirectories()

    expect(await storeScanBody(getDb(), service.id, body(result()), LIMITS)).toBe("stored")

    expect((await scans(service.id))[0]?.directories).toBe(3)
    expect(await workingDirectories()).toStrictEqual(before)
  })

  it("stores a body whose last line has no newline", async () => {
    const service = await seedService()

    await storeScanBody(getDb(), service.id, bytesBody(gzipSync(result().join("\n"))), LIMITS)

    expect((await scans(service.id))[0]?.directories).toBe(3)
  })

  it.each([
    ["is not gzip", () => new TextEncoder().encode(result().join("\n") + "\n")],
    ["is a gzip stream that is cut off", () => cutOff(gzipSync(result().join("\n") + "\n"))],
    ["is empty", () => new Uint8Array()],
    ["is gzip of nothing", () => gzipSync("")],
    ["is gzip of bytes that are not UTF-8", () => gzipSync(Buffer.concat([Buffer.from(header() + "\n"), Buffer.from([0xff, 0xfe, 0x0a])]))],
  ])("refuses a body that %s with 400, stores nothing, and leaves no working file", async (_what, bytes) => {
    const service = await seedService()
    const before = await workingDirectories()

    expect((await refusalOf(storeScanBody(getDb(), service.id, bytesBody(bytes()), LIMITS))).status).toBe(400)

    expect(await everything()).toStrictEqual({ scans: [], directories: [] })
    expect(await workingDirectories()).toStrictEqual(before)
  })

  it("refuses with 413 a body that is larger than the limit before decompression, and leaves no working file", async () => {
    const service = await seedService()
    const before = await workingDirectories()
    const limits = { ...LIMITS, bodyBytes: 40 }

    expect((await refusalOf(storeScanBody(getDb(), service.id, body(result()), limits))).status).toBe(413)

    expect(await workingDirectories()).toStrictEqual(before)
  })

  it("refuses with 413 a small body that decompresses to more than the limit", async () => {
    const service = await seedService()
    const lines = [header(), ...Array.from({ length: 200 }, (_, index) => directory(`d${index}`)), directory(".")]
    const limits = { ...scanLimits(1000), totalBytes: 2000 }

    expect((await refusalOf(storeScanBody(getDb(), service.id, body(lines), limits))).status).toBe(413)
    expect((await everything()).scans).toHaveLength(0)
  })

  it("stores a body of exactly as many directories as the limit, with or without a newline at its end", async () => {
    const service = await seedService()
    const limits = scanLimits(3)

    expect(await storeScanBody(getDb(), service.id, body(result({ root: "/with" }, ["a", "b"])), limits)).toBe("stored")
    expect(await storeScanBody(getDb(), service.id, bytesBody(gzipSync(result({ root: "/without" }, ["a", "b"]).join("\n"))), limits)).toBe("stored")

    expect((await scans(service.id)).map((row) => [row.root, row.directories])).toStrictEqual([["/with", 3], ["/without", 3]])
  })

  it.each([
    ["with a newline at its end", (lines: string[]) => lines.join("\n") + "\n"],
    ["without a newline at its end", (lines: string[]) => lines.join("\n")],
  ])("refuses with 413 a body of one directory more than the limit, %s", async (_what, text) => {
    const service = await seedService()

    const refusal = await refusalOf(storeScanBody(getDb(), service.id, bytesBody(gzipSync(text(result({}, ["a", "b", "c"])))), scanLimits(3)))

    expect(refusal).toStrictEqual({ status: 413, message: "the scan result has more directories than the Zuke server accepts" })
    expect(await everything()).toStrictEqual({ scans: [], directories: [] })
  })

  it("refuses with 400 a line that is longer than a line can be", async () => {
    const service = await seedService()
    const lines = [header(), JSON.stringify({ path: "a", files: 1, size: 1, changed: { "1d": 0, "7d": 0, "30d": 0 }, padding: "x".repeat(40_000) }), directory(".")]

    expect((await refusalOf(storeScanBody(getDb(), service.id, body(lines), LIMITS))).status).toBe(400)
  })
})

describe("the small files of a directory", () => {
  it("are stored as the line has them, and as null when the line has none", async () => {
    const service = await seedService()
    const counted = (path: string, files: number, size: number) =>
      JSON.stringify({ path, files: 3, size: 30, changed: { "1d": 0, "7d": 0, "30d": 0 }, small: { files, size } })

    await store(service.id, [header(), counted("a", 2, 20), counted("b", 0, 0), directory(".")])

    const [stored] = await scans(service.id)
    expect((await directoriesOf(stored?.id ?? "")).map((row) => [row.path, row.smallFiles, row.smallBytes]))
      .toStrictEqual([["a", 2, 20], ["b", 0, 0], [".", null, null]])
  })

  it("refuses a result with a line that has more small files than files, and stores nothing", async () => {
    const service = await seedService()
    const wrong = JSON.stringify({ path: "a", files: 1, size: 1, changed: { "1d": 0, "7d": 0, "30d": 0 }, small: { files: 2, size: 0 } })

    expect((await refusalOf(store(service.id, [header(), wrong, directory(".")]))).status).toBe(400)

    expect(await everything()).toStrictEqual({ scans: [], directories: [] })
  })
})

describe("scanLimits", () => {
  it("allows the sizes that zuke scan writes for the number of directories, with room", () => {
    // 127,549 directories were 1,541,669 bytes compressed and 17,759,096 bytes as lines.
    const limits = scanLimits(127_549)

    expect(limits.directories).toBe(127_549)
    expect(limits.bodyBytes).toBeGreaterThan(1_541_669 * 5)
    expect(limits.totalBytes).toBeGreaterThan(17_759_096 * 5)
  })

  it("allows the first line of a result that has one directory", () => {
    expect(scanLimits(1).totalBytes).toBeGreaterThanOrEqual(2048)
  })
})
