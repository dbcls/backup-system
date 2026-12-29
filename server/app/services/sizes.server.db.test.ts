import { beforeEach, describe, expect, it } from "vitest"

import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { seedService } from "~/db/_seed.server"
import { run } from "~/db/schema"

import { GROWTH_DAYS } from "./sizes"
import { pairGrowths, sizePoints } from "./sizes.server"

/** What the queries of the sizes read from the runs, against the test database. */
const db = getDb()

const DAY = 24 * 60 * 60 * 1000

interface Sketch {
  at: string | Date
  host?: string
  policy?: string
  current?: number | null
  history?: number | null
  id?: number
}

let serviceId: string
let next = 0

/** A row of a run, written straight into the table so that its time, sizes and id are what the test says. */
async function stored(sketch: Sketch, service = serviceId): Promise<void> {
  const id = sketch.id ?? ++next
  await db.insert(run).values({
    serviceId: service,
    id: `00000000-0000-4000-8000-${id.toString().padStart(12, "0")}`,
    host: sketch.host ?? "host-a",
    policy: sketch.policy ?? "daily",
    status: "success",
    zukeVersion: "1.2.3",
    startedAt: new Date(sketch.at),
    currentBytes: sketch.current === undefined ? 100 : sketch.current,
    historyBytes: sketch.history === undefined ? 0 : sketch.history,
  })
}

async function points(from: string): Promise<[string, string, string, number][]> {
  const found = await sizePoints(db, serviceId, new Date(from))
  return found
    .map((one): [string, string, string, number] => [one.host, one.policy, one.at.toISOString(), one.bytes])
    .sort((a, b) => a.join("|") < b.join("|") ? -1 : 1)
}

beforeEach(async () => {
  await emptyDatabase()
  next = 0
  serviceId = (await seedService()).id
})

describe("sizePoints", () => {
  it("gives nothing for a service with no run", async () => {
    expect(await points("2026-12-01T00:00:00Z")).toStrictEqual([])
  })

  it("adds the newest copy and the copies of what changed", async () => {
    await stored({ at: "2026-12-10T00:00:00Z", current: 1000, history: 23 })

    expect(await points("2026-12-01T00:00:00Z")).toStrictEqual([["host-a", "daily", "2026-12-10T00:00:00.000Z", 1023]])
  })

  it.each([
    ["before", "2026-12-05T00:00:00Z"],
    ["after", "2026-12-15T00:00:00Z"],
  ])("leaves out a run that says only one of the two sizes, %s the first day", async (_what, at) => {
    await stored({ at: "2026-12-04T00:00:00Z", current: 7, history: 1 })
    await stored({ at, current: 500, history: null })
    await stored({ at, current: null, history: 500, host: "host-b" })

    expect(await points("2026-12-10T00:00:00Z")).toStrictEqual([["host-a", "daily", "2026-12-04T00:00:00.000Z", 8]])
  })

  it("gives the later of two runs of one pair on one day in Japan", async () => {
    await stored({ at: "2026-12-10T16:00:00Z", current: 1 })
    await stored({ at: "2026-12-11T14:00:00Z", current: 2 })

    expect(await points("2026-12-01T00:00:00Z")).toStrictEqual([["host-a", "daily", "2026-12-11T14:00:00.000Z", 2]])
  })

  it("starts a day at 15:00 UTC, which is 00:00 in Japan", async () => {
    await stored({ at: "2026-12-10T14:59:59.999Z", current: 1 })
    await stored({ at: "2026-12-10T15:00:00Z", current: 2 })

    expect(await points("2026-12-01T00:00:00Z")).toStrictEqual([
      ["host-a", "daily", "2026-12-10T14:59:59.999Z", 1],
      ["host-a", "daily", "2026-12-10T15:00:00.000Z", 2],
    ])
  })

  it("gives the newest run before the first day once for each pair, and counts the first moment as after", async () => {
    await stored({ at: "2026-11-01T00:00:00Z", current: 1 })
    await stored({ at: "2026-11-20T00:00:00Z", current: 2 })
    await stored({ at: "2026-11-30T14:59:59Z", current: 3 })
    await stored({ at: "2026-11-30T15:00:00Z", current: 4 })
    await stored({ at: "2026-11-02T00:00:00Z", current: 5, policy: "weekly" })
    await stored({ at: "2026-11-03T00:00:00Z", current: 6, host: "host-b" })

    expect(await points("2026-11-30T15:00:00Z")).toStrictEqual([
      ["host-a", "daily", "2026-11-30T14:59:59.000Z", 3],
      ["host-a", "daily", "2026-11-30T15:00:00.000Z", 4],
      ["host-a", "weekly", "2026-11-02T00:00:00.000Z", 5],
      ["host-b", "daily", "2026-11-03T00:00:00.000Z", 6],
    ])
  })

  it.each([
    ["before the first day", "2027-01-01T00:00:00Z"],
    ["after it", "2026-12-01T00:00:00Z"],
  ])("takes the larger id of two runs that started at one moment, %s", async (_what, from) => {
    await stored({ at: "2026-12-10T00:00:00Z", current: 2, id: 9 })
    await stored({ at: "2026-12-10T00:00:00Z", current: 1, id: 3 })

    expect((await points(from)).map((one) => one[3])).toStrictEqual([2])
  })

  it("leaves out the runs of another service", async () => {
    const other = (await seedService("another")).id
    await stored({ at: "2026-11-10T00:00:00Z" }, other)
    await stored({ at: "2026-12-10T00:00:00Z" }, other)

    expect(await points("2026-12-01T00:00:00Z")).toStrictEqual([])
  })
})

describe("pairGrowths", () => {
  const NOW = new Date("2026-12-29T00:00:00Z")
  const ago = (days: number, more = 0) => new Date(NOW.getTime() - days * DAY + more)

  it("gives nothing for an empty list of services, also when runs exist", async () => {
    await stored({ at: ago(1) })

    expect(await pairGrowths(db, [], NOW)).toStrictEqual(new Map())
  })

  it("takes as the base the newest run of 31 days ago or before, a run at exactly that moment included", async () => {
    await stored({ at: ago(60), current: 1 })
    await stored({ at: ago(GROWTH_DAYS, -1), current: 2 })
    await stored({ at: ago(GROWTH_DAYS), current: 3 })
    await stored({ at: ago(GROWTH_DAYS, 1), current: 4 })
    await stored({ at: ago(1), current: 5, history: 5 })

    expect((await pairGrowths(db, [serviceId], NOW)).get(serviceId)).toStrictEqual([{ firstAt: ago(60), firstBytes: 1, baseBytes: 3, bytes: 10 }])
  })

  it("has no base for a pair whose first run is younger, even by a millisecond", async () => {
    await stored({ at: ago(GROWTH_DAYS, 1), current: 4 })

    expect((await pairGrowths(db, [serviceId], NOW)).get(serviceId)).toStrictEqual([{ firstAt: ago(GROWTH_DAYS, 1), firstBytes: 4, baseBytes: null, bytes: 4 }])
  })

  it("keeps the pairs and the services apart, and skips a run that says one size", async () => {
    const other = (await seedService("another")).id
    await stored({ at: ago(10), current: 1 })
    await stored({ at: ago(5), current: 2, policy: "weekly" })
    await stored({ at: ago(2), current: 999, history: null })
    await stored({ at: ago(3), current: 3 }, other)

    const found = await pairGrowths(db, [serviceId, other], NOW)

    expect(found.get(serviceId)?.map((one) => [one.firstBytes, one.bytes]).sort()).toStrictEqual([[1, 1], [2, 2]])
    expect(found.get(other)).toStrictEqual([{ firstAt: ago(3), firstBytes: 3, baseBytes: null, bytes: 3 }])
    expect((await pairGrowths(db, [other], NOW)).has(serviceId)).toBe(false)
  })

  it("takes the smaller id as the first and the larger as the newest of two runs that started at one moment", async () => {
    await stored({ at: ago(40), current: 2, id: 9 })
    await stored({ at: ago(40), current: 1, id: 3 })

    expect((await pairGrowths(db, [serviceId], NOW)).get(serviceId)).toStrictEqual([{ firstAt: ago(40), firstBytes: 1, baseBytes: 2, bytes: 2 }])
  })
})
