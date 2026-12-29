import { createHash } from "node:crypto"

import { asc, eq } from "drizzle-orm"
import fc from "fast-check"
import { beforeEach, describe, expect, it } from "vitest"

import { scanLimits, storeScan } from "~/api/scans.server"
import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { storeTestRun } from "~/db/_runs.server"
import { seedService } from "~/db/_seed.server"
import { event, planChoice, planPolicy, run, service as serviceTable } from "~/db/schema"
import { createDestination, setDestinationClosed } from "~/destinations/destinations.server"
import type { DestinationInput } from "~/destinations/names"

import type { Choice, Command, Plan, Policy } from "./model"
import { MAX_CHOICES, MAX_COMMAND_LINE, MAX_COMMANDS } from "./names"
import { deleteScan, directoriesAt, directoriesUnder, heldByService, quietTimes, readPlan, savePlan, scanOver, scansForPlan } from "./plan.server"

/** Reading, saving and browsing the plan of a service. */
const db = getDb()
const ADMIN = { sub: "sub-admin", accountName: "admin", name: "Admin" }
const BY = { accountName: "owner" }

function registered(name: string): DestinationInput {
  return {
    name,
    label: `label of ${name}`,
    place: { type: "local", path: "/path/to/mount" },
    capacityBytes: null,
    prices: { source: "manual", storageYenPerTibMonth: 1, restoreYenPerTib: 0 },
    description: "",
  }
}

interface Line {
  path: string
  size?: number
  files?: number
  small?: { files: number, size: number }
}

/** Stores a scan result of the directories, with the line of the scanned directory added at the end. */
async function scanned(serviceId: string, sketch: { host?: string, root?: string, at?: string }, lines: (string | Line)[]): Promise<void> {
  const all = [...lines.map((one) => typeof one === "string" ? { path: one } : one)]
  if (!all.some((one) => one.path === ".")) all.push({ path: "." })
  else all.sort((a, b) => Number(a.path === ".") - Number(b.path === "."))
  const text = [
    JSON.stringify({ zuke_scan: 1, zuke_version: "1.2.3", host: sketch.host ?? "host-a", root: sketch.root ?? "/data", scanned_at: sketch.at ?? "2026-12-24T03:15:00Z" }),
    ...all.map((one) => JSON.stringify({
      path: one.path,
      files: one.files ?? 1,
      size: one.size ?? 10,
      changed: { "1d": 1, "7d": 2, "30d": 3 },
      ...(one.small === undefined ? {} : { small: one.small }),
    })),
  ]
  const source = (async function* () {
    for (const line of text) yield await Promise.resolve(line)
  })()
  await storeScan(db, serviceId, source, createHash("sha256").update(text.join("\n")).digest("hex"), scanLimits(10_000))
}

async function scanOf(serviceId: string, root = "/data", host = "host-a") {
  const found = (await scansForPlan(db, serviceId)).find((one) => one.root === root && one.host === host)
  if (found === undefined) throw new Error(`no scan of ${root}`)
  return found
}

function policy(id: string, over: Partial<Policy> = {}): Policy {
  return { id, name: id, everyDays: 1, keepSnapshots: 30, destination: "d1", startMinute: 60, weekday: null, slot: 1, maxRemoved: null, lockFile: "", credentialsFile: "", ...over }
}

function choice(path: string, by: string | null = "p", host = "host-a"): Choice {
  return { host, path, policy: by }
}

/** Saves at the revision that is stored now, and fails the case when the plan is refused. */
async function saved(serviceId: string, draft: Plan) {
  const revision = (await readPlan(db, serviceId))?.revision ?? 0
  expect(await savePlan(db, BY, serviceId, revision, draft)).toStrictEqual({ saved: true })
  const stored = await readPlan(db, serviceId)
  if (stored === null) throw new Error("no plan")
  return stored
}

/** What the screen sends back after it read the stored plan. */
async function draftOf(serviceId: string): Promise<Plan> {
  const stored = await readPlan(db, serviceId)
  if (stored === null) throw new Error("no plan")
  return { policies: stored.policies, choices: stored.choices.map((one) => ({ host: one.host, path: one.path, policy: one.policy })), commands: stored.commands }
}

async function namesOf(serviceId: string): Promise<Record<string, string | null>> {
  const stored = await readPlan(db, serviceId)
  return Object.fromEntries((stored?.choices ?? []).map((one) => [`${one.host}:${one.path}`, one.sourceName]))
}

async function refused(serviceId: string, draft: Plan) {
  const before = await readPlan(db, serviceId)
  const outcome = await savePlan(db, BY, serviceId, before?.revision ?? 0, draft)
  expect(outcome).toMatchObject({ saved: false, stale: false })
  expect(await readPlan(db, serviceId)).toStrictEqual(before)
  return !outcome.saved && !outcome.stale ? outcome.problems : []
}

beforeEach(async () => {
  await emptyDatabase()
  await createDestination(db, ADMIN, registered("d1"))
  await createDestination(db, ADMIN, registered("d2"))
})

describe("directoriesUnder", () => {
  it("gives the directories directly under one, and not those of a name that starts with its name", async () => {
    const service = await seedService()
    await scanned(service.id, {}, ["data/x", "data-old/y", "data/x/deep", "data", "data-old", "dat"])
    const one = await scanOf(service.id)

    const under = await directoriesUnder(db, one, "data", { offset: 0, limit: 100 })

    expect(under.rows.map((row) => [row.relative, row.path, row.children])).toStrictEqual([["data/x", "/data/data/x", 1]])
    expect(under.total).toBe(1)
    expect((await directoriesUnder(db, one, "nothing", { offset: 0, limit: 100 }))).toStrictEqual({ rows: [], total: 0, totalSize: 0 })
  })

  it("keeps two scan results apart, also in the number of children", async () => {
    const service = await seedService()
    await scanned(service.id, { root: "/one" }, ["a/b", "a"])
    await scanned(service.id, { root: "/two" }, ["a/c", "a/d", "a/e", "a"])

    const one = await directoriesUnder(db, await scanOf(service.id, "/one"), ".", { offset: 0, limit: 100 })
    const two = await directoriesUnder(db, await scanOf(service.id, "/two"), ".", { offset: 0, limit: 100 })

    expect(one.rows.map((row) => [row.path, row.children])).toStrictEqual([["/one/a", 1]])
    expect(two.rows.map((row) => [row.path, row.children])).toStrictEqual([["/two/a", 3]])
  })

  it("orders by the bytes of the names, and pages with the total of every directory", async () => {
    const service = await seedService()
    const names = ["b", "a", "B", "A", "_", "10", "9", "é", "あ", "\uFF21", "\u{1F600}"]
    await scanned(service.id, {}, names.map((path, index) => ({ path, size: index + 1 })))
    const one = await scanOf(service.id)
    const byBytes = [...names].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))

    const pages = []
    for (let offset = 0; offset < names.length + 4; offset += 4) pages.push(await directoriesUnder(db, one, ".", { offset, limit: 4 }))

    expect(pages.flatMap((page) => page.rows.map((row) => row.relative))).toStrictEqual(byBytes)
    for (const page of pages) expect([page.total, page.totalSize]).toStrictEqual([names.length, 66])
    expect(pages.at(-1)?.rows).toStrictEqual([])
  })

  it("counts for each row the directories directly under that row, at every level", async () => {
    const names = fc.constantFrom("a", "a-", "ab", "b")
    await fc.assert(fc.asyncProperty(fc.array(fc.array(names, { minLength: 1, maxLength: 3 }), { maxLength: 12 }), async (deep) => {
      await emptyDatabase()
      const service = await seedService()
      const paths = [...new Set(deep.flatMap((one) => one.map((_, index) => one.slice(0, index + 1).join("/"))))]
      await scanned(service.id, {}, paths)
      const one = await scanOf(service.id)
      const parent = (path: string): string => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "."
      const childrenOf = (of: string): number => paths.filter((path) => parent(path) === of).length

      const at = await directoriesAt(db, one, [".", ...paths, "absent"])
      expect(Object.fromEntries(at.map((row) => [row.relative, row.children])))
        .toStrictEqual(Object.fromEntries([".", ...paths].map((path) => [path, childrenOf(path)])))
      for (const above of [".", ...paths]) {
        const under = await directoriesUnder(db, one, above, { offset: 0, limit: 100 })
        expect(under.rows.map((row) => [row.relative, row.children]))
          .toStrictEqual(paths.filter((path) => parent(path) === above).sort().map((path) => [path, childrenOf(path)]))
      }
    }), { numRuns: 20 })
  })

  it.each([
    ["/", "/", "/a"],
    ["/path/to/data/", "/path/to/data", "/path/to/data/a"],
  ])("gives absolute paths for a scanned directory %s", async (root, top, below) => {
    const service = await seedService()
    await scanned(service.id, { root }, ["a"])
    const [one] = await scansForPlan(db, service.id)
    if (one === undefined) throw new Error("no scan")

    expect(one.root).toBe(top)
    expect((await directoriesAt(db, one, ["."]))[0]).toMatchObject({ path: top, children: 1 })
    expect((await directoriesUnder(db, one, ".", { offset: 0, limit: 10 })).rows[0]?.path).toBe(below)
  })

  it("has the small files of a line that counted them, 0 included, and null for one that did not", async () => {
    const service = await seedService()
    await scanned(service.id, {}, [{ path: "counted", small: { files: 1, size: 5 } }, { path: "none", small: { files: 0, size: 0 } }, { path: "old" }])

    const { rows } = await directoriesUnder(db, await scanOf(service.id), ".", { offset: 0, limit: 10 })

    expect(rows.map((row) => [row.relative, row.smallFiles, row.smallBytes])).toStrictEqual([["counted", 1, 5], ["none", 0, 0], ["old", null, null]])
  })
})

describe("scansForPlan", () => {
  it("sets aside the older of two overlapping scans of one host, not across hosts or services", async () => {
    const service = await seedService("mine")
    const other = await seedService("other")
    await scanned(service.id, { root: "/data", at: "2026-12-20T00:00:00Z" }, [])
    await scanned(service.id, { root: "/data/sub", at: "2026-12-21T00:00:00Z" }, [])
    await scanned(service.id, { root: "/data", host: "host-b", at: "2026-12-19T00:00:00Z" }, [])
    await scanned(service.id, { root: "/data-old", at: "2026-12-19T00:00:00Z" }, [])
    await scanned(other.id, { root: "/data", at: "2026-12-25T00:00:00Z" }, [])

    const scans = await scansForPlan(db, service.id)

    expect(scans.map((one) => [one.host, one.root, one.asideFor])).toStrictEqual([
      ["host-a", "/data", "/data/sub"],
      ["host-a", "/data-old", null],
      ["host-a", "/data/sub", null],
      ["host-b", "/data", null],
    ])
    expect(scanOver(scans, "host-a", "/data/x")).toBeUndefined()
    expect(scanOver(scans, "host-a", "/data/sub/x")?.root).toBe("/data/sub")
    expect(scanOver(scans, "host-c", "/data")).toBeUndefined()
  })
})

describe("savePlan and readPlan", () => {
  it("is null before the first save, which needs revision 0, and each save adds 1", async () => {
    const service = await seedService()
    const empty = { policies: [], choices: [], commands: [] }

    expect(await readPlan(db, service.id)).toBeNull()
    expect(await savePlan(db, BY, service.id, 1, empty)).toStrictEqual({ saved: false, stale: true })
    expect(await readPlan(db, service.id)).toBeNull()

    expect((await saved(service.id, empty)).revision).toBe(1)
    const second = await saved(service.id, empty)
    expect(second.revision).toBe(2)
    expect(second.savedByName).toBe("owner")
    expect(Math.abs(second.savedAt.getTime() - Date.now())).toBeLessThan(60_000)
  })

  it("refuses a save with an old revision and changes nothing", async () => {
    const service = await seedService()
    await saved(service.id, { policies: [policy("p")], choices: [], commands: [] })
    const before = await readPlan(db, service.id)

    for (const revision of [0, 2]) {
      expect(await savePlan(db, BY, service.id, revision, { policies: [], choices: [], commands: [] })).toStrictEqual({ saved: false, stale: true })
    }
    expect(await readPlan(db, service.id)).toStrictEqual(before)
  })

  it.each([0, 1])("saves exactly one of two saves at the same moment from revision %i", async (from) => {
    const service = await seedService()
    if (from === 1) await saved(service.id, { policies: [], choices: [], commands: [] })

    const outcomes = await Promise.all(["x", "y"].map((name) => savePlan(db, BY, service.id, from, { policies: [policy(name)], choices: [], commands: [] })))

    expect(outcomes.filter((one) => one.saved)).toHaveLength(1)
    expect(outcomes.filter((one) => !one.saved)).toStrictEqual([{ saved: false, stale: true }])
    const stored = await readPlan(db, service.id)
    expect([stored?.revision, stored?.policies.length]).toStrictEqual([from + 1, 1])
  })

  it.each<[string, Plan]>([
    ["nine policies", { policies: Array.from({ length: 9 }, (_, i) => policy(`p${i}`, { slot: i + 1 })), choices: [], commands: [] }],
    ["too many choices", { policies: [], choices: Array.from({ length: MAX_CHOICES + 1 }, (_, i) => choice(`/data/${i}`, null)), commands: [] }],
    ["a bad name", { policies: [policy("p", { name: "a b" })], choices: [], commands: [] }],
    ["two names", { policies: [policy("p"), policy("q", { name: "p", slot: 2 })], choices: [], commands: [] }],
    ["two slots", { policies: [policy("p"), policy("q")], choices: [], commands: [] }],
    ["two ids", { policies: [policy("p"), policy("p", { name: "q", slot: 2 })], choices: [], commands: [] }],
    ["every 32 days", { policies: [policy("p", { everyDays: 32 })], choices: [], commands: [] }],
    ["every 1.5 days", { policies: [policy("p", { everyDays: 1.5 })], choices: [], commands: [] }],
    ["no snapshot", { policies: [policy("p", { keepSnapshots: 0 })], choices: [], commands: [] }],
    ["minute 1440", { policies: [policy("p", { startMinute: 1440 })], choices: [], commands: [] }],
    ["weekly with no weekday", { policies: [policy("p", { everyDays: 7 })], choices: [], commands: [] }],
    ["daily with a weekday", { policies: [policy("p", { weekday: 1 })], choices: [], commands: [] }],
    ["copies with no destination", { policies: [policy("p", { destination: null })], choices: [choice("/data/a")], commands: [] }],
    ["two hosts in a policy", { policies: [policy("p")], choices: [choice("/data/a"), choice("/data/a", "p", "host-b")], commands: [] }],
    ["a path with ..", { policies: [policy("p")], choices: [choice("/data/../a")], commands: [] }],
    ["a directory twice", { policies: [policy("p")], choices: [choice("/data/a"), choice("/data/a", null)], commands: [] }],
    ["a policy that is not there", { policies: [policy("p")], choices: [choice("/data/a", "q")], commands: [] }],
  ])("writes nothing for %s", async (_what, draft) => {
    const service = await seedService()
    await scanned(service.id, {}, ["a"])
    await scanned(service.id, { host: "host-b" }, ["a"])

    expect(await refused(service.id, draft)).not.toHaveLength(0)
    expect(await db.select().from(planPolicy)).toHaveLength(0)
  })

  it("refuses a destination that nobody registered", async () => {
    const service = await seedService()

    expect(await refused(service.id, { policies: [policy("p", { destination: "nowhere" })], choices: [], commands: [] })).toMatchObject([{ policy: "p" }])
  })

  it("refuses a closed destination for a new policy and for a change to it, and keeps it for a policy that had it", async () => {
    const service = await seedService()
    const stored = await saved(service.id, { policies: [policy("had"), policy("other", { destination: "d2", slot: 2 })], choices: [], commands: [] })
    await setDestinationClosed(db, ADMIN, "d1", true)
    const [had, other] = stored.policies
    if (had === undefined || other === undefined) throw new Error("no policies")

    expect(await refused(service.id, { policies: [had, other, policy("new", { slot: 3 })], choices: [], commands: [] })).toMatchObject([{ policy: "new" }])
    expect(await refused(service.id, { policies: [had, { ...other, destination: "d1" }], choices: [], commands: [] })).toMatchObject([{ policy: other.id }])
    expect((await saved(service.id, { policies: [{ ...had, name: "renamed" }, other], choices: [], commands: [] })).policies[0]?.destination).toBe("d1")
  })

  it("refuses a new choice for a directory that no scan result in use has", async () => {
    const service = await seedService()
    await scanned(service.id, { root: "/data", at: "2026-12-20T00:00:00Z" }, ["a", "sub"])
    await scanned(service.id, { root: "/data/sub", at: "2026-12-21T00:00:00Z" }, ["x"])

    for (const [path, host] of [["/data/a", "host-a"], ["/data/sub/y", "host-a"], ["/elsewhere", "host-a"], ["/data/sub/x", "host-z"], ["/data", "host-a"]] as const) {
      expect(await refused(service.id, { policies: [policy("p")], choices: [choice(path, "p", host)], commands: [] })).toMatchObject([{ directory: { host, path } }])
    }
    await saved(service.id, { policies: [policy("p")], choices: [choice("/data/sub/x"), choice("/data/sub")], commands: [] })
  })

  it("answers a path with a NUL character with a problem and not an error", async () => {
    const service = await seedService()
    await scanned(service.id, {}, ["a"])

    expect(await savePlan(db, BY, service.id, 0, { policies: [policy("p")], choices: [choice("/data/a\u0000b")], commands: [] }))
      .toMatchObject({ saved: false, stale: false })
  })

  it("keeps a choice that the plan had when its scan result is removed or does not have it any more", async () => {
    const service = await seedService()
    await scanned(service.id, {}, ["a", "b"])
    await saved(service.id, { policies: [policy("p")], choices: [choice("/data/a")], commands: [] })

    await scanned(service.id, { at: "2026-12-25T00:00:00Z" }, ["b"])
    expect((await saved(service.id, await draftOf(service.id))).choices.map((one) => one.path)).toStrictEqual(["/data/a"])

    expect(await deleteScan(db, service.id, (await scanOf(service.id)).id)).toBe(true)
    expect((await saved(service.id, await draftOf(service.id))).choices.map((one) => one.path)).toStrictEqual(["/data/a"])
    expect(await namesOf(service.id)).toStrictEqual({ "host-a:/data/a": "a" })
  })

  it("does not store the choices that say what the directory above says", async () => {
    const service = await seedService()
    await scanned(service.id, {}, ["a/b/c", "a/b", "a", "z"])

    const stored = await saved(service.id, {
      policies: [policy("p")],
      choices: [choice("/data/a/b/c"), choice("/data/a"), choice("/data/a/b"), choice("/data/z", null)],
      commands: [],
    })

    expect(stored.choices.map((one) => one.path)).toStrictEqual(["/data/a"])
  })

  it("names the sources after their paths under the scanned directory", async () => {
    const service = await seedService()
    await scanned(service.id, { root: "/srv/repo" }, ["runs/2025", "runs", "a b", "保存\u{1F600}"])
    await scanned(service.id, { root: "/srv/whole" }, [])

    await saved(service.id, {
      policies: [policy("p")],
      choices: ["/srv/repo/runs/2025", "/srv/repo/a b", "/srv/repo/保存\u{1F600}", "/srv/whole"].map((path) => choice(path)),
      commands: [],
    })

    expect(await namesOf(service.id)).toStrictEqual({
      "host-a:/srv/repo/runs/2025": "runs-2025",
      "host-a:/srv/repo/a b": "a_b",
      "host-a:/srv/repo/保存\u{1F600}": "___",
      "host-a:/srv/whole": "whole",
    })
  })

  it("gives two directories of one name different names, by host and then by path, across hosts", async () => {
    const service = await seedService()
    await scanned(service.id, { root: "/one" }, ["x"])
    await scanned(service.id, { root: "/two" }, ["x"])
    await scanned(service.id, { root: "/one", host: "host-0" }, ["x"])

    await saved(service.id, {
      policies: [policy("p"), policy("q", { slot: 2 })],
      choices: [choice("/two/x"), choice("/one/x"), choice("/one/x", "q", "host-0")],
      commands: [],
    })

    expect(await namesOf(service.id)).toStrictEqual({ "host-0:/one/x": "x", "host-a:/one/x": "x-2", "host-a:/two/x": "x-3" })
  })

  it("keeps the name of a directory across saves, renames, moves and newcomers, and gives none to one that is not copied", async () => {
    const service = await seedService()
    await scanned(service.id, { root: "/z" }, ["x"])
    await scanned(service.id, { root: "/a" }, ["x", "y"])
    await saved(service.id, { policies: [policy("p")], choices: [choice("/z/x")], commands: [] })

    const draft = await draftOf(service.id)
    const [first] = draft.policies
    if (first === undefined) throw new Error("no policy")
    await saved(service.id, {
      policies: [{ ...first, name: "renamed" }, policy("q", { slot: 2 })],
      choices: [choice("/z/x", "q"), choice("/a/x", first.id), choice("/a", first.id), choice("/a/y", null)],
      commands: [],
    })

    expect(await namesOf(service.id)).toStrictEqual({ "host-a:/z/x": "x", "host-a:/a": "a", "host-a:/a/y": null })
    // "/a/x" repeats "/a", so it is no source of its own.
    const again = await draftOf(service.id)
    await saved(service.id, { policies: again.policies, choices: [...again.choices, choice("/a/x", again.policies[1]?.id ?? "")], commands: [] })
    expect(await namesOf(service.id)).toStrictEqual({ "host-a:/z/x": "x", "host-a:/a": "a", "host-a:/a/y": null, "host-a:/a/x": "x-2" })
  })

  it("refuses a draft that names one stored policy twice, by ids that differ in their case", async () => {
    const service = await seedService()
    const stored = await saved(service.id, { policies: [policy("p")], choices: [], commands: [] })
    const [p] = stored.policies
    if (p === undefined) throw new Error("no policy")
    // An id is a UUID, which the database compares without its case. One made of digits alone has no other case.
    const twin = { ...p, id: p.id.toUpperCase() === p.id ? p.id : p.id.toUpperCase(), name: "q", slot: 2 }
    expect(twin.id).not.toBe(p.id)

    expect(await refused(service.id, { policies: [p, twin], choices: [], commands: [] })).toHaveLength(1)
  })

  it("keeps the ids of the policies, swaps their names and slots, and removes a policy with its choices", async () => {
    const service = await seedService()
    await scanned(service.id, {}, ["a", "b"])
    const first = await saved(service.id, {
      policies: [policy("p"), policy("q", { slot: 2 })],
      choices: [choice("/data/a", "p"), choice("/data/b", "q")],
      commands: [],
    })
    const [p, q] = first.policies
    if (p === undefined || q === undefined) throw new Error("no policies")

    const second = await saved(service.id, {
      policies: [{ ...p, name: "q", slot: 2 }, { ...q, name: "p", slot: 1 }],
      choices: (await draftOf(service.id)).choices,
      commands: [],
    })
    expect(second.policies).toStrictEqual([{ ...p, name: "q", slot: 2 }, { ...q, name: "p", slot: 1 }])
    expect(second.choices).toStrictEqual(first.choices)

    const third = await saved(service.id, { policies: second.policies.slice(1), choices: [choice("/data/b", q.id)], commands: [] })
    expect(third.policies.map((one) => one.id)).toStrictEqual([q.id])
    expect(await db.select().from(planChoice)).toHaveLength(1)
  })

  it("records no operation", async () => {
    const service = await seedService()
    const before = await db.select().from(event).orderBy(asc(event.id))

    await saved(service.id, { policies: [policy("p")], choices: [], commands: [] })

    expect(await db.select().from(event).orderBy(asc(event.id))).toStrictEqual(before)
  })

  it("keeps the plans of two services apart, also when one sends the ids of the other", async () => {
    const mine = await seedService("mine")
    const theirs = await seedService("theirs")
    await scanned(theirs.id, {}, ["a"])
    await saved(theirs.id, { policies: [policy("p")], choices: [choice("/data/a")], commands: [] })
    const before = await readPlan(db, theirs.id)
    const stolen = await draftOf(theirs.id)

    expect(await readPlan(db, mine.id)).toBeNull()
    // Nothing of the scan results of the other service makes a directory mine.
    expect(await refused(mine.id, stolen)).not.toHaveLength(0)
    const stored = await saved(mine.id, { policies: stolen.policies, choices: [], commands: [] })

    expect(stored.policies[0]?.id).not.toBe(stolen.policies[0]?.id)
    expect(await readPlan(db, theirs.id)).toStrictEqual(before)
  })
})

describe("deleteScan", () => {
  it("removes a scan result of the service only, and leaves the choices", async () => {
    const mine = await seedService("mine")
    const theirs = await seedService("theirs")
    await scanned(mine.id, {}, ["a"])
    await scanned(theirs.id, {}, ["a"])
    await saved(mine.id, { policies: [policy("p")], choices: [choice("/data/a")], commands: [] })

    for (const id of [(await scanOf(theirs.id)).id, "", "x", "' or 1=1 --", "00000000-0000-4000-8000-000000000000"]) {
      expect(await deleteScan(db, mine.id, id)).toBe(false)
    }
    expect(await scansForPlan(db, theirs.id)).toHaveLength(1)
    expect(await deleteScan(db, mine.id, (await scanOf(mine.id)).id.toUpperCase())).toBe(true)
    expect(await scansForPlan(db, mine.id)).toStrictEqual([])
    expect((await readPlan(db, mine.id))?.choices).toHaveLength(1)
  })
})

describe("heldByService", () => {
  async function ran(serviceId: string, minute: number, over: { host?: string, policy?: string, to?: string, status?: "success" | "failure" | "partial", current?: number, history?: number | null }) {
    const name = over.policy ?? "daily"
    await storeTestRun(serviceId, {
      minute,
      status: over.status ?? "success",
      host: over.host,
      policy: name,
      policies: [{ name, destination: { name: over.to ?? "d1" } }],
      currentBytes: over.current,
      historyBytes: over.history,
    })
  }

  it("is the newest run with both sizes of each host, policy and destination of the service", async () => {
    const service = await seedService("mine")
    const other = await seedService("other")
    await ran(service.id, 1, { current: 100, history: 1 })
    await ran(service.id, 2, { current: 200, history: 2 })
    await ran(service.id, 3, { status: "partial", current: 900, history: null })
    await ran(service.id, 4, { status: "failure" })
    await ran(service.id, 5, { host: "host-b", current: 10, history: 0 })
    await ran(service.id, 6, { policy: "weekly", current: 20, history: 0 })
    await ran(service.id, 7, { to: "d2", current: 30, history: 0 })
    await ran(other.id, 8, { current: 5000 })
    await ran(service.id, 9, { policy: "none", status: "failure" })

    const held = await heldByService(db, service.id)

    expect(held.map((one) => [one.host, one.policy, one.destination, one.bytes]).sort()).toStrictEqual([
      ["host-a", "daily", "d1", 202],
      ["host-a", "daily", "d2", 30],
      ["host-a", "weekly", "d1", 20],
      ["host-b", "daily", "d1", 10],
    ])
  })
})

describe("quietTimes", () => {
  async function planned(label: string, over: Partial<Policy> = {}, copies = true): Promise<string> {
    const service = await seedService(label)
    await scanned(service.id, {}, ["a"])
    await saved(service.id, { policies: [policy("daily", over)], choices: copies ? [choice("/data/a", "daily")] : [], commands: [] })
    return service.id
  }

  async function took(serviceId: string, minute: number, minutes: number, status: "success" | "failure" = "success") {
    const id = await storeTestRun(serviceId, { minute, status, policy: "daily" })
    const startedAt = new Date(Date.UTC(2026, 11, 1, 0, minute))
    await db.update(run).set({ finishedAt: new Date(startedAt.getTime() + minutes * 60_000) }).where(eq(run.id, id))
  }

  async function busyAt(destination = "d1"): Promise<number[] | undefined> {
    const asker = await seedService("asker")
    return (await quietTimes(db, asker.id)).byDestination[destination]?.busySlots
  }

  it("counts the policies of other services, per destination, for 30 minutes while there is no result", async () => {
    const one = await planned("one")

    expect(await busyAt("d1")).toStrictEqual([2])
    expect(await busyAt("d2")).toBeUndefined()
    const own = await quietTimes(db, one)
    expect(own.byDestination).toStrictEqual({})
    expect(own.free.busySlots).toStrictEqual([])
  })

  it("does not count an ended service, a policy with no directory, or one with no destination", async () => {
    const ended = await planned("ended")
    await db.update(serviceTable).set({ endedAt: new Date() }).where(eq(serviceTable.id, ended))
    await planned("copies nothing", {}, false)
    await planned("no destination", { destination: null }, false)
    const asker = await seedService("asker")

    const times = await quietTimes(db, asker.id)

    expect(times.byDestination).toStrictEqual({})
    expect(times.free.busySlots).toStrictEqual([])
    expect(times.free.quietSlots).toHaveLength(12)
  })

  it("takes the length of a run from the median of the newest 10 successful runs", async () => {
    const one = await planned("one")
    for (let i = 0; i < 10; i++) await took(one, i + 1, 30)
    for (let i = 0; i < 10; i++) await took(one, i + 100, i < 6 ? 90 : 30)
    for (let i = 0; i < 12; i++) await took(one, i + 200, 600, "failure")

    expect(await busyAt()).toStrictEqual([2, 3, 4])
  })

  it("counts a policy that runs every 7 days as a seventh", async () => {
    for (let i = 0; i < 6; i++) await planned(`weekly ${i}`, { everyDays: 7, weekday: 0 })
    expect(await busyAt()).toStrictEqual([])

    await planned("weekly 6", { everyDays: 7, weekday: 0 })
    expect(await busyAt()).toStrictEqual([2])
  })
})

function command(id: string, by: string | null = null, over: Partial<Command> = {}): Command {
  return { id, policy: by, line: `run ${id}`, cwd: "", env: "", timeout: "", ...over }
}

/** The commands as `policy name: line`, which does not depend on the ids that the database makes. */
function linesOf(stored: { commands: Command[], policies: Policy[] }): [string | null, string][] {
  const names = new Map(stored.policies.map((one) => [one.id, one.name]))
  return stored.commands.map((one) => [one.policy === null ? null : names.get(one.policy) ?? "?", one.line])
}

describe("the commands of a saved plan", () => {
  const two = [policy("new-1", { name: "first" }), policy("new-2", { name: "second", slot: 2 })]

  it("come back in the order that they run in, whatever order they were sent in", async () => {
    const service = await seedService()

    const stored = await saved(service.id, {
      policies: two,
      choices: [],
      commands: [
        command("e", "new-2", { line: "second a" }),
        command("d", "new-1", { line: "first a" }),
        command("c", null, { line: "every b" }),
        command("b", "new-2", { line: "second b" }),
        command("a", null, { line: "every a" }),
        command("f", "new-1", { line: "first b" }),
      ],
    })

    expect(linesOf(stored)).toStrictEqual([
      [null, "every b"],
      [null, "every a"],
      ["first", "first a"],
      ["first", "first b"],
      ["second", "second a"],
      ["second", "second b"],
    ])
    expect(new Set(stored.commands.map((one) => one.id)).size).toBe(6)
  })

  it("keeps the order and the policies when the plan that was read is saved again", async () => {
    const service = await seedService()
    const first = await saved(service.id, { policies: two, choices: [], commands: [command("a", "new-2"), command("b", "new-1"), command("c")] })

    const second = await saved(service.id, await draftOf(service.id))

    expect(second.commands).toStrictEqual(first.commands)
    expect(second.policies).toStrictEqual(first.policies)
  })

  it("follow the new order of the policies", async () => {
    const service = await seedService()
    await saved(service.id, { policies: two, choices: [], commands: [command("a", "new-1"), command("b", "new-2")] })
    const draft = await draftOf(service.id)

    const stored = await saved(service.id, { ...draft, policies: [...draft.policies].reverse() })

    expect(linesOf(stored)).toStrictEqual([["second", "run b"], ["first", "run a"]])
  })

  it("are under the real id of a policy that the draft names by a made-up id", async () => {
    const service = await seedService()

    const stored = await saved(service.id, { policies: two, choices: [], commands: [command("new-1", "new-1")] })

    const [first] = stored.policies
    expect(first?.id).not.toBe("new-1")
    expect(stored.commands.map((one) => one.policy)).toStrictEqual([first?.id])
  })

  it("go away with their policy, and stay with a policy that gets another name", async () => {
    const service = await seedService()
    await saved(service.id, { policies: two, choices: [], commands: [command("a"), command("b", "new-1"), command("c", "new-2")] })
    const draft = await draftOf(service.id)
    const [first, second] = draft.policies
    if (first === undefined || second === undefined) throw new Error("no policies")

    const renamed = await saved(service.id, { ...draft, policies: [{ ...first, name: "renamed" }, second] })
    expect(linesOf(renamed)).toStrictEqual([[null, "run a"], ["renamed", "run b"], ["second", "run c"]])

    const removed = await saved(service.id, { policies: [second], choices: [], commands: renamed.commands.filter((one) => one.policy !== first.id) })
    expect(linesOf(removed)).toStrictEqual([[null, "run a"], ["second", "run c"]])
  })

  it("are refused when they name a policy that the save removes", async () => {
    const service = await seedService()
    await saved(service.id, { policies: two, choices: [], commands: [command("a", "new-1")] })
    const draft = await draftOf(service.id)

    expect(await refused(service.id, { ...draft, policies: draft.policies.slice(1) })).not.toHaveLength(0)
  })

  it.each<[string, Partial<Command>]>([
    ["quotes, backslashes and dollars", { line: `pg_dump "$DB" | gzip > '/a b/c\\d.gz' && echo \\$HOME \`date\` $(id); true #x` }],
    ["characters outside ASCII", { line: "echo 保存 \u{1F600} é \u2028 \uFEFF end" }],
    ["spaces around the line and a tab in it", { line: "  true\t;  " }],
    ["the longest line", { line: "x".repeat(MAX_COMMAND_LINE) }],
    ["several lines of variables", { env: "A=1\nB= two = 2 \n\nC=\"$x\\\\\"\r\nD=保存\n", cwd: "/srv/a b/保存", timeout: "1h30m" }],
    ["the longest text of variables", { env: `A=${"v".repeat(MAX_COMMAND_LINE - 2)}` }],
  ])("keeps %s as it was typed", async (_what, over) => {
    const service = await seedService()

    const stored = await saved(service.id, { policies: two, choices: [], commands: [command("a", null, over), command("a2", "new-1", { line: "run a", ...over })] })

    const { id: _id, policy: _policy, ...typed } = command("a", null, over)
    expect(stored.commands.map(({ id: _other, policy: _of, ...rest }) => rest)).toStrictEqual([typed, typed])
  })

  it("keeps any line that the screen can send", async () => {
    const line = fc.string({ unit: "binary", minLength: 1, maxLength: 80 })
      .filter((text) => text.trim() !== "" && !/[\r\n]/.test(text) && !text.includes("\u0000") && text.isWellFormed())
    await fc.assert(fc.asyncProperty(fc.array(line, { minLength: 1, maxLength: 4 }), async (lines) => {
      await emptyDatabase()
      const service = await seedService()

      const stored = await saved(service.id, { policies: [], choices: [], commands: lines.map((one, index) => command(`new-${index}`, null, { line: one })) })

      expect(stored.commands.map((one) => one.line)).toStrictEqual(lines)
    }), { numRuns: 25 })
  })

  it("takes the most commands that a plan can have", async () => {
    const service = await seedService()

    const stored = await saved(service.id, { policies: [], choices: [], commands: Array.from({ length: MAX_COMMANDS }, (_, index) => command(`new-${index}`)) })

    expect(stored.commands.map((one) => one.line)).toStrictEqual(Array.from({ length: MAX_COMMANDS }, (_, index) => `run new-${index}`))
  })
})

describe("saving a wrong command or a wrong value of a policy", () => {
  const good = policy("p")

  it.each<[string, Plan]>([
    ...([
      ["an empty line", { line: "" }],
      ["a line of spaces", { line: "  \t " }],
      ["a line with a newline", { line: "a\nb" }],
      ["a line with a carriage return", { line: "a\rb" }],
      ["a line that is too long", { line: "x".repeat(MAX_COMMAND_LINE + 1) }],
      ["a relative directory", { cwd: "srv" }],
      ["a directory with a newline", { cwd: "/srv\n" }],
      ["a variable with no =", { env: "A" }],
      ["a variable with a bad name", { env: "1A=x" }],
      ["a variable twice", { env: "A=1\nA=2" }],
      ["variables that are too long", { env: `A=${"v".repeat(MAX_COMMAND_LINE)}` }],
      ["a time of zero", { timeout: "0s" }],
      ["a time with no unit", { timeout: "30" }],
    ] satisfies [string, Partial<Command>][]).map(([what, over]): [string, Plan] => [what, { policies: [good], choices: [], commands: [command("c", null, over)] }]),
    ["too many commands", { policies: [], choices: [], commands: Array.from({ length: MAX_COMMANDS + 1 }, (_, index) => command(`c${index}`)) }],
    ["two commands of one id", { policies: [good], choices: [], commands: [command("c"), command("c", "p")] }],
    ["a command of a policy that is not there", { policies: [good], choices: [], commands: [command("c", "q")] }],
    ...([
      ["101 percent", { maxRemoved: 101 }],
      ["-1 percent", { maxRemoved: -1 }],
      ["1.5 percent", { maxRemoved: 1.5 }],
      ["a relative lock file", { lockFile: "a.lock" }],
      ["a relative key file", { credentialsFile: "key" }],
    ] satisfies [string, Partial<Policy>][]).map(([what, over]): [string, Plan] => [what, { policies: [{ ...good, ...over }], choices: [], commands: [] }]),
  ])("stores nothing for %s, and the revision stays", async (_what, draft) => {
    const service = await seedService()
    await saved(service.id, { policies: [policy("kept")], choices: [], commands: [command("kept")] })

    // `refused` also compares the whole stored plan, with its revision, before and after.
    expect(await refused(service.id, draft)).not.toHaveLength(0)
    expect((await readPlan(db, service.id))?.revision).toBe(1)
  })
})

describe("the values of a policy that its row shows when it is open", () => {
  beforeEach(async () => {
    await createDestination(db, ADMIN, { ...registered("s3"), place: { type: "s3", endpoint: "https://s3.example.jp", bucket: "b", prefix: null, region: null, storageClass: null } })
    await createDestination(db, ADMIN, { ...registered("remote"), place: { type: "remote", host: "backup", path: "/srv/backup" } })
  })

  it.each([0, 1, 50, 100, null])("stores a limit of %s of the files that a run removes", async (maxRemoved) => {
    const service = await seedService()

    const stored = await saved(service.id, { policies: [policy("p", { maxRemoved })], choices: [], commands: [] })

    expect(stored.policies[0]?.maxRemoved).toBe(maxRemoved)
    expect((await saved(service.id, await draftOf(service.id))).policies[0]?.maxRemoved).toBe(maxRemoved)
  })

  it("stores the lock file, and takes it away again", async () => {
    const service = await seedService()
    const lockFile = "/var/lock/a b/保存 $x.lock"

    const stored = await saved(service.id, { policies: [policy("p", { lockFile })], choices: [], commands: [] })
    expect(stored.policies[0]?.lockFile).toBe(lockFile)

    const draft = await draftOf(service.id)
    const after = await saved(service.id, { ...draft, policies: draft.policies.map((one) => ({ ...one, lockFile: "" })) })
    expect(after.policies[0]?.lockFile).toBe("")
  })

  it.each([
    ["s3", "/etc/zuke/key"],
    ["remote", ""],
    ["d1", ""],
    [null, ""],
  ])("stores the key file of a policy of the destination %s as %j", async (destination, kept) => {
    const service = await seedService()

    const stored = await saved(service.id, { policies: [policy("p", { destination, credentialsFile: "/etc/zuke/key" })], choices: [], commands: [] })

    expect(stored.policies[0]?.credentialsFile).toBe(kept)
  })

  it("drops the key file when the policy changes from s3 to local, and does not bring it back", async () => {
    const service = await seedService()
    await saved(service.id, { policies: [policy("p", { destination: "s3", credentialsFile: "/etc/zuke/key" })], choices: [], commands: [] })
    const draft = await draftOf(service.id)

    const local = await saved(service.id, { ...draft, policies: draft.policies.map((one) => ({ ...one, destination: "d1" })) })
    expect(local.policies[0]?.credentialsFile).toBe("")

    const again = await draftOf(service.id)
    const back = await saved(service.id, { ...again, policies: again.policies.map((one) => ({ ...one, destination: "s3" })) })
    expect(back.policies[0]?.credentialsFile).toBe("")
  })

  it("keeps the values of each policy with that policy", async () => {
    const service = await seedService()

    const stored = await saved(service.id, {
      policies: [
        policy("p", { destination: "s3", maxRemoved: 10, lockFile: "/p.lock", credentialsFile: "/p.key" }),
        policy("q", { slot: 2, destination: "s3", maxRemoved: null, lockFile: "", credentialsFile: "" }),
      ],
      choices: [],
      commands: [],
    })

    expect(stored.policies.map((one) => [one.name, one.maxRemoved, one.lockFile, one.credentialsFile])).toStrictEqual([
      ["p", 10, "/p.lock", "/p.key"],
      ["q", null, "", ""],
    ])
  })
})
