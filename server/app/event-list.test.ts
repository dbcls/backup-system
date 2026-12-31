import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { EVENT_ACTIONS } from "~/db/schema"

import { ACTION_LABEL, EVENT_LIST_PATH, EVENT_LIST_SIZES, eventListPath, eventListQueryOf, LISTED_ACTIONS } from "./event-list"

const read = (address: string) => eventListQueryOf(new URL(address, "https://zuke.example.jp").searchParams)

describe("the address of the record of the operations", () => {
  it("offers every kind of operation, each under a name of its own", () => {
    expect([...LISTED_ACTIONS].sort()).toStrictEqual([...EVENT_ACTIONS].sort())
    expect(new Set(Object.values(ACTION_LABEL)).size).toBe(EVENT_ACTIONS.length)
  })

  it("says every query, and is read back as the same one", () => {
    const query = fc.record({ actions: fc.subarray(LISTED_ACTIONS), size: fc.constantFrom(...EVENT_LIST_SIZES), page: fc.integer({ min: 1, max: 999_999_999 }) }, { noNullPrototype: true })
    fc.assert(fc.property(query, (asked) => {
      expect(read(eventListPath(asked))).toStrictEqual(asked)
    }))
  })

  it.each(["", "?action=nothing", "?size=200", "?page=0", "?page=x"])("reads %j as the plain list", (search) => {
    expect(eventListPath(read(`${EVENT_LIST_PATH}${search}`))).toBe(EVENT_LIST_PATH)
  })
})
