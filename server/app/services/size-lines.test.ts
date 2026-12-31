import { describe, expect, it } from "vitest"

import { type PlannedPair, sizeLines, TOTAL_LINE, UNPLANNED_LINE } from "./size-lines"
import type { DailySizes, PairSizes } from "./sizes"

const pair = (policy: string, bytes: (number | null)[], host = "host-a"): PairSizes => ({ host, policy, bytes })
const planned = (policy: string, slot: number, host = "host-a"): PlannedPair => ({ host, policy, slot })

function sizes(total: (number | null)[], ...pairs: PairSizes[]): DailySizes {
  return { firstDay: 0, pairs, total }
}

describe("sizeLines", () => {
  it("puts the total first, then the policies by their colors, with the names of the policies", () => {
    const lines = sizeLines(sizes([3], pair("a", [1]), pair("b", [2])), [planned("a", 4), planned("b", 2)])

    expect(lines.map((line) => [line.name, line.of, line.values])).toStrictEqual([
      [TOTAL_LINE, "total", [3]],
      ["b", 2, [2]],
      ["a", 4, [1]],
    ])
  })

  it("names the host with the policy when there are two hosts", () => {
    const lines = sizeLines(sizes([3], pair("a", [1]), pair("b", [2], "host-b")), [planned("a", 1), planned("b", 2, "host-b")])

    expect(lines.map((line) => line.name)).toStrictEqual([TOTAL_LINE, "a (host-a)", "b (host-b)"])
  })

  it("adds the pairs that the plan does not have into one line, null only where none has a size", () => {
    const lines = sizeLines(
      sizes([null, 2, 17], pair("a", [null, null, 10]), pair("old", [null, 2, 3]), pair("a", [null, null, 4], "host-b")),
      [planned("a", 1)],
    )

    expect(lines.map((line) => [line.name, line.of, line.values])).toStrictEqual([
      [TOTAL_LINE, "total", [null, 2, 17]],
      ["a (host-a)", 1, [null, null, 10]],
      [UNPLANNED_LINE, "left", [null, 2, 7]],
    ])
    expect(new Set(lines.map((line) => line.key)).size).toBe(3)
  })

  it("keeps the name of a policy that the plan does not have when it is the only one", () => {
    const lines = sizeLines(sizes([3], pair("a", [1]), pair("old", [2])), [planned("a", 1)])

    expect(lines.map((line) => [line.name, line.of])).toStrictEqual([[TOTAL_LINE, "total"], ["a", 1], ["old", "left"]])
  })

  it("gives no line to a policy of the plan that has no size", () => {
    expect(sizeLines(sizes([1], pair("a", [1])), [planned("a", 1), planned("b", 2)]).map((line) => line.of)).toStrictEqual(["total"])
  })

  it.each([
    ["one pair of the plan", [pair("a", [1])]],
    ["pairs that the plan does not have only", [pair("x", [1]), pair("y", [2])]],
    ["no pair", []],
  ])("gives the total alone for %s", (_, pairs) => {
    expect(sizeLines(sizes([3], ...pairs), [planned("a", 1)]).map((line) => line.name)).toStrictEqual([TOTAL_LINE])
  })

  it("keeps the keys apart for a policy that is named as the lines of the sum", () => {
    const lines = sizeLines(sizes([3], pair("total", [1]), pair("unplanned", [2])), [planned("total", 1)])

    expect(new Set(lines.map((line) => line.key)).size).toBe(lines.length)
  })
})
