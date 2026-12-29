import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { type Choice, type Command, inRunOrder, type Plan, type Policy } from "../model"
import { MAX_COMMANDS, MAX_POLICIES, problemsOf } from "../names"
import { nobody, slotOf } from "../schedule"
import { canMove, type DraftAction, draftReducer, isChanged, nextCommand, nextPolicy } from "./draft"

function policy(id: string, over: Partial<Policy> = {}): Policy {
  return { id, name: id, everyDays: 1, keepSnapshots: 30, destination: "d", startMinute: 0, weekday: null, slot: 1, maxRemoved: null, lockFile: "", credentialsFile: "", ...over }
}

const choice = (path: string, by: string | null, host = "h"): Choice => ({ host, path, policy: by })

const PLAN: Plan = { policies: [policy("p"), policy("q", { slot: 2 })], choices: [choice("/a", "p"), choice("/a/x", null), choice("/b", "q")], commands: [] }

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

    expect(removed).toStrictEqual({ policies: [PLAN.policies[1]], choices: [choice("/a/x", null), choice("/b", "q")], commands: [] })
  })

  it("adds no policy beyond the most", () => {
    let plan: Plan = { policies: [], choices: [], commands: [] }
    for (let i = 0; i < MAX_POLICIES + 3; i++) plan = draftReducer(plan, { type: "add-policy", policy: policy(`p${i}`, { slot: i + 1 }) })

    expect(plan.policies).toHaveLength(MAX_POLICIES)
  })
})

describe("nextPolicy", () => {
  it("has an id, a name and a color that no policy has, whatever was added and removed, and null when full", () => {
    fc.assert(fc.property(fc.array(fc.oneof(fc.constant(-1), fc.nat(7)), { maxLength: 40 }), (steps) => {
      let plan: Plan = { policies: [], choices: [], commands: [] }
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
    const first = nextPolicy({ policies: [], choices: [], commands: [] }, null, nobody())
    if (first === null) throw new Error("no policy")
    const second = nextPolicy({ policies: [first], choices: [], commands: [] }, null, nobody())

    expect([first.name, first.destination, first.weekday]).toStrictEqual(["policy", null, null])
    expect(second?.name).toBe("policy-2")
    expect(slotOf(second?.startMinute ?? -1)).not.toBe(slotOf(first.startMinute))
  })
})

describe("isChanged", () => {
  it("is false for the plan itself and for its choices in another order", () => {
    expect(isChanged(PLAN, PLAN)).toBe(false)
    expect(isChanged(PLAN, { policies: [...PLAN.policies], choices: [...PLAN.choices].reverse(), commands: [] })).toBe(false)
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

function command(id: string, of: string | null = null, over: Partial<Command> = {}): Command {
  return { id, policy: of, line: id, cwd: "", env: "", timeout: "", ...over }
}

/** Two commands for every policy, two of `p` and one of `q`, in the order that they run in. */
const WITH_COMMANDS: Plan = { ...PLAN, commands: [command("a"), command("b"), command("c", "p"), command("d", "p"), command("e", "q")] }

const idsOf = (plan: Plan): string[] => plan.commands.map((one) => one.id)

describe("draftReducer, the commands before the copy", () => {
  it.each<[string | null, string[]]>([
    [null, ["a", "b", "x", "c", "d", "e"]],
    ["p", ["a", "b", "c", "d", "x", "e"]],
    ["q", ["a", "b", "c", "d", "e", "x"]],
  ])("adds a command for %j at the end of its group", (of, expected) => {
    expect(idsOf(draftReducer(WITH_COMMANDS, { type: "add-command", command: command("x", of) }))).toStrictEqual(expected)
  })

  it("adds no command beyond the most", () => {
    let plan = PLAN
    for (let i = 0; i < MAX_COMMANDS + 3; i++) plan = draftReducer(plan, { type: "add-command", command: command(`c${i}`) })

    expect(plan.commands).toHaveLength(MAX_COMMANDS)
  })

  it("changes one command, and moves it to the group of its new policy", () => {
    const line = draftReducer(WITH_COMMANDS, { type: "change-command", id: "c", change: { line: "new" } })
    expect(idsOf(line)).toStrictEqual(idsOf(WITH_COMMANDS))
    expect(line.commands[2]).toStrictEqual(command("c", "p", { line: "new" }))

    expect(idsOf(draftReducer(WITH_COMMANDS, { type: "change-command", id: "a", change: { policy: "q" } }))).toStrictEqual(["b", "c", "d", "a", "e"])
    expect(idsOf(draftReducer(WITH_COMMANDS, { type: "change-command", id: "e", change: { policy: null } }))).toStrictEqual(["a", "b", "e", "c", "d"])
  })

  it.each<[string, -1 | 1, string[] | null]>([
    ["a", -1, null],
    ["a", 1, ["b", "a", "c", "d", "e"]],
    ["b", -1, ["b", "a", "c", "d", "e"]],
    ["b", 1, null],
    ["c", -1, null],
    ["c", 1, ["a", "b", "d", "c", "e"]],
    ["d", 1, null],
    ["e", -1, null],
    ["e", 1, null],
    ["none", -1, null],
    ["none", 1, null],
  ])("moves %s by %d inside its group only", (id, by, expected) => {
    const moved = draftReducer(WITH_COMMANDS, { type: "move-command", id, by })

    expect(idsOf(moved)).toStrictEqual(expected ?? idsOf(WITH_COMMANDS))
    expect(canMove(WITH_COMMANDS.commands, id, by)).toBe(expected !== null)
  })

  it("removes one command", () => {
    expect(idsOf(draftReducer(WITH_COMMANDS, { type: "remove-command", id: "c" }))).toStrictEqual(["a", "b", "d", "e"])
    expect(idsOf(draftReducer(WITH_COMMANDS, { type: "remove-command", id: "none" }))).toStrictEqual(idsOf(WITH_COMMANDS))
  })

  it("removes the commands of a policy with the policy", () => {
    expect(idsOf(draftReducer(WITH_COMMANDS, { type: "remove-policy", id: "p" }))).toStrictEqual(["a", "b", "e"])
  })

  it("keeps the commands in the order of the runs, of policies that are there, whatever is done", () => {
    const step = fc.record({
      kind: fc.oneof(
        { weight: 6, arbitrary: fc.constant("add" as const) },
        { weight: 1, arbitrary: fc.constantFrom("change" as const, "up" as const, "down" as const, "remove" as const, "add-policy" as const, "remove-policy" as const) },
      ),
      at: fc.nat(100),
      of: fc.nat(100),
    })

    fc.assert(fc.property(fc.nat(MAX_COMMANDS), fc.array(step, { maxLength: 60 }), (start, steps) => {
      let plan: Plan = { ...PLAN, commands: Array.from({ length: start }, (_, i) => command(`old-${i}`)) }
      for (const { kind, at, of } of steps) {
        const choosable = [null, ...plan.policies.map((one) => one.id)]
        const policyId = choosable[of % choosable.length] ?? null
        const target = plan.commands[at % Math.max(1, plan.commands.length)]?.id ?? "none"
        let action: DraftAction | null = null
        if (kind === "add") {
          const next = nextCommand(plan)
          expect(next === null).toBe(plan.commands.length >= MAX_COMMANDS)
          if (next !== null) action = { type: "add-command", command: { ...next, policy: policyId } }
        } else if (kind === "change") {
          action = { type: "change-command", id: target, change: { policy: policyId, line: `line ${at}` } }
        } else if (kind === "up" || kind === "down") {
          action = { type: "move-command", id: target, by: kind === "up" ? -1 : 1 }
        } else if (kind === "remove") {
          action = { type: "remove-command", id: target }
        } else if (kind === "add-policy") {
          const next = nextPolicy(plan, "d", nobody())
          if (next !== null) action = { type: "add-policy", policy: next }
        } else {
          const gone = plan.policies[at % Math.max(1, plan.policies.length)]
          if (gone !== undefined) action = { type: "remove-policy", id: gone.id }
        }
        if (action !== null) plan = draftReducer(plan, action)

        expect(plan.commands).toStrictEqual(inRunOrder(plan.commands, plan.policies))
        expect(plan.commands.length).toBeLessThanOrEqual(MAX_COMMANDS)
        expect(new Set(idsOf(plan)).size).toBe(plan.commands.length)
        const there = new Set<string | null>([null, ...plan.policies.map((one) => one.id)])
        expect(plan.commands.filter((one) => !there.has(one.policy))).toStrictEqual([])
      }
    }), { numRuns: 200 })
  })
})

describe("nextCommand", () => {
  it("is for every policy, has nothing typed, and has an id that no command has", () => {
    const next = nextCommand({ ...PLAN, commands: [command("new-1"), command("new-3")] })

    expect(next).toStrictEqual({ id: "new-2", policy: null, line: "", cwd: "", env: "", timeout: "" })
  })

  it("is null for a full plan only", () => {
    const commands = Array.from({ length: MAX_COMMANDS }, (_, i) => command(`new-${i + 1}`))

    expect(nextCommand({ ...PLAN, commands })).toBeNull()
    expect(nextCommand({ ...PLAN, commands: commands.slice(1) })?.id).toBe("new-1")
  })
})

describe("isChanged, the commands and the values of an open row", () => {
  it("does not look at the ids of commands", () => {
    const renamed = { ...WITH_COMMANDS, commands: WITH_COMMANDS.commands.map((one) => ({ ...one, id: `other-${one.id}` })) }

    expect(isChanged(WITH_COMMANDS, renamed)).toBe(false)
  })

  it("is false after a command is added and removed, or moved there and back", () => {
    const added = draftReducer(WITH_COMMANDS, { type: "add-command", command: command("x", "p") })
    const down = draftReducer(WITH_COMMANDS, { type: "move-command", id: "a", by: 1 })

    expect(isChanged(WITH_COMMANDS, draftReducer(added, { type: "remove-command", id: "x" }))).toBe(false)
    expect(isChanged(WITH_COMMANDS, draftReducer(down, { type: "move-command", id: "a", by: -1 }))).toBe(false)
  })

  it.each<[string, DraftAction]>([
    ["a command added", { type: "add-command", command: command("x") }],
    ["a command removed", { type: "remove-command", id: "e" }],
    ["two commands changing places", { type: "move-command", id: "a", by: 1 }],
    ["another policy of a command", { type: "change-command", id: "b", change: { policy: "p" } }],
    ["another line", { type: "change-command", id: "a", change: { line: "n" } }],
    ["another directory", { type: "change-command", id: "a", change: { cwd: "/n" } }],
    ["another variable", { type: "change-command", id: "a", change: { env: "A=1" } }],
    ["another timeout", { type: "change-command", id: "a", change: { timeout: "1m" } }],
    ["a limit of removed files", { type: "change-policy", id: "p", change: { maxRemoved: 0 } }],
    ["a lock file", { type: "change-policy", id: "p", change: { lockFile: "/l" } }],
    ["a credentials file", { type: "change-policy", id: "p", change: { credentialsFile: "/k" } }],
  ])("is true with %s", (_what, action) => {
    expect(isChanged(WITH_COMMANDS, draftReducer(WITH_COMMANDS, action))).toBe(true)
  })
})
