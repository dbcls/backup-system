import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { Refused } from "./errors"
import { parentOf, parseScanDirectory, parseScanHeader } from "./scan-lines"

const HEADER = { zuke_scan: 1, zuke_version: "1.2.3", host: "host-a", root: "/path/to/data", scanned_at: "2026-12-24T03:15:00Z" }
const DIRECTORY = { path: "uploads/public", files: 10926, size: 2560000000000, changed: { "1d": 1, "7d": 7, "30d": 30 } }

function refusalOf(read: () => unknown): { status: number, message: string } {
  try {
    read()
  } catch (error) {
    if (error instanceof Refused) return { status: error.status, message: error.message }
    throw error
  }
  throw new Error("the line was read without a refusal")
}

describe("parseScanHeader", () => {
  it("reads the first line of a result", () => {
    expect(parseScanHeader(JSON.stringify(HEADER))).toStrictEqual({
      zukeVersion: "1.2.3",
      host: "host-a",
      root: "/path/to/data",
      scannedAt: new Date("2026-12-24T03:15:00Z"),
      depth: null,
    })
  })

  it("reads the depth and a time with an offset, and drops a field it does not know", () => {
    const header = parseScanHeader(JSON.stringify({ ...HEADER, depth: 0, scanned_at: "2026-12-24T12:15:00+09:00", later: true }))

    expect(header.depth).toBe(0)
    expect(header.scannedAt).toStrictEqual(new Date("2026-12-24T03:15:00Z"))
    expect(header).not.toHaveProperty("later")
  })

  it.each([
    ["another version of the format", { zuke_scan: 2 }],
    ["no version of the format", { zuke_scan: undefined }],
    ["an empty host", { host: "" }],
    ["a host with a NUL", { host: "a\u0000b" }],
    ["a host of 256 characters", { host: "h".repeat(256) }],
    ["a relative root", { root: "path/to/data" }],
    ["an empty root", { root: "" }],
    ["a root with a NUL", { root: "/a\u0000b" }],
    ["a root longer than a path can be", { root: "/" + "a".repeat(4096) }],
    ["a time without a zone", { scanned_at: "2026-12-24T03:15:00" }],
    ["a time that is no time", { scanned_at: "yesterday" }],
    ["a time that the database cannot store", { scanned_at: "9999-12-31T23:59:59-23:59" }],
    ["a host with half of a surrogate pair", { host: "a\ud800" }],
    ["a root with half of a surrogate pair", { root: "/a\udc00" }],
    ["a negative depth", { depth: -1 }],
    ["a depth with a fraction", { depth: 1.5 }],
    ["an empty version of zuke", { zuke_version: "" }],
  ])("refuses %s with 400 and names line 1", (_what, change) => {
    const refusal = refusalOf(() => parseScanHeader(JSON.stringify({ ...HEADER, ...change })))

    expect(refusal.status).toBe(400)
    expect(refusal.message).toMatch(/^line 1 of the scan result: /)
  })

  it.each(["", "{", "[1]", "null", "\"text\"", "1"])("refuses the line %j", (line) => {
    expect(refusalOf(() => parseScanHeader(line)).status).toBe(400)
  })
})

describe("parseScanDirectory", () => {
  it("reads the line of a directory", () => {
    expect(parseScanDirectory(JSON.stringify(DIRECTORY), 2)).toStrictEqual({
      path: "uploads/public",
      parent: "uploads",
      files: 10926,
      size: 2560000000000,
      changed1d: 1,
      changed7d: 7,
      changed30d: 30,
      unreadable: 0,
      smallFiles: null,
      smallBytes: null,
    })
  })

  it("reads the count of what could not be read", () => {
    expect(parseScanDirectory(JSON.stringify({ ...DIRECTORY, unreadable: 3 }), 2).unreadable).toBe(3)
  })

  it.each([
    [".", null],
    ["a", "."],
    ["a/b", "a"],
    ["a b/c%d", "a b"],
    ["データ/上", "データ"],
    ["...", "."],
    [".hidden/..data", ".hidden"],
    ["a\nb/c", "a\nb"],
    ["a\\b", "."],
  ])("accepts the path %j", (path, parent) => {
    expect(parseScanDirectory(JSON.stringify({ ...DIRECTORY, path }), 2).parent).toBe(parent)
  })

  it.each(["", "/", "/a", "a/", "a//b", "./a", "a/.", "a/./b", "..", "../a", "a/..", "a/../b", "a\u0000b", "a\ud800", "a".repeat(4097)])(
    "refuses the path %j",
    (path) => {
      expect(refusalOf(() => parseScanDirectory(JSON.stringify({ ...DIRECTORY, path }), 2)).status).toBe(400)
    },
  )

  it("accepts a path of exactly the longest length, counted in bytes", () => {
    const path = "あ".repeat(1365) + "a"
    expect(Buffer.byteLength(path)).toBe(4096)
    expect(parseScanDirectory(JSON.stringify({ ...DIRECTORY, path }), 2).path).toBe(path)
    expect(refusalOf(() => parseScanDirectory(JSON.stringify({ ...DIRECTORY, path: path + "a" }), 2)).status).toBe(400)
  })

  it.each([
    ["a negative number of files", { files: -1 }],
    ["a fraction of a file", { files: 1.5 }],
    ["a size that is text", { size: "10" }],
    ["a size beyond what a number holds exactly", { size: 2 ** 53 }],
    ["no size", { size: undefined }],
    ["no changed sizes", { changed: undefined }],
    ["changed sizes without the 7 days", { changed: { "1d": 1, "30d": 30 } }],
    ["a negative changed size", { changed: { "1d": -1, "7d": 7, "30d": 30 } }],
    ["a negative count of what could not be read", { unreadable: -1 }],
    ["no path", { path: undefined }],
  ])("refuses %s and names the line", (_what, change) => {
    const refusal = refusalOf(() => parseScanDirectory(JSON.stringify({ ...DIRECTORY, ...change }), 17))

    expect(refusal.status).toBe(400)
    expect(refusal.message).toMatch(/^line 17 of the scan result: /)
  })

  it("accepts the largest size that a number holds exactly", () => {
    expect(parseScanDirectory(JSON.stringify({ ...DIRECTORY, size: Number.MAX_SAFE_INTEGER }), 2).size).toBe(Number.MAX_SAFE_INTEGER)
  })

  it("never returns a path that leaves the scanned directory", () => {
    fc.assert(fc.property(fc.string({ unit: "binary", maxLength: 30 }), (path) => {
      let accepted: string
      try {
        accepted = parseScanDirectory(JSON.stringify({ ...DIRECTORY, path }), 2).path
      } catch (error) {
        expect(error).toBeInstanceOf(Refused)
        return
      }
      expect(accepted).toBe(path)
      expect(accepted.startsWith("/")).toBe(false)
      expect(accepted.split("/")).not.toContain("..")
      expect(accepted.split("/")).not.toContain("")
      expect(accepted).not.toContain("\u0000")
    }))
  })
})

describe("the small files of a line", () => {
  const read = (small: unknown) => parseScanDirectory(JSON.stringify({ ...DIRECTORY, files: 10, size: 1000, small }), 2)

  it("is null when the line has no small, which is not 0", () => {
    expect(read(undefined)).toMatchObject({ smallFiles: null, smallBytes: null })
  })

  it.each([
    [{ files: 0, size: 0 }],
    [{ files: 10, size: 1000 }],
  ])("reads %j", (small) => {
    expect(read(small)).toMatchObject({ smallFiles: small.files, smallBytes: small.size })
  })

  it.each([
    ["more files than the line has", { files: 11, size: 0 }],
    ["more bytes than the line has", { files: 0, size: 1001 }],
    ["files below zero", { files: -1, size: 0 }],
    ["bytes below zero", { files: 0, size: -1 }],
    ["a fraction of a file", { files: 1.5, size: 0 }],
    ["a fraction of a byte", { files: 1, size: 0.5 }],
    ["no size", { files: 1 }],
    ["no files", { size: 1 }],
    ["null", null],
  ])("is refused with %s", (_what, small) => {
    expect(refusalOf(() => read(small))).toMatchObject({ status: 400, message: expect.stringContaining("small") as string })
  })
})

describe("parentOf", () => {
  /** A name of a directory: anything but a separator. */
  const name = fc.string({ unit: "binary", minLength: 1, maxLength: 8 }).filter((text) => !text.includes("/"))

  it("is the path without its last name", () => {
    fc.assert(fc.property(fc.array(name, { minLength: 1, maxLength: 6 }), (names) => {
      const above = names.slice(0, -1)
      expect(parentOf(names.join("/"))).toBe(above.length === 0 ? "." : above.join("/"))
    }))
  })

  it("is nothing for the scanned directory itself", () => {
    expect(parentOf(".")).toBeNull()
  })
})
