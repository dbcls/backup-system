import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { absolutePath, baseName, cleanPath, isAbove, isPlanPath, overlaps, parentPath, relativeParent, relativePath, SCANNED } from "./paths"

/** Names that share prefixes, so that siblings such as `a` and `ab` come up often. */
const name = fc.oneof(
  fc.constantFrom("a", "ab", "a-b", "a.b", "b", " ", "データ", "...", ".hidden", "*", "a\\b"),
  fc.string({ minLength: 1, maxLength: 6 }).filter((text) => !text.includes("/") && text !== "." && text !== ".."),
)
const names = fc.array(name, { maxLength: 5 })
const path = names.map((all) => `/${all.join("/")}`)
const relative = names.map((all) => all.length === 0 ? SCANNED : all.join("/"))
const slashes = fc.constantFrom("/", "//", "///")

/** A root as a person may type it, with doubled and trailing slashes. */
const messyRoot = fc.tuple(names, slashes, fc.constantFrom("", "/", "//")).map(([all, separator, end]) => ({
  clean: `/${all.join("/")}`,
  messy: `${separator}${all.join(separator)}${end}`,
}))

describe("cleanPath", () => {
  it.each([
    ["/", "/"],
    ["//", "/"],
    ["", "/"],
    ["/data/", "/data"],
    ["//data///a//", "/data/a"],
  ])("cleans %j to %j", (text, cleaned) => {
    expect(cleanPath(text)).toBe(cleaned)
  })

  it("gives a clean path for any doubled or trailing slashes, and keeps it when applied again", () => {
    fc.assert(fc.property(messyRoot, ({ clean, messy }) => {
      expect(cleanPath(messy)).toBe(clean)
      expect(cleanPath(cleanPath(messy))).toBe(clean)
    }))
  })
})

describe("isPlanPath", () => {
  it.each(["", "data", "./data", "/data/", "//data", "/data//a", "/data/.", "/data/..", "/../data", "/./a"])("refuses %j", (text) => {
    expect(isPlanPath(text)).toBe(false)
  })

  it("takes every clean absolute path with no name that is . or ..", () => {
    fc.assert(fc.property(path, (one) => {
      expect(isPlanPath(one)).toBe(true)
    }))
  })
})

describe("absolutePath and relativePath", () => {
  it.each([
    ["/", ".", "/"],
    ["/", "a/b", "/a/b"],
    ["/data/", "a", "/data/a"],
    ["//data//x/", ".", "/data/x"],
  ])("name %j + %j as %j", (root, rel, absolute) => {
    expect(absolutePath(root, rel)).toBe(absolute)
    expect(relativePath(root, absolute)).toBe(rel)
  })

  it("return to the relative path for any root, clean or not", () => {
    fc.assert(fc.property(messyRoot, relative, ({ clean, messy }, rel) => {
      const absolute = absolutePath(messy, rel)

      expect(isPlanPath(absolute)).toBe(true)
      expect(absolute).toBe(absolutePath(clean, rel))
      expect(relativePath(messy, absolute)).toBe(rel)
    }))
  })

  it("give no relative path to a directory outside the scanned one", () => {
    fc.assert(fc.property(path, path, (root, other) => {
      fc.pre(root !== other && !isAbove(root, other))

      expect(relativePath(root, other)).toBeNull()
    }))
  })
})

describe("isAbove", () => {
  it.each([
    ["/", "/", false],
    ["/", "/a", true],
    ["/a", "/", false],
    ["/data/a", "/data/ab", false],
    ["/data/ab", "/data/a", false],
    ["/data/a", "/data/a-b", false],
    ["/data/a", "/data/a/b", true],
  ])("of %j over %j is %s", (above, below, expected) => {
    expect(isAbove(above, below)).toBe(expected)
  })

  it("is irreflexive and asymmetric", () => {
    fc.assert(fc.property(path, path, (a, b) => {
      expect(isAbove(a, a)).toBe(false)
      expect(isAbove(a, b) && isAbove(b, a)).toBe(false)
    }))
  })

  it("is transitive along a chain", () => {
    fc.assert(fc.property(names, fc.array(name, { minLength: 1 }), fc.array(name, { minLength: 1 }), (first, second, third) => {
      const a = `/${first.join("/")}`
      const b = `/${[...first, ...second].join("/")}`
      const c = `/${[...first, ...second, ...third].join("/")}`

      expect([isAbove(a, b), isAbove(b, c), isAbove(a, c)]).toStrictEqual([true, true, true])
    }))
  })

  it("agrees with the chain of parents", () => {
    fc.assert(fc.property(path, path, (a, b) => {
      let found = false
      for (let at = parentPath(b); at !== null; at = parentPath(at)) found ||= at === a

      expect(isAbove(a, b)).toBe(found)
      expect(overlaps(a, b)).toBe(overlaps(b, a))
      expect(overlaps(a, b)).toBe(a === b || isAbove(a, b) || isAbove(b, a))
    }))
  })
})

describe("parentPath, baseName and relativeParent", () => {
  it("put a path back together", () => {
    fc.assert(fc.property(fc.array(name, { minLength: 1, maxLength: 5 }), (all) => {
      const one = `/${all.join("/")}`
      const parent = parentPath(one) ?? ""

      expect(absolutePath(parent, baseName(one))).toBe(one)
      expect(relativeParent(all.join("/"))).toBe(all.length === 1 ? SCANNED : all.slice(0, -1).join("/"))
    }))
  })

  it("give the root no parent", () => {
    expect([parentPath("/"), baseName("/"), relativeParent(SCANNED)]).toStrictEqual([null, "/", null])
  })
})
