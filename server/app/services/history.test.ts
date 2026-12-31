import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { HISTORY_SIZES, historyCounts, historyPath, type HistoryQuery, historyQueryOf, PLAIN_HISTORY, type RunGroup, SHOWN_STATUSES } from "./history"

const SCREEN = "/services/x/runs"

const NAMES = ["a", "b", "daily", "日次", "a&b=c", "?"]

const names = fc.uniqueArray(fc.constantFrom(...NAMES)).map((all) => all.sort())

const query: fc.Arbitrary<HistoryQuery> = fc.record({
  statuses: fc.subarray([...SHOWN_STATUSES]),
  policies: names,
  hosts: names,
  size: fc.constantFrom(...HISTORY_SIZES),
  page: fc.integer({ min: 1, max: 999_999_999 }),
}, { noNullPrototype: true })

const groups: fc.Arbitrary<RunGroup[]> = fc.uniqueArray(
  fc.record({
    host: fc.constantFrom(...NAMES),
    policy: fc.constantFrom(...NAMES),
    status: fc.constantFrom(...SHOWN_STATUSES),
    count: fc.integer({ min: 1, max: 500 }),
  }),
  { selector: (group) => JSON.stringify([group.host, group.policy, group.status]) },
)

function read(address: string): HistoryQuery {
  return historyQueryOf(new URL(address, "https://zuke.example.jp").searchParams)
}

describe("the address of the history", () => {
  it("says every query, and is read back as the same one", () => {
    fc.assert(fc.property(query, (asked) => {
      expect(read(historyPath(SCREEN, asked))).toStrictEqual(asked)
    }))
  })

  it("is the address of the screen alone for the plain history", () => {
    expect(historyPath(SCREEN, PLAIN_HISTORY)).toBe(SCREEN)
    expect(read(SCREEN)).toStrictEqual(PLAIN_HISTORY)
  })

  it.each(["?status=nothing", "?size=30", "?size=all", "?page=0", "?page=-1", "?page=1e3", "?page=1234567890", "?policy=", "?host=", "?policy=%00", "?host=a%00b"])("reads %s as the plain history", (search) => {
    expect(read(`${SCREEN}${search}`)).toStrictEqual(PLAIN_HISTORY)
  })

  it("names a value once, however often the address does", () => {
    expect(read(`${SCREEN}?policy=b&policy=a&policy=b&status=success&status=success`)).toMatchObject({ policies: ["a", "b"], statuses: ["success"] })
  })
})

describe("historyCounts", () => {
  it("counts beside a choice what the history lists when the choice is the only one of its group", () => {
    fc.assert(fc.property(groups, query, (all, asked) => {
      const { choices } = historyCounts(all, asked)
      for (const { name, count } of choices.statuses) expect(historyCounts(all, { ...asked, statuses: [name] }).total).toBe(count)
      for (const { name, count } of choices.policies) expect(historyCounts(all, { ...asked, policies: [name] }).total).toBe(count)
      for (const { name, count } of choices.hosts) expect(historyCounts(all, { ...asked, hosts: [name] }).total).toBe(count)
    }))
  })

  it("adds up to every run without a condition", () => {
    fc.assert(fc.property(groups, (all) => {
      const { total, choices } = historyCounts(all, PLAIN_HISTORY)
      const sum = (counted: { count: number }[]) => counted.reduce((held, one) => held + one.count, 0)
      expect(total).toBe(sum(all))
      expect([sum(choices.statuses), sum(choices.policies), sum(choices.hosts)]).toStrictEqual([total, total, total])
    }))
  })

  it("shows a page that has a run whenever there is one", () => {
    fc.assert(fc.property(groups, query, (all, asked) => {
      const { total, page } = historyCounts(all, asked)
      expect(page).toBeGreaterThanOrEqual(1)
      expect(page).toBeLessThanOrEqual(asked.page)
      if (total > 0) expect((page - 1) * asked.size).toBeLessThan(total)
    }))
  })

  it("keeps a name that the address has and no run has, so that it can be taken back", () => {
    const { total, choices } = historyCounts([{ host: "h", policy: "daily", status: "success", count: 3 }], { ...PLAIN_HISTORY, policies: ["gone"] })

    expect(total).toBe(0)
    expect(choices.policies).toStrictEqual([{ name: "daily", count: 3 }, { name: "gone", count: 0 }])
  })
})
