import { beforeEach, describe, expect, it } from "vitest"

import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { type RunSketch, storeTestRun } from "~/db/_runs.server"
import { seedService } from "~/db/_seed.server"

import { actualChanges } from "./actual.server"

/** Each successful run of `storeTestRun` puts 5 bytes into `history/`. */
const db = getDb()
const DAY = 24 * 60
const START = Date.UTC(2026, 11, 1)
const at = (days: number): Date => new Date(START + days * DAY * 60_000)

async function ran(serviceId: string, day: number, over: Partial<RunSketch> = {}): Promise<void> {
  await storeTestRun(serviceId, { minute: day * DAY, status: "success", ...over })
}

beforeEach(async () => {
  await emptyDatabase()
})

describe("actualChanges", () => {
  it("is empty with no result and before 7 days", async () => {
    const service = await seedService()
    expect(await actualChanges(db, service.id, at(10))).toStrictEqual([])

    await ran(service.id, 4)
    expect(await actualChanges(db, service.id, at(10))).toStrictEqual([])
  })

  it("divides what the runs added by the days since the first result", async () => {
    const service = await seedService()
    for (let day = 0; day < 10; day++) await ran(service.id, day)

    expect(await actualChanges(db, service.id, at(10))).toStrictEqual([{ host: "host-a", policy: "daily", dailyBytes: 5 }])
  })

  it("counts the runs of the last 31 days only, over 31 days", async () => {
    const service = await seedService()
    for (const day of [0, 1, 20, 39]) await ran(service.id, day)

    expect(await actualChanges(db, service.id, at(40))).toStrictEqual([{ host: "host-a", policy: "daily", dailyBytes: 10 / 31 }])
  })

  it("keeps hosts and policies apart, leaves out other services and runs with no numbers", async () => {
    const service = await seedService("mine")
    const other = await seedService("other")
    await ran(service.id, 0)
    await ran(service.id, 1, { host: "host-b" })
    await ran(service.id, 2, { policy: "weekly" })
    await ran(service.id, 3, { status: "failure" })
    await ran(service.id, 4, { policy: "failing", status: "failure" })
    await ran(other.id, 5, { policy: "theirs" })

    const changes = await actualChanges(db, service.id, at(10))

    expect(changes.map((one) => [one.host, one.policy, one.dailyBytes]).sort()).toStrictEqual([
      ["host-a", "daily", 5 / 10],
      ["host-a", "weekly", 5 / 8],
      ["host-b", "daily", 5 / 9],
    ])
  })
})
