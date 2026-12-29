/**
 * The lines of a scan result (`docs/api.md`): the first line describes the
 * scan, and every line after it is one directory.
 *
 * Everything here is a value that a host sent, so everything is checked before
 * it is stored: a wrong value is refused with a message that names the line.
 */

import { z } from "zod"

import { Refused } from "./errors"
import { count, instant, isStorableText, text } from "./values"

/** The version of the format that the Zuke server reads. */
const SCAN_FORMAT = 1

/** The longest path that Linux gives a file, in bytes. */
const PATH_BYTES = 4096

const header = z.object({
  zuke_scan: z.literal(SCAN_FORMAT),
  zuke_version: text(100),
  host: text(255),
  root: z.string().refine(isAbsolutePath),
  scanned_at: instant,
  depth: z.int().min(0).max(PATH_BYTES).optional(),
})

const directory = z.object({
  path: z.string().refine(isDirectoryPath),
  files: count,
  size: count,
  changed: z.object({ "1d": count, "7d": count, "30d": count }),
  small: z.object({ files: count, size: count }).optional(),
  unreadable: count.optional(),
}).refine(
  // The small files are among the files of the line, so a line that says more
  // of them is wrong, and an estimate made from it would be below zero.
  (line) => line.small === undefined || (line.small.files <= line.files && line.small.size <= line.size),
  { path: ["small"], error: "must not be more than files and size" },
)

export interface ScanHeader {
  zukeVersion: string
  host: string
  root: string
  scannedAt: Date
  depth: number | null
}

export interface ScanDirectoryLine {
  path: string
  parent: string | null
  files: number
  size: number
  changed1d: number
  changed7d: number
  changed30d: number
  unreadable: number
  /** The files smaller than 128 KiB. Null when the line did not count them. */
  smallFiles: number | null
  smallBytes: number | null
}

/** The path of the scanned directory itself in a result. */
export const ROOT_PATH = "."

function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8")
}

/** An absolute path of a host, as `zuke scan` writes the scanned directory. */
function isAbsolutePath(value: string): boolean {
  return value.startsWith("/") && isStorableText(value) && byteLength(value) <= PATH_BYTES
}

/**
 * A path under the scanned directory, as `zuke scan` writes it: `.` for the
 * directory itself, and otherwise names joined with `/`, none of them empty,
 * `.` or `..`. The Zuke server makes the `sources[].path` of a configuration
 * file from these, so a path that could point outside the scanned directory is
 * refused.
 */
function isDirectoryPath(value: string): boolean {
  if (value === ROOT_PATH) return true
  if (value === "" || !isStorableText(value) || byteLength(value) > PATH_BYTES) return false
  return value.split("/").every((name) => name !== "" && name !== "." && name !== "..")
}

/** The path of the directory above `path`: null for the scanned directory, `.` for a directory directly under it. */
export function parentOf(path: string): string | null {
  if (path === ROOT_PATH) return null
  const cut = path.lastIndexOf("/")
  return cut === -1 ? ROOT_PATH : path.slice(0, cut)
}

function parseJson(line: string, lineNumber: number): unknown {
  try {
    return JSON.parse(line) as unknown
  } catch {
    throw new Refused(400, `line ${lineNumber} of the scan result is not JSON`)
  }
}

function refusal(lineNumber: number, error: z.ZodError): Refused {
  const issue = error.issues[0]
  const field = issue === undefined || issue.path.length === 0 ? "the line" : issue.path.join(".")
  return new Refused(400, `line ${lineNumber} of the scan result: ${field}: ${issue?.message ?? "invalid"}`)
}

/** Reads the first line of a scan result. */
export function parseScanHeader(line: string): ScanHeader {
  const parsed = header.safeParse(parseJson(line, 1))
  if (!parsed.success) throw refusal(1, parsed.error)
  const value = parsed.data
  return {
    zukeVersion: value.zuke_version,
    host: value.host,
    root: value.root,
    scannedAt: value.scanned_at,
    depth: value.depth ?? null,
  }
}

/** Reads the line of one directory. `lineNumber` is the number of the line in the result, from 1. */
export function parseScanDirectory(line: string, lineNumber: number): ScanDirectoryLine {
  const parsed = directory.safeParse(parseJson(line, lineNumber))
  if (!parsed.success) throw refusal(lineNumber, parsed.error)
  const value = parsed.data
  return {
    path: value.path,
    parent: parentOf(value.path),
    files: value.files,
    size: value.size,
    changed1d: value.changed["1d"],
    changed7d: value.changed["7d"],
    changed30d: value.changed["30d"],
    unreadable: value.unreadable ?? 0,
    smallFiles: value.small?.files ?? null,
    smallBytes: value.small?.size ?? null,
  }
}
