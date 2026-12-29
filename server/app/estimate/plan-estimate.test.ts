import { describe, expect, it } from "vitest"

import { type Choice, type DirectoryNumbers, directoryKey, type Policy } from "~/plan/model"

import { type DestinationFacts, estimatePlan, type PlanEstimateInput } from "./plan-estimate"
import { totalBytes } from "./usage"

const TIB = 1024 ** 4

function numbers(size: number, over: Partial<DirectoryNumbers> = {}): DirectoryNumbers {
  return { files: 1, size, changed1d: 0, changed7d: 0, changed30d: 0, smallFiles: 0, smallBytes: 0, ...over }
}

function policy(id: string, over: Partial<Policy> = {}): Policy {
  return { id, name: id, everyDays: 1, keepSnapshots: 2, destination: "d", startMinute: 0, weekday: null, slot: 1, maxRemoved: null, lockFile: "", credentialsFile: "", ...over }
}

const choice = (path: string, by: string | null): Choice => ({ host: "h", path, policy: by })

function destination(name: string, over: Partial<DestinationFacts> = {}): DestinationFacts {
  return { name, capacityBytes: 10_000, usageBytes: 0, pricing: { source: "manual", storageYenPerTibMonth: TIB, restoreYenPerTib: TIB }, ...over }
}

const DIRECTORIES = new Map([
  ["/s", numbers(1000, { changed1d: 100 })],
  ["/s/a", numbers(600, { changed1d: 100 })],
  ["/s/b", numbers(100)],
].map(([path, value]) => [directoryKey("h", path as string), value as DirectoryNumbers]))

function estimate(over: Partial<PlanEstimateInput> & { policies?: Policy[], choices?: Choice[] }) {
  return estimatePlan({
    plan: { policies: over.policies ?? [policy("p")], choices: over.choices ?? [choice("/s/a", "p")], commands: [] },
    scanned: [{ host: "h", path: "/s" }],
    numbersOf: (host, path) => DIRECTORIES.get(directoryKey(host, path)),
    destinations: over.destinations ?? [destination("d")],
    held: over.held ?? [],
  })
}

const held = (name: string, bytes: number, to = "d", host = "h") => ({ host, policy: name, destination: to, bytes })

describe("estimatePlan", () => {
  it("has the size of each policy, what is not copied, and the choices with no numbers", () => {
    const result = estimate({
      policies: [policy("p"), policy("q", { destination: null })],
      choices: [choice("/s/a", "p"), choice("/s/b", "q"), choice("/s/gone", "p"), choice("/elsewhere", null)],
    })

    expect(result.policies.map((one) => [one.policy.id, one.hosts, totalBytes(one.usage), one.usage.unknownDirectories])).toStrictEqual([
      ["p", ["h"], 800, 1],
      ["q", ["h"], 100, 0],
    ])
    expect(result.unknown).toStrictEqual([choice("/s/gone", "p"), choice("/elsewhere", null)])
    expect(result.unplaced.map((one) => one.policy.id)).toStrictEqual(["q"])
    expect(result.notCopiedBytes).toBe(300)
  })

  it("splits what a destination holds into the others, what was left, the plan and the free room", () => {
    const [d, other] = estimate({
      destinations: [destination("d", { usageBytes: 1000 }), destination("e", { capacityBytes: null, usageBytes: 5 })],
      held: [held("p", 100), held("old", 50), held("old", 20, "d", "h2"), held("p", 5, "e")],
    }).destinations

    expect(d).toMatchObject({ plannedBytes: 800, othersBytes: 830, leftBytes: 70, freeBytes: 10_000 - 830 - 70 - 800 })
    // What was left at the destination that the policy does not copy to.
    expect(other).toMatchObject({ plannedBytes: 0, othersBytes: 0, leftBytes: 5, freeBytes: null })
  })

  it("has a free room below zero when the estimate does not fit", () => {
    expect(estimate({ destinations: [destination("d", { capacityBytes: 500 })] }).destinations[0]?.freeBytes).toBe(-300)
  })

  it("takes off the free room what a policy that copies no directory any more left there", () => {
    const [d] = estimate({
      policies: [policy("p"), policy("emptied", { slot: 2 })],
      destinations: [destination("d", { usageBytes: 3000 })],
      held: [held("emptied", 3000)],
    }).destinations

    // The data stays at the destination: the policy is in no configuration file and never runs.
    expect(d?.freeBytes).toBe(10_000 - 3000 - 800)
  })

  it("adds no cost for a policy that copies no directory", () => {
    const one = estimate({}).destinations[0]?.cost
    const two = estimate({ policies: [policy("p"), policy("empty", { slot: 2 })] }).destinations[0]?.cost

    expect(one?.monthlyYen).toBe(800)
    expect(two).toStrictEqual(one)
  })

  it("has no cost where the prices cannot be worked out", () => {
    expect(estimate({ destinations: [destination("d", { pricing: null })] }).destinations[0]?.cost).toBeNull()
  })
})
