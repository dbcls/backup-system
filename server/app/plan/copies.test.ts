import { describe, expect, it } from "vitest"

import type { DestinationPlace } from "~/destinations/names"
import { sentCopy } from "~/services/config-diff"

import { type ConfigFacts, hostConfig, type NamedChoice } from "./config"
import { differs, type HostCopy, hostCopies, type SentCopy } from "./copies"
import type { Policy } from "./model"

const PLACES = new Map<string, DestinationPlace>([["mount", { type: "local", path: "/mnt/nas/zuke" }]])

const DAILY: Policy = { id: "id-daily", name: "daily", everyDays: 1, keepSnapshots: 30, destination: "mount", startMinute: 0, weekday: null, slot: 1, maxRemoved: null, lockFile: "", credentialsFile: "" }

const choice = (host: string, path = "/data"): NamedChoice => ({ host, path, policy: "id-daily", sourceName: "data" })

function factsOf(...hosts: string[]): ConfigFacts {
  return {
    service: { id: "id-1", label: "a service" },
    server: { url: "https://zuke.example.jp", token: "" },
    policies: [DAILY],
    choices: hosts.map((host) => choice(host)),
    commands: [],
    places: PLACES,
  }
}

function sent(host: string, config: unknown): SentCopy {
  return { host, config, large: false, startedAt: new Date("2026-12-28T00:00:00Z"), receivedAt: new Date("2026-12-28T00:00:01Z") }
}

/** A copy that was too large to read: all that is known of it is that it is large. */
function sentLarge(host: string): SentCopy {
  return { ...sent(host, null), large: true }
}

const fileOf = (facts: ConfigFacts, host = "host-a") => sentCopy(hostConfig(facts, host)) as Record<string, unknown>

const states = (hosts: HostCopy[]) => hosts.map((one) => [one.host, one.state])

describe("hostCopies", () => {
  it("is empty with no plan and no copy", () => {
    expect(hostCopies(null, [], { lines: true })).toStrictEqual([])
  })

  it("compares nothing without a saved plan, and sorts the hosts", () => {
    const copies = [sent("b", {}), sent("a", { x: 1 })]

    expect(hostCopies(null, copies, { lines: true })).toStrictEqual([
      { host: "a", state: "uncompared", copy: copies[1], lines: null },
      { host: "b", state: "uncompared", copy: copies[0], lines: null },
    ])
    // The list of the caller keeps its order.
    expect(copies.map((one) => one.host)).toStrictEqual(["b", "a"])
  })

  it("says for each host of the plan and each host with a copy what the two have, by the names of the hosts", () => {
    const facts = factsOf("host-c", "host-a", "host-b")
    const hosts = hostCopies(facts, [sent("host-z", {}), sent("host-c", { other: true }), sent("host-a", fileOf(facts))], { lines: true })

    expect(states(hosts)).toStrictEqual([["host-a", "same"], ["host-b", "absent"], ["host-c", "different"], ["host-z", "unplanned"]])
    expect(hosts.map((one) => one.copy === null)).toStrictEqual([false, true, false, false])
    expect(hosts.map((one) => one.lines === null)).toStrictEqual([true, true, false, true])
    // Only the host whose file the owner can replace is marked: the copy of a host that the plan does not have never goes away.
    expect(hosts.filter(differs).map((one) => one.host)).toStrictEqual(["host-c"])
  })

  it("calls a host unplanned when the plan copies no directory of it, though it has a choice of it", () => {
    const facts = { ...factsOf("host-a"), choices: [choice("host-a"), { host: "host-b", path: "/x", policy: null, sourceName: null }] }

    expect(states(hostCopies(facts, [sent("host-b", {})], { lines: true }))).toStrictEqual([["host-a", "absent"], ["host-b", "unplanned"]])
    expect(states(hostCopies(facts, [], { lines: true }))).toStrictEqual([["host-a", "absent"]])
  })

  it("has the lines that differ with the lines around them only", () => {
    const facts = factsOf("host-a")
    const copy = { ...fileOf(facts), policies: [{ ...(fileOf(facts).policies as object[])[0], keep_snapshots: 7 }] }
    const [one] = hostCopies(facts, [sent("host-a", copy)], { lines: true })

    expect(one?.lines?.[0]?.kind).toBe("skipped")
    expect(one?.lines?.filter((line) => line.kind === "removed").map((line) => line.text.trim())).toStrictEqual(["\"keep_snapshots\": 7,"])
  })

  it("has no lines when they are not asked for, and says the same states", () => {
    const facts = factsOf("host-a")

    expect(hostCopies(facts, [sent("host-a", {})], { lines: false })).toStrictEqual([{ host: "host-a", state: "different", copy: sent("host-a", {}), lines: null }])
    expect(states(hostCopies(facts, [sent("host-a", fileOf(facts))], { lines: false }))).toStrictEqual([["host-a", "same"]])
  })

  it("says of a copy that was too large to read that it is large, and neither that it is the same nor that it differs", () => {
    const [one] = hostCopies(factsOf("host-a"), [sentLarge("host-a")], { lines: true })

    expect(one).toMatchObject({ state: "large", lines: null })
    expect(one === undefined ? null : differs(one)).toBe(false)
  })

  it.each([
    ["with no plan", null, "uncompared"],
    ["of a host that the plan does not have", factsOf("host-a"), "unplanned"],
  ] as const)("says of a large copy %s what it says of a small one", (_what, facts, state) => {
    expect(states(hostCopies(facts, [sentLarge("host-z")], { lines: true })).filter(([host]) => host === "host-z")).toStrictEqual([["host-z", state]])
  })
})

describe("differs", () => {
  it.each([
    ["same", false],
    ["different", true],
    ["unplanned", false],
    ["absent", false],
    ["uncompared", false],
    ["large", false],
  ] as const)("for a host that is %s is %s", (state, expected) => {
    expect(differs({ host: "h", state, copy: null, lines: null })).toBe(expected)
  })
})
