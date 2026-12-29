/**
 * Storing a scan result.
 *
 * **A result is stored whole or not at all.** The lines are read one at a time
 * and written in batches inside one transaction, which also removes the result
 * that the new one replaces. A result with a wrong line, or one that ends
 * before the line of the scanned directory, is rolled back, and the result
 * that was there stays.
 *
 * **One result for a service, a host and a scanned directory: the one with the
 * newest `scanned_at`.** A result that is older than the stored one is not
 * stored, and neither is the stored result itself when it arrives again:
 * `zuke scan` sends a result again when it got no response, and that must
 * change nothing. The response is the same as for a result that is stored.
 */

import { createHash } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pipeline as pipe, Readable, Transform } from "node:stream"
import { pipeline } from "node:stream/promises"
import type { ReadableStream as NodeReadableStream } from "node:stream/web"
import { createGunzip } from "node:zlib"

import { and, eq, sql } from "drizzle-orm"

import type { Db, Transaction } from "~/db/client.server"
import { scan, scanDirectory } from "~/db/schema"

import { Refused } from "./errors"
import { type LineLimits, linesOf } from "./lines"
import { parseScanDirectory, parseScanHeader, ROOT_PATH, type ScanHeader } from "./scan-lines"

export interface ScanLimits extends LineLimits {
  /** The most lines of directories. */
  directories: number
  /** The most bytes of the body as it arrives, compressed. */
  bodyBytes: number
}

/**
 * The longest line. A path has 4,096 bytes at most, and JSON writes a byte as
 * six characters at most.
 */
const LINE_BYTES = 32 * 1024

/**
 * The limits of one scan result, all from the number of directories.
 *
 * The limit that an owner meets is the number of directories. The two sizes
 * exist so that a body cannot be far larger than a result of that many
 * directories is: 1 KiB a line after decompression and 128 bytes a line before
 * it, where a line of `zuke scan` has about 140 bytes and compresses to about
 * 12.
 */
export function scanLimits(maxDirectories: number): ScanLimits {
  return {
    directories: maxDirectories,
    lineBytes: LINE_BYTES,
    totalBytes: (maxDirectories + 1) * 1024,
    bodyBytes: (maxDirectories + 1) * 128,
  }
}

/**
 * How many scan results the process stores at the same time. Storing one
 * holds a connection of the database for as long as it takes, which is tens
 * of seconds for the largest result, and the pool has ten connections for
 * every request. A result beyond this is refused for now, and `zuke scan`
 * sends it again after the time that the refusal names.
 */
export const SCANS_AT_ONCE = 2

/** The seconds after which `zuke scan` sends a result again that was refused for now. `zuke` waits 60 seconds at most. */
const RETRY_AFTER_SECONDS = 30

let storingNow = 0

const TOO_MANY = "the scan result has more directories than the Zuke server accepts"
const TOO_LARGE = "the scan result is larger than the Zuke server accepts"

/** Rows written in one statement. A row has twelve values, and a statement takes 65,535. */
const BATCH = 1000

export type StoredScan = "stored" | "kept"

/**
 * Stores the scan result that `lines` brings, for the service. `bodySha256`
 * is the hash of the body that the lines came in.
 *
 * Returns `kept` when the stored result is newer than this one or is this one.
 * Two results with the same `scanned_at` and different bodies are two scans of
 * the same second, and the one that arrives later replaces the other.
 *
 * A result that is older than the stored one is read to its end all the same,
 * so that a result with a wrong line is refused whatever is stored.
 */
export async function storeScan(db: Db, serviceId: string, lines: AsyncIterable<string>, bodySha256: string, limits: ScanLimits): Promise<StoredScan> {
  const iterator = lines[Symbol.asyncIterator]()
  try {
    const first = await iterator.next()
    if (first.done === true) throw new Refused(400, "the scan result is empty")
    const header = parseScanHeader(first.value)

    return await db.transaction(async (tx) => {
      // Two results for the same directory at the same moment go one after the
      // other, so that both see the result that the other stored.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`scan ${serviceId} ${header.host} ${header.root}`}, 0))`)
      const [stored] = await tx
        .select({ id: scan.id, scannedAt: scan.scannedAt, bodySha256: scan.bodySha256 })
        .from(scan)
        .where(and(
          eq(scan.serviceId, serviceId),
          eq(scan.host, header.host),
          // The index is on the hash; the path itself rules out a collision.
          sql`md5(${scan.root}) = md5(${header.root})`,
          eq(scan.root, header.root),
        ))
      const age = stored === undefined ? -1 : stored.scannedAt.getTime() - header.scannedAt.getTime()
      // The stored result itself, sent again: it was read to its end when it was stored.
      if (stored !== undefined && age === 0 && stored.bodySha256 === bodySha256) return "kept"
      // An older result is read and checked, and nothing of it is written.
      const scanId = age > 0 ? null : await replaceScan(tx, stored?.id, serviceId, header, bodySha256)

      let directories = 0
      let ended = false
      let batch: (typeof scanDirectory.$inferInsert)[] = []
      for (;;) {
        const next = await iterator.next()
        if (next.done === true) break
        // The line of the scanned directory is the last one. A line after it
        // means that two results were joined or that the order is wrong.
        if (ended) throw new Refused(400, "the scan result has a line after the line of the scanned directory")
        directories++
        if (directories > limits.directories) throw new Refused(413, TOO_MANY)
        // The first line of the result is line 1, so the first directory is line 2.
        const line = parseScanDirectory(next.value, directories + 1)
        if (line.path === ROOT_PATH) ended = true
        if (scanId === null) continue
        batch.push({ scanId, seq: directories, ...line })
        if (batch.length >= BATCH) {
          await tx.insert(scanDirectory).values(batch)
          batch = []
        }
      }
      // `zuke scan` writes the scanned directory last, so a result without
      // that line at its end was cut off on the way.
      if (!ended) throw new Refused(400, "the scan result does not end with the line of the scanned directory")
      if (scanId === null) return "kept"
      if (batch.length > 0) await tx.insert(scanDirectory).values(batch)
      await tx.update(scan).set({ directories }).where(eq(scan.id, scanId))
      return "stored"
    })
  } finally {
    // Ends the stream when storing stopped before the last line.
    await iterator.return?.(undefined)
  }
}

/** Removes the stored result, when there is one, and makes the row of the new one. Returns the id of the new row. */
async function replaceScan(tx: Transaction, storedId: string | undefined, serviceId: string, header: ScanHeader, bodySha256: string): Promise<string> {
  if (storedId !== undefined) await tx.delete(scan).where(eq(scan.id, storedId))
  const [created] = await tx
    .insert(scan)
    .values({
      serviceId,
      host: header.host,
      root: header.root,
      scannedAt: header.scannedAt,
      depth: header.depth,
      zukeVersion: header.zukeVersion,
      directories: 0,
      bodySha256,
    })
    .returning({ id: scan.id })
  if (created === undefined) throw new Error("the scan row was not created")
  return created.id
}

/**
 * Passes the bytes on, hashes them, and refuses the stream once they are more
 * than `limit`. `sha256` gives the hash after the last byte passed.
 */
function measured(limit: number): { stream: Transform, sha256: () => string } {
  let total = 0
  const hash = createHash("sha256")
  const stream = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      total += chunk.length
      if (total > limit) {
        callback(new Refused(413, TOO_LARGE))
        return
      }
      hash.update(chunk)
      callback(null, chunk)
    },
  })
  return { stream, sha256: () => hash.digest("hex") }
}

const NEWLINE = 0x0a

/**
 * Counts the lines of a compressed file and refuses one with more directories
 * than the limit, or more bytes after decompression.
 *
 * Counting comes before storing: a result that is too large is the refusal
 * that an owner of a large service meets, and without this the Zuke server
 * would write every row up to the limit before it refused.
 */
async function refuseTooLarge(file: string, limits: ScanLimits): Promise<void> {
  const decompressed = pipe(createReadStream(file), createGunzip(), () => undefined)
  let total = 0
  let lines = 0
  let endsWithNewline = true
  for await (const chunk of decompressed as AsyncIterable<Buffer>) {
    total += chunk.length
    if (total > limits.totalBytes) throw new Refused(413, TOO_LARGE)
    for (let at = chunk.indexOf(NEWLINE); at !== -1; at = chunk.indexOf(NEWLINE, at + 1)) lines++
    // The first line is not a directory.
    if (lines - 1 > limits.directories) throw new Refused(413, TOO_MANY)
    if (chunk.length > 0) endsWithNewline = chunk[chunk.length - 1] === NEWLINE
  }
  if (!endsWithNewline) lines++
  if (lines - 1 > limits.directories) throw new Refused(413, TOO_MANY)
}

/** What zlib reports when the bytes are not a complete gzip stream. */
function isZlibError(error: unknown): boolean {
  return error instanceof Error && "code" in error && typeof error.code === "string" && error.code.startsWith("Z_")
}

/**
 * Stores the scan result of a request body: JSON Lines compressed with gzip.
 *
 * **The body is written to a file first and stored from the file.** The
 * transaction then lasts as long as the database takes, whatever the speed of
 * the connection that the body arrives on, and a body that is cut off on the
 * way never opens a transaction.
 */
export async function storeScanBody(db: Db, serviceId: string, body: ReadableStream<Uint8Array>, limits: ScanLimits): Promise<StoredScan> {
  if (storingNow >= SCANS_AT_ONCE) {
    throw new Refused(503, "the Zuke server is storing other scan results now", RETRY_AFTER_SECONDS)
  }
  storingNow++
  try {
    return await spoolAndStore(db, serviceId, body, limits)
  } finally {
    storingNow--
  }
}

async function spoolAndStore(db: Db, serviceId: string, body: ReadableStream<Uint8Array>, limits: ScanLimits): Promise<StoredScan> {
  const directory = await mkdtemp(join(tmpdir(), "zuke-scan-"))
  const file = join(directory, "result.jsonl.gz")
  try {
    const arriving = measured(limits.bodyBytes)
    await pipeline(Readable.fromWeb(body as NodeReadableStream), arriving.stream, createWriteStream(file, { mode: 0o600 }))
    await refuseTooLarge(file, limits)
    // `pipe` closes the file when the reading stops early and passes an error
    // of the file on to whoever reads the decompressed bytes.
    const decompressed = pipe(createReadStream(file), createGunzip(), () => undefined)
    return await storeScan(db, serviceId, linesOf(decompressed, limits), arriving.sha256(), limits)
  } catch (error) {
    if (isZlibError(error)) throw new Refused(400, "the scan result is not a complete gzip stream")
    throw error
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
