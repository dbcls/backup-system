import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { cleanPath, overlaps } from "./paths"
import { type ScanPlace, setAside } from "./scans"

const root = fc.tuple(fc.array(fc.constantFrom("a", "ab", "b"), { maxLength: 3 }), fc.constantFrom("", "/"))
  .map(([names, end]) => names.length === 0 ? "/" : `/${names.join("/")}${end}`)

/** Few times, so that two scans of the same moment come up. */
const scans = fc.array(fc.record({ host: fc.constantFrom("h1", "h2"), root, time: fc.nat(5) }), { maxLength: 10 })
  .map((all) => all.map((one, i): ScanPlace => ({ id: `s${i}`, host: one.host, root: one.root, scannedAt: new Date(one.time * 1000) })))

const meet = (a: ScanPlace, b: ScanPlace): boolean => a.host === b.host && overlaps(cleanPath(a.root), cleanPath(b.root))

function scan(id: string, at: string, time: number, host = "h1"): ScanPlace {
  return { id, host, root: at, scannedAt: new Date(time) }
}

function byId(all: ScanPlace[], id: string): ScanPlace {
  const found = all.find((one) => one.id === id)
  if (found === undefined) throw new Error(`no scan ${id}`)
  return found
}

const sorted = (aside: Map<string, string>): [string, string][] => [...aside].sort()

describe("setAside", () => {
  it("leaves no two results in use that overlap", () => {
    fc.assert(fc.property(scans, (all) => {
      const aside = setAside(all)
      const used = all.filter((one) => !aside.has(one.id))

      for (const a of used) expect(used.filter((b) => meet(a, b))).toStrictEqual([a])
    }))
  })

  it("sets a result aside only for a result in use that overlaps it and is not older", () => {
    fc.assert(fc.property(scans, (all) => {
      const aside = setAside(all)

      for (const [old, newer] of aside) {
        const a = byId(all, old)
        const b = byId(all, newer)
        expect(aside.has(newer)).toBe(false)
        expect(meet(a, b)).toBe(true)
        expect(b.scannedAt.getTime()).toBeGreaterThanOrEqual(a.scannedAt.getTime())
      }
    }))
  })

  it("gives the same answer for any order of the input, and does not change the input", () => {
    const shuffled = scans.chain((all) => fc.tuple(fc.constant(all), fc.shuffledSubarray(all, { minLength: all.length })))

    fc.assert(fc.property(shuffled, ([all, other]) => {
      const before = [...other]

      expect(sorted(setAside(other))).toStrictEqual(sorted(setAside(all)))
      expect(other).toStrictEqual(before)
    }))
  })

  it.each([
    ["siblings", "/data/a", "/data/b"],
    ["names that share a prefix", "/data/a", "/data/ab"],
  ])("keeps %s", (_, a, b) => {
    expect(setAside([scan("1", a, 1), scan("2", b, 2)])).toStrictEqual(new Map())
  })

  it("keeps the same directory of two hosts", () => {
    expect(setAside([scan("1", "/data", 1, "h1"), scan("2", "/data", 2, "h2")])).toStrictEqual(new Map())
  })

  it.each([
    ["/data", "/data/"],
    ["/data//", "/data/a/"],
    ["/", "/data"],
    ["/data/a", "/data"],
  ])("sets %j aside for the newer %j", (older, newer) => {
    expect(setAside([scan("1", older, 1), scan("2", newer, 2)])).toStrictEqual(new Map([["1", "2"]]))
  })

  it.each([
    [[3, 2, 1], ["/a"]],
    [[3, 1, 2], ["/a"]],
    [[2, 3, 1], ["/a/b"]],
    [[1, 3, 2], ["/a/b"]],
    [[2, 1, 3], ["/a/b/c"]],
    [[1, 2, 3], ["/a/b/c"]],
  ])("uses of the chain /a, /a/b, /a/b/c scanned at %j only %j", (times, expected) => {
    const all = ["/a", "/a/b", "/a/b/c"].map((at, i) => scan(at, at, times[i] ?? 0))
    const aside = setAside(all)

    expect(all.filter((one) => !aside.has(one.id)).map((one) => one.root)).toStrictEqual(expected)
  })

  it("chooses one of two results of the same moment, the same one for both orders", () => {
    const a = scan("a", "/data", 1)
    const b = scan("b", "/data", 1)

    expect(setAside([a, b]).size).toBe(1)
    expect(setAside([a, b])).toStrictEqual(setAside([b, a]))
  })
})
