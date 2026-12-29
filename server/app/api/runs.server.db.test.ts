import { and, asc, eq } from "drizzle-orm"
import fc from "fast-check"
import { beforeEach, describe, expect, it } from "vitest"

import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { seedService } from "~/db/_seed.server"
import { hostConfig, run } from "~/db/schema"

import { parseRunReport, type RunReport } from "./run-report"
import { storeRun } from "./runs.server"

const RUN_A = "11111111-1111-4111-8111-111111111111"
const RUN_B = "22222222-2222-4222-8222-222222222222"

interface Sketch {
  host?: string
  policy?: string
  startedAt?: string
  /** Put into the copy of the configuration, to tell one copy from another. */
  marker?: number
  destination?: string
}

function configOf(serviceId: string, sketch: Sketch): unknown {
  return {
    service: { id: serviceId, label: "a service" },
    marker: sketch.marker ?? 0,
    policies: [{ name: sketch.policy ?? "daily", destination: { name: sketch.destination ?? "object-storage", type: "s3" } }],
  }
}

function report(body: Record<string, unknown>): RunReport {
  const parsed = parseRunReport(body)
  if (!parsed.ok) throw new Error(`the test wrote a body that is refused: ${parsed.message}`)
  return parsed.report
}

function start(serviceId: string, sketch: Sketch = {}): RunReport {
  return report({
    zuke_version: "1.2.3",
    host: sketch.host ?? "host-a",
    policy: sketch.policy ?? "daily",
    status: "running",
    started_at: sketch.startedAt ?? "2026-12-24T03:15:00Z",
    config: configOf(serviceId, sketch),
  })
}

function skip(serviceId: string, sketch: Sketch = {}): RunReport {
  return report({ ...rawOf(start(serviceId, sketch)), status: "skipped" })
}

function failure(serviceId: string, sketch: Sketch = {}, reason = "the destination did not answer"): RunReport {
  return report({ ...rawOf(start(serviceId, sketch)), status: "failure", finished_at: "2026-12-24T03:16:00Z", reason })
}

function success(serviceId: string, sketch: Sketch = {}, currentBytes = 1000): RunReport {
  return report({
    ...rawOf(start(serviceId, sketch)),
    status: "success",
    finished_at: "2026-12-24T03:21:40Z",
    snapshot: "20261224T031500Z",
    after_stopped_run: false,
    changes: { new: 12, changed: 3, removed: 1, unchanged: 11439 },
    sent: { files: 15, bytes: 15728640 },
    problems: { unreadable: 0, changing: 4, name_too_long: 0, missing_at_destination: 0 },
    history_added: { files: 4, bytes: 15204352 },
    current: { files: 11454, bytes: currentBytes },
    history: { files: 37, bytes: 329000000 },
    snapshots: { count: 30, oldest: "20261124T031500Z", newest: "20261224T031500Z" },
  })
}

/** A report back in the form of a body, so that another report can be made from it. */
function rawOf(parsed: RunReport): Record<string, unknown> {
  return { ...parsed, started_at: parsed.started_at.toISOString() }
}

async function rows(serviceId: string) {
  return getDb().select().from(run).where(eq(run.serviceId, serviceId)).orderBy(asc(run.id))
}

async function rowOf(serviceId: string, id: string) {
  const [row] = await getDb().select().from(run).where(and(eq(run.serviceId, serviceId), eq(run.id, id)))
  if (row === undefined) throw new Error("the run has no row")
  return row
}

async function copies(serviceId: string) {
  return getDb().select().from(hostConfig).where(eq(hostConfig.serviceId, serviceId)).orderBy(asc(hostConfig.host))
}

beforeEach(async () => {
  await emptyDatabase()
})

describe("storeRun", () => {
  it("makes a running row from a start, with no number and no result time", async () => {
    const service = await seedService()

    expect(await storeRun(getDb(), service.id, RUN_A, start(service.id))).toBe("created")

    const row = await rowOf(service.id, RUN_A)
    expect(row).toMatchObject({
      host: "host-a",
      policy: "daily",
      status: "running",
      zukeVersion: "1.2.3",
      startedAt: new Date("2026-12-24T03:15:00Z"),
      destination: "object-storage",
      finishedAt: null,
      snapshot: null,
      currentBytes: null,
      resultReceivedAt: null,
    })
    expect(row.receivedAt).toBeInstanceOf(Date)
  })

  it("writes a result over the start and keeps the time of the first request", async () => {
    const service = await seedService()
    await storeRun(getDb(), service.id, RUN_A, start(service.id))
    const before = await rowOf(service.id, RUN_A)

    expect(await storeRun(getDb(), service.id, RUN_A, success(service.id))).toBe("updated")

    const row = await rowOf(service.id, RUN_A)
    expect(row).toMatchObject({
      status: "success",
      finishedAt: new Date("2026-12-24T03:21:40Z"),
      reason: null,
      snapshot: "20261224T031500Z",
      afterStoppedRun: false,
      changesNew: 12,
      changesChanged: 3,
      changesRemoved: 1,
      changesUnchanged: 11439,
      sentFiles: 15,
      sentBytes: 15728640,
      problemsUnreadable: 0,
      problemsChanging: 4,
      problemsNameTooLong: 0,
      problemsMissingAtDestination: 0,
      historyAddedFiles: 4,
      historyAddedBytes: 15204352,
      currentFiles: 11454,
      currentBytes: 1000,
      historyFiles: 37,
      historyBytes: 329000000,
      snapshotsCount: 30,
      snapshotsOldest: "20261124T031500Z",
      snapshotsNewest: "20261224T031500Z",
    })
    expect(row.receivedAt).toStrictEqual(before.receivedAt)
    expect(row.resultReceivedAt).toBeInstanceOf(Date)
  })

  it("makes the row from a result whose start never arrived", async () => {
    const service = await seedService()

    expect(await storeRun(getDb(), service.id, RUN_A, failure(service.id))).toBe("created")

    const row = await rowOf(service.id, RUN_A)
    expect(row).toMatchObject({ status: "failure", reason: "the destination did not answer", snapshot: null, currentBytes: null })
    expect(row.resultReceivedAt).toBeInstanceOf(Date)
  })

  it("leaves the result when the start arrives after it", async () => {
    const service = await seedService()
    await storeRun(getDb(), service.id, RUN_A, success(service.id))
    const before = await rowOf(service.id, RUN_A)

    expect(await storeRun(getDb(), service.id, RUN_A, start(service.id))).toBe("unchanged")

    expect(await rowOf(service.id, RUN_A)).toStrictEqual(before)
  })

  it("leaves everything as it is when the same request arrives again", async () => {
    const service = await seedService()
    for (const request of [start(service.id), success(service.id)]) {
      await storeRun(getDb(), service.id, RUN_A, request)
      const run = await rowOf(service.id, RUN_A)
      const copy = await copies(service.id)

      expect(await storeRun(getDb(), service.id, RUN_A, request)).toBe("unchanged")

      expect(await rowOf(service.id, RUN_A)).toStrictEqual(run)
      expect(await copies(service.id)).toStrictEqual(copy)
    }
  })

  it("keeps the first result when a second one says something else", async () => {
    const service = await seedService()
    await storeRun(getDb(), service.id, RUN_A, success(service.id))

    expect(await storeRun(getDb(), service.id, RUN_A, failure(service.id))).toBe("unchanged")

    expect((await rowOf(service.id, RUN_A)).status).toBe("success")
  })

  it("stores a skip as a row that nothing changes afterwards", async () => {
    const service = await seedService()

    expect(await storeRun(getDb(), service.id, RUN_A, skip(service.id))).toBe("created")
    expect(await storeRun(getDb(), service.id, RUN_A, success(service.id))).toBe("unchanged")
    expect(await storeRun(getDb(), service.id, RUN_A, start(service.id))).toBe("unchanged")

    expect(await rowOf(service.id, RUN_A)).toMatchObject({ status: "skipped", finishedAt: null, resultReceivedAt: null })
  })

  it("does not let a skip replace a running row", async () => {
    const service = await seedService()
    await storeRun(getDb(), service.id, RUN_A, start(service.id))

    expect(await storeRun(getDb(), service.id, RUN_A, skip(service.id))).toBe("unchanged")

    expect((await rowOf(service.id, RUN_A)).status).toBe("running")
  })

  it("stores a partial result that has no history and no snapshots", async () => {
    const service = await seedService()
    const { history: _history, snapshots: _snapshots, ...rest } = rawOf(success(service.id))
    const partial = report({ ...rest, status: "partial", finished_at: "2026-12-24T03:21:40Z", reason: "remove the old snapshots: timeout" })

    await storeRun(getDb(), service.id, RUN_A, partial)

    expect(await rowOf(service.id, RUN_A)).toMatchObject({
      status: "partial",
      reason: "remove the old snapshots: timeout",
      currentBytes: 1000,
      historyFiles: null,
      historyBytes: null,
      snapshotsCount: null,
      snapshotsOldest: null,
      snapshotsNewest: null,
    })
  })

  it("keeps the runs of two services apart when they have the same id", async () => {
    const first = await seedService("first")
    const second = await seedService("second")
    await storeRun(getDb(), first.id, RUN_A, start(first.id))

    expect(await storeRun(getDb(), second.id, RUN_A, failure(second.id))).toBe("created")

    expect((await rowOf(first.id, RUN_A)).status).toBe("running")
    expect((await rowOf(second.id, RUN_A)).status).toBe("failure")
  })

  it("stores no destination when the copy of the configuration does not have the policy", async () => {
    const service = await seedService()
    const body = { ...rawOf(start(service.id)), config: { service: { id: service.id } } }

    await storeRun(getDb(), service.id, RUN_A, report(body))

    expect((await rowOf(service.id, RUN_A)).destination).toBeNull()
  })

  it("stores the largest count that a number holds exactly", async () => {
    const service = await seedService()

    await storeRun(getDb(), service.id, RUN_A, success(service.id, {}, Number.MAX_SAFE_INTEGER))

    expect((await rowOf(service.id, RUN_A)).currentBytes).toBe(Number.MAX_SAFE_INTEGER)
  })

  it("stores one row when the start and the result arrive at the same moment, many times over", async () => {
    const service = await seedService()
    const requests = Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? start(service.id) : success(service.id)))

    await Promise.all(requests.map((request) => storeRun(getDb(), service.id, RUN_A, request)))

    expect(await rows(service.id)).toHaveLength(1)
    expect((await rowOf(service.id, RUN_A)).status).toBe("success")
  })
})

describe("the copy of the configuration that storeRun keeps", () => {
  it("is the copy of the newest run of each host", async () => {
    const service = await seedService()
    await storeRun(getDb(), service.id, RUN_A, start(service.id, { host: "host-a", startedAt: "2026-12-24T03:00:00Z", marker: 1 }))
    await storeRun(getDb(), service.id, RUN_B, start(service.id, { host: "host-a", startedAt: "2026-12-25T03:00:00Z", marker: 2 }))
    await storeRun(getDb(), service.id, "33333333-3333-4333-8333-333333333333", skip(service.id, { host: "host-b", startedAt: "2026-12-20T03:00:00Z", marker: 3 }))

    expect((await copies(service.id)).map((copy) => [copy.host, copy.startedAt.toISOString(), (copy.config as { marker: number }).marker])).toStrictEqual([
      ["host-a", "2026-12-25T03:00:00.000Z", 2],
      ["host-b", "2026-12-20T03:00:00.000Z", 3],
    ])
  })

  it("is not replaced by a request of an older run that arrives late", async () => {
    const service = await seedService()
    await storeRun(getDb(), service.id, RUN_B, start(service.id, { startedAt: "2026-12-25T03:00:00Z", marker: 2 }))

    await storeRun(getDb(), service.id, RUN_A, success(service.id, { startedAt: "2026-12-24T03:00:00Z", marker: 1 }))

    expect((await copies(service.id)).map((copy) => (copy.config as { marker: number }).marker)).toStrictEqual([2])
  })

  it("belongs to the service of the token, so two services with a host of the same name have a copy each", async () => {
    const first = await seedService("first")
    const second = await seedService("second")
    await storeRun(getDb(), first.id, RUN_A, start(first.id, { marker: 1 }))
    await storeRun(getDb(), second.id, RUN_A, start(second.id, { marker: 2 }))

    expect((await copies(first.id)).map((copy) => (copy.config as { marker: number }).marker)).toStrictEqual([1])
    expect((await copies(second.id)).map((copy) => (copy.config as { marker: number }).marker)).toStrictEqual([2])
  })

  it("is stored without a token and without the values of the variables, when something else than zuke sent them", async () => {
    const service = await seedService("a service")
    const sent = {
      service: { id: service.id, label: "a service" },
      server: { url: "https://zuke.example.jp", token: "token-in-a-copy" },
      before: [{ command: ["/bin/true"], env: { TOP: "value-at-the-top" } }],
      policies: [{ name: "daily", before: [{ command: ["/bin/true"], env: { OF_POLICY: "value-of-a-policy" } }], destination: { name: "object-storage", type: "s3" } }],
    }

    await storeRun(getDb(), service.id, RUN_A, report({ ...rawOf(start(service.id)), config: sent }))
    // A newer run of the host replaces the copy, and the copy that replaces it is stored in the same way.
    await storeRun(getDb(), service.id, RUN_B, report({ ...rawOf(start(service.id, { startedAt: "2026-12-25T03:15:00Z" })), config: sent }))

    const [copy] = await copies(service.id)
    expect(copy?.config).toStrictEqual({
      service: { id: service.id, label: "a service" },
      server: { url: "https://zuke.example.jp" },
      before: [{ command: ["/bin/true"], env: { TOP: null } }],
      policies: [{ name: "daily", before: [{ command: ["/bin/true"], env: { OF_POLICY: null } }], destination: { name: "object-storage", type: "s3" } }],
    })
    // The run still says where it copied to.
    expect((await rows(service.id)).map((row) => row.destination)).toStrictEqual(["object-storage", "object-storage"])
  })
})

describe("storeRun, for any order and repetition of the requests", () => {
  type Kind = "skipped" | "running" | "success" | "failure"

  interface Planned {
    host: string
    policy: string
    kind: Kind
    /** Whether the start is among the requests. A run that ended can lose its start on the way. */
    startArrives: boolean
    /** Whether the result is among the requests. A run that ended can lose its result on the way. */
    resultArrives: boolean
  }

  const planned = fc.record<Planned>({
    host: fc.constantFrom("host-a", "host-b"),
    policy: fc.constantFrom("daily", "weekly"),
    kind: fc.constantFrom<Kind>("skipped", "running", "success", "failure"),
    startArrives: fc.boolean(),
    resultArrives: fc.boolean(),
  })

  const idOf = (index: number) => `00000000-0000-4000-8000-${index.toString().padStart(12, "0")}`

  it("stores the same rows as the requests in the order that zuke sent them", async () => {
    await fc.assert(fc.asyncProperty(
      fc.array(planned, { minLength: 1, maxLength: 6 }),
      fc.array(fc.tuple(fc.nat(), fc.nat()), { maxLength: 12 }),
      // One key for each request: six runs send twelve requests at most.
      fc.array(fc.nat(), { minLength: 12, maxLength: 12 }),
      async (plan, repeats, keys) => {
        await emptyDatabase()
        const service = await seedService()

        // Every run starts at a minute of its own, so the newest run of a host is one run.
        const requests: { id: string, report: RunReport }[] = []
        const expectedStatus = new Map<string, string>()
        const newest = new Map<string, number>()
        plan.forEach((item, index) => {
          const sketch = { host: item.host, policy: item.policy, startedAt: new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString(), marker: index }
          const id = idOf(index)
          let arrived = false
          if (item.kind === "skipped") {
            requests.push({ id, report: skip(service.id, sketch) })
            expectedStatus.set(id, "skipped")
            arrived = true
          } else {
            const ended = item.kind !== "running"
            const startArrives = item.startArrives || !ended
            if (startArrives && (!ended || item.resultArrives || item.startArrives)) {
              requests.push({ id, report: start(service.id, sketch) })
              expectedStatus.set(id, "running")
              arrived = true
            }
            if (ended && item.resultArrives) {
              requests.push({ id, report: item.kind === "success" ? success(service.id, sketch, index) : failure(service.id, sketch) })
              expectedStatus.set(id, item.kind)
              arrived = true
            }
          }
          if (arrived) newest.set(item.host, index)
        })

        // The requests in a random order, with some of them sent again.
        const order = requests.map((request, index) => ({ request, key: keys[index] ?? 0 }))
        order.sort((a, b) => a.key - b.key)
        const sequence = order.map((entry) => entry.request)
        for (const [which, where] of repeats) {
          const again = requests[which % requests.length]
          if (again !== undefined) sequence.splice(where % (sequence.length + 1), 0, again)
        }
        for (const request of sequence) await storeRun(getDb(), service.id, request.id, request.report)

        const stored = await rows(service.id)
        expect(new Map(stored.map((row) => [row.id, row.status]))).toStrictEqual(expectedStatus)
        for (const row of stored) {
          const ended = row.status === "success" || row.status === "failure"
          expect(row.resultReceivedAt !== null).toBe(ended)
          expect(row.finishedAt !== null).toBe(ended)
          expect(row.currentBytes !== null).toBe(row.status === "success")
          if (row.status === "success") expect(idOf(row.currentBytes ?? -1)).toBe(row.id)
        }
        expect(new Map((await copies(service.id)).map((copy) => [copy.host, (copy.config as { marker: number }).marker]))).toStrictEqual(newest)
      },
    ), { numRuns: 40 })
  })
})
