import { sql } from "drizzle-orm"
import { bigint, index, integer, pgTable, primaryKey, text, uniqueIndex, uuid } from "drizzle-orm/pg-core"

import { createdAt, instant, primaryId } from "./common"
import { service } from "./service"

/**
 * One scan result: the first line of what `zuke scan` sent.
 *
 * **One row for a service, a host and a scanned directory**: a newer result
 * replaces the older one in one transaction. The unique index is on a hash of
 * the directory because a path can be longer than an index entry may be.
 */
export const scan = pgTable("scan", {
  id: primaryId(),
  serviceId: uuid().notNull().references(() => service.id, { onDelete: "cascade" }),
  host: text().notNull(),
  /** The absolute path of the scanned directory on the host. */
  root: text().notNull(),
  scannedAt: instant().notNull(),
  /** The `--depth` of the scan. Null when the result has the directories of every depth. */
  depth: integer(),
  zukeVersion: text().notNull(),
  /** The number of rows of `scan_directory`. */
  directories: integer().notNull(),
  /**
   * The SHA-256 of the body as it arrived, in hex. `zuke scan` sends the same
   * bytes again when it got no response, and two scans of one second have the
   * same `scannedAt`: this is what tells the one from the other.
   */
  bodySha256: text("body_sha256").notNull(),
  receivedAt: createdAt(),
}, (t) => [
  uniqueIndex("scan_service_host_root").on(t.serviceId, t.host, sql`md5(${t.root})`),
])

/**
 * One directory of a scan result: one line after the first.
 *
 * The numbers are those of the line. They include everything under the
 * directory, so nobody adds the rows of the directories below.
 */
export const scanDirectory = pgTable("scan_directory", {
  scanId: uuid().notNull().references(() => scan.id, { onDelete: "cascade" }),
  /** The number of the line in the result, from 1. */
  seq: integer().notNull(),
  /** Relative to the scanned directory, which is `.` itself. */
  path: text().notNull(),
  /**
   * The path of the directory above. Null for the scanned directory. Kept so
   * that the screen reads only the rows directly under the directory that the
   * owner opened.
   */
  parent: text(),
  files: bigint({ mode: "number" }).notNull(),
  size: bigint({ mode: "number" }).notNull(),
  changed1d: bigint("changed_1d", { mode: "number" }).notNull(),
  changed7d: bigint("changed_7d", { mode: "number" }).notNull(),
  changed30d: bigint("changed_30d", { mode: "number" }).notNull(),
  unreadable: bigint({ mode: "number" }).notNull().default(0),
  /**
   * The files under the directory that are smaller than 128 KiB: how many
   * there are, and their sizes together. Null in a line that did not count
   * them, which is not a line with none.
   */
  smallFiles: bigint({ mode: "number" }),
  smallBytes: bigint({ mode: "number" }),
}, (t) => [
  primaryKey({ columns: [t.scanId, t.seq] }),
  // On a hash, because a path can be longer than an index entry may be.
  index("scan_directory_parent").on(t.scanId, sql`md5(${t.parent})`),
])
