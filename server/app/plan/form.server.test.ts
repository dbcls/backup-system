import { describe, expect, it } from "vitest"

import { parsePlanForm } from "./form.server"
import type { Command, Plan, Policy } from "./model"
import { MAX_COMMANDS, problemsOf } from "./names"

const POLICY: Policy = { id: "new-1", name: "daily", everyDays: 1, keepSnapshots: 30, destination: "d", startMinute: 0, weekday: null, slot: 1, maxRemoved: 10, lockFile: "/run/zuke.lock", credentialsFile: "/etc/zuke/key" }

const COMMAND: Command = { id: "new-1", policy: null, line: "pg_dump -Fc db > /data/db.dump", cwd: "/srv", env: "A=1\nB=日本 😀", timeout: "30m" }

const PLAN: Plan = { policies: [POLICY], choices: [{ host: "h", path: "/data", policy: "new-1" }], commands: [COMMAND] }

/** A form as the screen sends it: the plan as JSON, and the revision. */
function form(plan: unknown, revision: string | null = "3"): FormData {
  const data = new FormData()
  data.set("plan", typeof plan === "string" ? plan : JSON.stringify(plan))
  if (revision !== null) data.set("revision", revision)
  return data
}

const withCommand = (over: Record<string, unknown>) => ({ ...PLAN, commands: [{ ...COMMAND, ...over }] })
const withPolicy = (over: Record<string, unknown>) => ({ ...PLAN, policies: [{ ...POLICY, ...over }] })

describe("parsePlanForm", () => {
  it("reads the form as the screen sends it", () => {
    expect(parsePlanForm(form(PLAN))).toStrictEqual({ plan: PLAN, revision: 3 })
  })

  it("reads empty values and a command of a policy", () => {
    const plan: Plan = { policies: [{ ...POLICY, maxRemoved: null, lockFile: "", credentialsFile: "" }], choices: [], commands: [{ ...COMMAND, policy: "new-1", cwd: "", env: "", timeout: "" }] }

    expect(parsePlanForm(form(plan, "0"))).toStrictEqual({ plan, revision: 0 })
  })

  it.each(["policies", "choices", "commands"])("refuses a plan without %s", (key) => {
    expect(parsePlanForm(form({ ...PLAN, [key]: undefined }))).toBeNull()
  })

  it.each(["id", "policy", "line", "cwd", "env", "timeout"])("refuses a command without %s", (field) => {
    expect(parsePlanForm(form(withCommand({ [field]: undefined })))).toBeNull()
  })

  it.each(["maxRemoved", "lockFile", "credentialsFile"])("refuses a policy without %s", (field) => {
    expect(parsePlanForm(form(withPolicy({ [field]: undefined })))).toBeNull()
  })

  describe.each(["a\u0000b", "a\ud800b", "a\udc00"])("with the text %j", (bad) => {
    it.each(["id", "policy", "line", "cwd", "env", "timeout"])("refuses it as %s of a command", (field) => {
      expect(parsePlanForm(form(withCommand({ [field]: bad })))).toBeNull()
    })

    it.each(["lockFile", "credentialsFile"])("refuses it as %s of a policy", (field) => {
      expect(parsePlanForm(form(withPolicy({ [field]: bad })))).toBeNull()
    })
  })

  it.each(["id", "policy", "line", "cwd", "env", "timeout"])("refuses a number as %s of a command", (field) => {
    expect(parsePlanForm(form(withCommand({ [field]: 1 })))).toBeNull()
  })

  it.each(["lockFile", "credentialsFile"])("refuses a number or null as %s", (field) => {
    expect(parsePlanForm(form(withPolicy({ [field]: 1 })))).toBeNull()
    expect(parsePlanForm(form(withPolicy({ [field]: null })))).toBeNull()
  })

  it("reads maxRemoved of null, and a fraction for problemsOf to report", () => {
    expect(parsePlanForm(form(withPolicy({ maxRemoved: null })))?.plan.policies[0]?.maxRemoved).toBeNull()

    const fraction = parsePlanForm(form(withPolicy({ maxRemoved: 1.5 })))
    expect(fraction?.plan.policies[0]?.maxRemoved).toBe(1.5)
    expect(problemsOf(fraction?.plan ?? PLAN)).toMatchObject([{ policy: "new-1", field: "maxRemoved" }])
  })

  it.each(["10", "", "abc", true])("refuses maxRemoved of %j", (value) => {
    expect(parsePlanForm(form(withPolicy({ maxRemoved: value })))).toBeNull()
  })

  it("refuses a number that is too large to be one", () => {
    const json = JSON.stringify(PLAN).replace("\"maxRemoved\":10", "\"maxRemoved\":1e999")

    expect(parsePlanForm(form(json))).toBeNull()
  })

  it("reads more commands than a plan may have for problemsOf to report, and refuses far too many", () => {
    const commands = (count: number) => ({ ...PLAN, commands: Array.from({ length: count }, (_, i) => ({ ...COMMAND, id: `c${i}` })) })

    const over = parsePlanForm(form(commands(MAX_COMMANDS + 1)))
    expect(problemsOf(over?.plan ?? PLAN)).toHaveLength(1)
    expect(parsePlanForm(form(commands(MAX_COMMANDS * 4 + 1)))).toBeNull()
  })

  it.each(["", "{", "null", "[]", "1", "\"plan\""])("refuses the JSON %j", (json) => {
    expect(parsePlanForm(form(json))).toBeNull()
  })

  it("refuses a form without a plan", () => {
    const data = new FormData()
    data.set("revision", "1")

    expect(parsePlanForm(data)).toBeNull()
  })

  it.each(["-1", "1.5", "abc"])("refuses the revision %j", (revision) => {
    expect(parsePlanForm(form(PLAN, revision))).toBeNull()
  })

  // The screen always sends the revision that it read.
  it.each([null, "", " "])("refuses a form with the revision %j", (revision) => {
    expect(parsePlanForm(form(PLAN, revision))).toBeNull()
  })
})
