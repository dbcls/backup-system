import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { cronFields, crontabLine, runCommand, startLabel } from "./crontab"
import { MAX_EVERY_DAYS } from "./names"

function timed(everyDays: number, startMinute = 0, weekday: number | null = everyDays === 7 ? 0 : null) {
  return { everyDays, startMinute, weekday }
}

const DAY = 86_400_000

/** Every day of five years, one of which is a leap year. */
const DAYS: { date: number, weekday: number }[] = (() => {
  const all: { date: number, weekday: number }[] = []
  for (let at = Date.UTC(2027, 0, 1); at <= Date.UTC(2031, 11, 31); at += DAY) {
    const day = new Date(at)
    all.push({ date: day.getUTCDate(), weekday: day.getUTCDay() })
  }
  return all
})()

/** The days, as indexes of `DAYS`, on which cron starts a line with these fields. It reads only the forms that a line of a policy has. */
function runDays(fields: string): number[] {
  const parts = fields.split(" ")
  expect(parts).toHaveLength(5)
  const [minute = "", hour = "", dayOfMonth = "", month = "", dayOfWeek = ""] = parts
  expect(minute).toMatch(/^[0-9]+$/)
  expect(hour).toMatch(/^[0-9]+$/)
  expect(Number(minute)).toBeLessThan(60)
  expect(Number(hour)).toBeLessThan(24)
  expect(month).toBe("*")
  expect(dayOfMonth).toMatch(/^(\*|\*\/[1-9][0-9]*|[1-9][0-9]*)$/)
  expect(dayOfWeek).toMatch(/^(\*|[0-6])$/)
  // cron joins the two fields of a day with "or" when both say something. A line of a policy says at most one.
  expect(dayOfMonth === "*" || dayOfWeek === "*").toBe(true)

  const onDate = (date: number): boolean => {
    if (dayOfMonth === "*") return true
    if (dayOfMonth.startsWith("*/")) return (date - 1) % Number(dayOfMonth.slice(2)) === 0
    return date === Number(dayOfMonth)
  }
  return DAYS.flatMap((day, index) => onDate(day.date) && (dayOfWeek === "*" || day.weekday === Number(dayOfWeek)) ? [index] : [])
}

/** The most days between two runs in a row, counting the wait at the start and at the end of the range. */
function longestGap(runs: number[]): number {
  const all = [-1, ...runs, DAYS.length]
  return Math.max(...all.slice(1).map((day, i) => day - (all[i] ?? 0)))
}

const EVERY_DAYS = Array.from({ length: MAX_EVERY_DAYS }, (_, i) => i + 1)

describe("cronFields", () => {
  it.each([
    [1, "5 3 * * *"],
    [2, "5 3 */2 * *"],
    [3, "5 3 */3 * *"],
    [6, "5 3 */6 * *"],
    [8, "5 3 */8 * *"],
    [14, "5 3 */14 * *"],
    [30, "5 3 */30 * *"],
    [31, "5 3 1 * *"],
  ])("writes an interval of %d days as %j", (everyDays, fields) => {
    expect(cronFields(timed(everyDays, 185))).toBe(fields)
  })

  it.each([0, 1, 2, 3, 4, 5, 6])("writes a weekly policy on the weekday %d", (weekday) => {
    expect(cronFields(timed(7, 185, weekday))).toBe(`5 3 * * ${weekday}`)
    expect(new Set(runDays(cronFields(timed(7, 185, weekday))).map((i) => DAYS[i]?.weekday))).toStrictEqual(new Set([weekday]))
  })

  it.each([[0, "0 0"], [59, "59 0"], [60, "0 1"], [1380, "0 23"], [1439, "59 23"]])("writes the minute %d of a day as %j", (startMinute, start) => {
    expect(cronFields(timed(1, startMinute))).toBe(`${start} * * *`)
  })

  it.each(EVERY_DAYS)("never leaves more than %d days between two runs of a policy of that interval", (everyDays) => {
    const weekdays = everyDays === 7 ? [0, 1, 2, 3, 4, 5, 6] : [null]
    for (const weekday of weekdays) {
      const runs = runDays(cronFields(timed(everyDays, 0, weekday)))

      expect(runs.length).toBeGreaterThan(0)
      expect(longestGap(runs)).toBeLessThanOrEqual(everyDays)
    }
  })
})

describe("startLabel", () => {
  it.each<[number, number, number | null, string]>([
    [1, 0, null, "毎日 00:00"],
    [1, 1439, null, "毎日 23:59"],
    [7, 185, 0, "毎週 日曜 03:05"],
    [7, 185, 6, "毎週 土曜 03:05"],
    [2, 185, null, "毎月 1 日から 2 日ごと 03:05"],
    [30, 185, null, "毎月 1 日から 30 日ごと 03:05"],
    [31, 185, null, "毎月 1 日 03:05"],
  ])("says the start of every %d days at the minute %d", (everyDays, startMinute, weekday, words) => {
    expect(startLabel({ everyDays, startMinute, weekday })).toBe(words)
  })
})

describe("runCommand", () => {
  it("runs one policy once", () => {
    expect(runCommand({ name: "daily" })).toBe("zuke run --config <zuke.json の path> --policy daily")
    expect(runCommand({ name: "daily" }, { dryRun: false })).toBe("zuke run --config <zuke.json の path> --policy daily")
  })

  it("adds --dry-run at the end", () => {
    expect(runCommand({ name: "a.b_c-1" }, { dryRun: true })).toBe("zuke run --config <zuke.json の path> --policy a.b_c-1 --dry-run")
  })
})

describe("crontabLine", () => {
  it("has the five fields, the paths for the owner to write and the policy", () => {
    expect(crontabLine({ name: "weekly", ...timed(7, 185, 2) })).toBe("5 3 * * 2 <zuke の path> run --config <zuke.json の path> --policy weekly")
  })

  it("starts with the fields of cron and ends with the name, and is one line without %", () => {
    const policy = fc.record({
      name: fc.stringMatching(/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}$/),
      everyDays: fc.integer({ min: 1, max: MAX_EVERY_DAYS }),
      startMinute: fc.integer({ min: 0, max: 1439 }),
      weekday: fc.integer({ min: 0, max: 6 }),
    })

    fc.assert(fc.property(policy, (one) => {
      const line = crontabLine(one)

      expect(line.startsWith(`${cronFields(one)} `)).toBe(true)
      expect(line.endsWith(` --policy ${one.name}`)).toBe(true)
      // cron reads a % as the end of the command.
      expect(line).not.toMatch(/[%\n]/)
    }))
  })
})
