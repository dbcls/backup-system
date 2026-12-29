import fc from "fast-check"
import { describe, expect, it } from "vitest"

import type { Choice, Plan, Policy } from "../model"
import { MAX_POLICIES, problemsOf } from "../names"
import { nobody, slotOf } from "../schedule"
import { draftReducer, isChanged, nextPolicy } from "./draft"

function policy(id: string, over: Partial<Policy> = {}): Policy {
  return { id, name: id, everyDays: 1, keepSnapshots: 30, destination: "d", startMinute: 0, weekday: null, slot: 1, ...over }
}

const choice = (path: string, by: string | null, host = "h"): Choice => ({ host, path, policy: by })

const PLAN: Plan = { policies: [policy("p"), policy("q", { slot: 2 })], choices: [choice("/a", "p"), choice("/a/x", null), choice("/b", "q")] }

describe("draftReducer", () => {
  it("chooses, chooses again, and lets a directory follow the one above", () => {
    const chosen = draftReducer(PLAN, { type: "choose", host: "h", path: "/a", chosen: "q" })
    expect(chosen.choices.filter((one) => one.path === "/a")).toStrictEqual([choice("/a", "q")])

    const none = draftReducer(chosen, { type: "choose", host: "h", path: "/a", chosen: null })
    expect(none.choices.filter((one) => one.path === "/a")).toStrictEqual([choice("/a", null)])

    const follows = draftReducer(none, { type: "choose", host: "h", path: "/a", chosen: undefined })
    expect(follows.choices.map((one) => one.path).sort()).toStrictEqual(["/a/x", "/b"])
  })

  it("keeps the choice of the same path on another host", () => {
    const two = draftReducer(PLAN, { type: "choose", host: "other", path: "/a", chosen: "q" })

    expect(two.choices).toContainEqual(choice("/a", "p"))
    expect(two.choices).toContainEqual(choice("/a", "q", "other"))
  })

  it("gives a weekday to a policy of 7 days only", () => {
    const change = (plan: Plan, values: { everyDays?: number, weekday?: number, name?: string }) =>
      draftReducer(plan, { type: "change-policy", id: "p", change: values })
    const weekly = change(PLAN, { everyDays: 7 })
    expect(weekly.policies[0]?.weekday).toBe(0)
    expect(change(weekly, { weekday: 3 }).policies[0]?.weekday).toBe(3)
    expect(change(change(weekly, { weekday: 3 }), { name: "n" }).policies[0]?.weekday).toBe(3)
    expect(change(weekly, { everyDays: 8 }).policies[0]?.weekday).toBeNull()
    expect(change(PLAN, { weekday: 3 }).policies[0]?.weekday).toBeNull()
    expect(weekly.policies[1]).toBe(PLAN.policies[1])
  })

  it("removes a policy with its choices, and keeps the directories that are not copied", () => {
    const removed = draftReducer(PLAN, { type: "remove-policy", id: "p" })

    expect(removed).toStrictEqual({ policies: [PLAN.policies[1]], choices: [choice("/a/x", null), choice("/b", "q")] })
  })

  it("adds no policy beyond the most", () => {
    let plan: Plan = { policies: [], choices: [] }
    for (let i = 0; i < MAX_POLICIES + 3; i++) plan = draftReducer(plan, { type: "add-policy", policy: policy(`p${i}`, { slot: i + 1 }) })

    expect(plan.policies).toHaveLength(MAX_POLICIES)
  })
})

describe("nextPolicy", () => {
  it("has an id, a name and a color that no policy has, whatever was added and removed, and null when full", () => {
    fc.assert(fc.property(fc.array(fc.oneof(fc.constant(-1), fc.nat(7)), { maxLength: 40 }), (steps) => {
      let plan: Plan = { policies: [], choices: [] }
      for (const step of steps) {
        const full = plan.policies.length >= MAX_POLICIES
        if (step >= 0) {
          const gone = plan.policies[step]
          if (gone !== undefined) plan = draftReducer(plan, { type: "remove-policy", id: gone.id })
          continue
        }
        const next = nextPolicy(plan, "d", nobody())
        expect(next === null).toBe(full)
        if (next !== null) plan = draftReducer(plan, { type: "add-policy", policy: next })
        expect(problemsOf(plan)).toStrictEqual([])
        expect(new Set(plan.policies.map((one) => one.id)).size).toBe(plan.policies.length)
      }
    }))
  })

  it("starts in a slot that no policy of the plan starts in", () => {
    const first = nextPolicy({ policies: [], choices: [] }, null, nobody())
    if (first === null) throw new Error("no policy")
    const second = nextPolicy({ policies: [first], choices: [] }, null, nobody())

    expect([first.name, first.destination, first.weekday]).toStrictEqual(["policy", null, null])
    expect(second?.name).toBe("policy-2")
    expect(slotOf(second?.startMinute ?? -1)).not.toBe(slotOf(first.startMinute))
  })
})

describe("isChanged", () => {
  it("is false for the plan itself and for its choices in another order", () => {
    expect(isChanged(PLAN, PLAN)).toBe(false)
    expect(isChanged(PLAN, { policies: [...PLAN.policies], choices: [...PLAN.choices].reverse() })).toBe(false)
  })

  it("is false again after a change is taken back", () => {
    const there = draftReducer(PLAN, { type: "choose", host: "h", path: "/a", chosen: "q" })
    const back = draftReducer(there, { type: "choose", host: "h", path: "/a", chosen: "p" })
    const every = draftReducer(draftReducer(PLAN, { type: "change-policy", id: "p", change: { everyDays: 7 } }), { type: "change-policy", id: "p", change: { everyDays: 1 } })

    expect(isChanged(PLAN, there)).toBe(true)
    expect(isChanged(PLAN, back)).toBe(false)
    expect(isChanged(PLAN, every)).toBe(false)
  })

  it.each([
    ["a choice added", { type: "choose", host: "h", path: "/c", chosen: null }],
    ["a choice taken away", { type: "choose", host: "h", path: "/b", chosen: undefined }],
    ["a name", { type: "change-policy", id: "p", change: { name: "n" } }],
    ["a policy removed", { type: "remove-policy", id: "q" }],
    ["a policy added", { type: "add-policy", policy: policy("r", { slot: 3 }) }],
  ] as const)("is true with %s", (_what, action) => {
    expect(isChanged(PLAN, draftReducer(PLAN, action))).toBe(true)
  })
})
