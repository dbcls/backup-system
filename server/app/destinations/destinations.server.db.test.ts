import { asc, eq } from "drizzle-orm"
import { beforeEach, describe, expect, it } from "vitest"

import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { storeTestRun } from "~/db/_runs.server"
import { seedService } from "~/db/_seed.server"
import { destination, event } from "~/db/schema"
import { savePlan } from "~/plan/plan.server"

import { createDestination, deleteDestination, destinationLabels, findDestination, hasRuns, isInUse, isPlanned, listDestinations, setDestinationClosed, updateDestination } from "./destinations.server"
import { type DestinationInput, TIB } from "./names"

/** Registering and changing a destination, and what each operation records. */
const db = getDb()

const ADMIN = { sub: "sub-admin", accountName: "admin", name: "Admin" }

const S3: DestinationInput = {
  name: "object-storage",
  label: "Object storage",
  place: { type: "s3", endpoint: "https://s3.example.jp", bucket: "zuke", prefix: "backup/zuke", region: null, storageClass: null },
  capacityBytes: 100 * TIB,
  prices: { source: "manual", storageYenPerTibMonth: 300, restoreYenPerTib: 0 },
  description: "ask an administrator for a key",
}

const AWS: DestinationInput = {
  name: "aws-ir",
  label: "AWS (IR)",
  place: { type: "s3", endpoint: "https://s3.ap-northeast-1.amazonaws.com", bucket: "zuke", prefix: null, region: "ap-northeast-1", storageClass: "GLACIER_IR" },
  capacityBytes: null,
  prices: { source: "aws" },
  description: "",
}

const REMOTE: DestinationInput = {
  name: "other-host",
  label: "Another host",
  place: { type: "remote", host: "zuke-backup", path: "/path/to/backup" },
  capacityBytes: 50 * TIB,
  prices: { source: "manual", storageYenPerTibMonth: 0, restoreYenPerTib: 0 },
  description: "",
}

const LOCAL: DestinationInput = {
  name: "mounted",
  label: "A mounted path",
  place: { type: "local", path: "/path/to/mount" },
  capacityBytes: 0.5 * TIB,
  prices: { source: "manual", storageYenPerTibMonth: 12.5, restoreYenPerTib: 0.25 },
  description: "line one\nline two",
}

/** The records in the order they were written, without the id, the time and the actor. */
async function recorded() {
  const rows = await db.select().from(event).orderBy(asc(event.occurredAt), asc(event.id))
  return rows.map((row) => ({ action: row.action, subjectType: row.subjectType, subjectId: row.subjectId, detail: row.detail }))
}

/** A destination as an input describes it: what was stored, without the times. */
async function stored(name: string): Promise<DestinationInput | null> {
  const found = await findDestination(db, name)
  if (found === null) return null
  const { closedAt: _closedAt, createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = found
  return rest
}

beforeEach(async () => {
  await emptyDatabase()
})

describe("createDestination", () => {
  it.each([S3, AWS, REMOTE, LOCAL])("stores what $name was registered with, and reads it back", async (input) => {
    expect(await createDestination(db, ADMIN, input)).toBe("created")

    expect(await stored(input.name)).toStrictEqual(input)
  })

  it("leaves the columns of the other types and of the other price source empty", async () => {
    await createDestination(db, ADMIN, REMOTE)
    await createDestination(db, ADMIN, AWS)

    const rows = await db.select().from(destination).orderBy(asc(destination.name))
    expect(rows.map((row) => [row.name, row.endpoint, row.bucket, row.prefix, row.region, row.storageClass, row.host, row.path, row.storageYenPerTibMonth, row.restoreYenPerTib])).toStrictEqual([
      ["aws-ir", "https://s3.ap-northeast-1.amazonaws.com", "zuke", null, "ap-northeast-1", "GLACIER_IR", null, null, null, null],
      ["other-host", null, null, null, null, null, "zuke-backup", "/path/to/backup", 0, 0],
    ])
  })

  it("records the registration with the label and the type", async () => {
    await createDestination(db, ADMIN, S3)

    expect(await recorded()).toStrictEqual([{
      action: "register-destination",
      subjectType: "destination",
      subjectId: "object-storage",
      detail: { label: "Object storage", type: "s3" },
    }])
    const [row] = await db.select().from(event)
    expect([row?.actorSub, row?.actorAccountName, row?.actorName]).toStrictEqual(["sub-admin", "admin", "Admin"])
  })

  it("refuses a name that a destination has, and changes and records nothing", async () => {
    await createDestination(db, ADMIN, S3)

    expect(await createDestination(db, ADMIN, { ...REMOTE, name: S3.name })).toBe("taken")

    expect(await stored(S3.name)).toStrictEqual(S3)
    expect(await recorded()).toHaveLength(1)
  })

  it("takes names that differ only in case as two destinations", async () => {
    await createDestination(db, ADMIN, S3)

    expect(await createDestination(db, ADMIN, { ...S3, name: "Object-Storage" })).toBe("created")
  })
})

describe("the checks of the table", () => {
  const row = { name: "x", label: "x", type: "s3" as const, endpoint: "https://s3.example.jp", bucket: "b", priceSource: "manual" as const, storageYenPerTibMonth: 0, restoreYenPerTib: 0 }

  it.each([
    ["an s3 destination with no endpoint", { ...row, endpoint: null }],
    ["an s3 destination with a host", { ...row, host: "h" }],
    ["a remote destination with a bucket", { ...row, type: "remote" as const, endpoint: null, host: "h", path: "/p" }],
    ["a remote destination with no path", { ...row, type: "remote" as const, endpoint: null, bucket: null, host: "h" }],
    ["a local destination with a host", { ...row, type: "local" as const, endpoint: null, bucket: null, host: "h", path: "/p" }],
    ["a type that is none of the three", { ...row, type: "tape" as never }],
    ["typed prices with one of them missing", { ...row, restoreYenPerTib: null }],
    ["prices of AWS with no region", { ...row, priceSource: "aws" as const, storageYenPerTibMonth: null, restoreYenPerTib: null, storageClass: "STANDARD" }],
    ["prices of AWS together with a typed price", { ...row, priceSource: "aws" as const, region: "ap-northeast-1", storageClass: "STANDARD" }],
    ["prices of AWS for a remote destination", { ...row, type: "remote" as const, endpoint: null, bucket: null, host: "h", path: "/p", priceSource: "aws" as const, storageYenPerTibMonth: null, restoreYenPerTib: null }],
  ])("refuse %s", async (_what, values) => {
    await expect(db.insert(destination).values(values)).rejects.toThrow()
  })
})

describe("updateDestination", () => {
  it("changes the columns and records the value before and after of each one that changed", async () => {
    await createDestination(db, ADMIN, S3)

    const outcome = await updateDestination(db, ADMIN, {
      ...S3,
      label: "Object storage (new)",
      place: { ...S3.place, type: "s3", endpoint: "https://s3.example.jp", bucket: "other", prefix: null, region: null, storageClass: null },
      capacityBytes: null,
      prices: { source: "manual", storageYenPerTibMonth: 350, restoreYenPerTib: 0 },
    })

    expect(outcome).toBe("updated")
    expect((await stored(S3.name))?.label).toBe("Object storage (new)")
    expect((await recorded())[1]).toStrictEqual({
      action: "update-destination",
      subjectType: "destination",
      subjectId: "object-storage",
      detail: {
        label: "Object storage (new)",
        changes: {
          label: { before: "Object storage", after: "Object storage (new)" },
          bucket: { before: "zuke", after: "other" },
          prefix: { before: "backup/zuke", after: null },
          capacityBytes: { before: 100 * TIB, after: null },
          storageYenPerTibMonth: { before: 300, after: 350 },
        },
      },
    })
  })

  it("says of the description only that it changed", async () => {
    await createDestination(db, ADMIN, S3)

    expect(await updateDestination(db, ADMIN, { ...S3, description: "a new text that is not in the record" })).toBe("updated")

    expect((await recorded())[1]?.detail).toStrictEqual({ label: "Object storage", changes: {}, descriptionChanged: true })
    expect((await stored(S3.name))?.description).toBe("a new text that is not in the record")
  })

  it("changes and records nothing when every value is the one that is stored", async () => {
    await createDestination(db, ADMIN, S3)
    const before = await findDestination(db, S3.name)

    expect(await updateDestination(db, ADMIN, S3)).toBe("unchanged")

    expect(await findDestination(db, S3.name)).toStrictEqual(before)
    expect(await recorded()).toHaveLength(1)
  })

  it("moves a destination from typed prices to the prices of AWS, and back", async () => {
    await createDestination(db, ADMIN, S3)
    const onAws: DestinationInput = { ...S3, place: { ...AWS.place }, prices: { source: "aws" } }

    expect(await updateDestination(db, ADMIN, onAws)).toBe("updated")
    expect(await stored(S3.name)).toStrictEqual(onAws)
    expect((await recorded())[1]?.detail).toMatchObject({
      changes: {
        priceSource: { before: "manual", after: "aws" },
        storageYenPerTibMonth: { before: 300, after: null },
        restoreYenPerTib: { before: 0, after: null },
        region: { before: null, after: "ap-northeast-1" },
        storageClass: { before: null, after: "GLACIER_IR" },
      },
    })

    expect(await updateDestination(db, ADMIN, { ...onAws, prices: { source: "manual", storageYenPerTibMonth: 1, restoreYenPerTib: 2 } })).toBe("updated")
    expect((await stored(S3.name))?.prices).toStrictEqual({ source: "manual", storageYenPerTibMonth: 1, restoreYenPerTib: 2 })
  })

  it("keeps whether owners can choose the destination", async () => {
    await createDestination(db, ADMIN, S3)
    await setDestinationClosed(db, ADMIN, S3.name, true)

    await updateDestination(db, ADMIN, { ...S3, label: "renamed" })

    expect((await findDestination(db, S3.name))?.closedAt).not.toBeNull()
  })

  it("says that a destination with the name is not there", async () => {
    expect(await updateDestination(db, ADMIN, S3)).toBe("absent")
    expect(await recorded()).toStrictEqual([])
  })

  it("does not change the type", async () => {
    await createDestination(db, ADMIN, S3)

    await expect(updateDestination(db, ADMIN, { ...REMOTE, name: S3.name })).rejects.toThrow("the type of a destination does not change")

    expect(await stored(S3.name)).toStrictEqual(S3)
  })
})

describe("setDestinationClosed", () => {
  it("closes a destination to new policies and opens it again, and records both", async () => {
    await createDestination(db, ADMIN, S3)

    expect(await setDestinationClosed(db, ADMIN, S3.name, true)).toBe("changed")
    expect((await findDestination(db, S3.name))?.closedAt).toBeInstanceOf(Date)
    expect(await setDestinationClosed(db, ADMIN, S3.name, false)).toBe("changed")
    expect((await findDestination(db, S3.name))?.closedAt).toBeNull()

    expect((await recorded()).slice(1)).toStrictEqual([
      { action: "close-destination", subjectType: "destination", subjectId: "object-storage", detail: { label: "Object storage" } },
      { action: "reopen-destination", subjectType: "destination", subjectId: "object-storage", detail: { label: "Object storage" } },
    ])
  })

  it("records nothing when the destination is as asked already", async () => {
    await createDestination(db, ADMIN, S3)

    expect(await setDestinationClosed(db, ADMIN, S3.name, false)).toBe("already")
    await setDestinationClosed(db, ADMIN, S3.name, true)
    const closedAt = (await findDestination(db, S3.name))?.closedAt
    expect(await setDestinationClosed(db, ADMIN, S3.name, true)).toBe("already")

    expect((await findDestination(db, S3.name))?.closedAt).toStrictEqual(closedAt)
    expect(await recorded()).toHaveLength(2)
  })

  it("says that a destination with the name is not there", async () => {
    expect(await setDestinationClosed(db, ADMIN, "nothing", true)).toBe("absent")
  })
})

describe("deleteDestination", () => {
  it("deletes a destination that no run names, and records it", async () => {
    await createDestination(db, ADMIN, S3)

    expect(await deleteDestination(db, ADMIN, S3.name)).toBe("deleted")

    expect(await findDestination(db, S3.name)).toBeNull()
    expect((await recorded())[1]).toStrictEqual({
      action: "delete-destination",
      subjectType: "destination",
      subjectId: "object-storage",
      detail: { label: "Object storage", type: "s3" },
    })
  })

  it.each(["running", "failure", "success", "skipped"] as const)("keeps a destination that a %s run names", async (status) => {
    await createDestination(db, ADMIN, S3)
    const service = await seedService()
    await storeTestRun(service.id, { minute: 1, status })

    expect(await hasRuns(db, S3.name)).toBe(true)
    expect(await deleteDestination(db, ADMIN, S3.name)).toBe("used")

    expect(await findDestination(db, S3.name)).not.toBeNull()
    expect(await recorded()).toHaveLength(1)
  })

  it("deletes a destination when the runs name another one", async () => {
    await createDestination(db, ADMIN, REMOTE)
    const service = await seedService()
    await storeTestRun(service.id, { minute: 1, status: "success" })

    expect(await hasRuns(db, REMOTE.name)).toBe(false)
    expect(await deleteDestination(db, ADMIN, REMOTE.name)).toBe("deleted")
  })

  it("lets the name be registered again", async () => {
    await createDestination(db, ADMIN, S3)
    await deleteDestination(db, ADMIN, S3.name)

    expect(await createDestination(db, ADMIN, { ...REMOTE, name: S3.name })).toBe("created")
  })

  it("says that a destination with the name is not there", async () => {
    expect(await deleteDestination(db, ADMIN, "nothing")).toBe("absent")
  })
})

describe("a destination that a plan points to", () => {
  const POLICY = { id: "p", name: "daily", everyDays: 1, keepSnapshots: 30, destination: S3.name, startMinute: 0, weekday: null, slot: 1, maxRemoved: null, lockFile: "", credentialsFile: "" }

  async function planned() {
    await createDestination(db, ADMIN, S3)
    await createDestination(db, ADMIN, REMOTE)
    const service = await seedService()
    expect(await savePlan(db, ADMIN, service.id, 0, { policies: [POLICY], choices: [], commands: [] })).toStrictEqual({ saved: true })
    return service
  }

  it("is not deleted while a policy points to it, also with no run", async () => {
    await planned()

    expect(await hasRuns(db, S3.name)).toBe(false)
    expect(await isPlanned(db, S3.name)).toBe(true)
    expect(await isInUse(db, S3.name)).toBe(true)
    expect(await deleteDestination(db, ADMIN, S3.name)).toBe("used")
    expect(await findDestination(db, S3.name)).not.toBeNull()
    expect((await recorded()).map((one) => one.action)).not.toContain("delete-destination")
    expect(await deleteDestination(db, ADMIN, REMOTE.name)).toBe("deleted")
  })

  it("is deleted once no policy points to it", async () => {
    const service = await planned()
    await savePlan(db, ADMIN, service.id, 1, { policies: [{ ...POLICY, destination: REMOTE.name }], choices: [], commands: [] })

    expect(await isInUse(db, S3.name)).toBe(false)
    expect(await deleteDestination(db, ADMIN, S3.name)).toBe("deleted")
    expect(await deleteDestination(db, ADMIN, REMOTE.name)).toBe("used")
  })
})

describe("a text that is no name", () => {
  it.each(["", "a\u0000", "\u0000", "a b", "a/b", "x".repeat(65), "保存先"])("is the name of no destination: %j", async (name) => {
    await createDestination(db, ADMIN, S3)

    expect(await findDestination(db, name)).toBeNull()
    expect(await setDestinationClosed(db, ADMIN, name, true)).toBe("absent")
    expect(await deleteDestination(db, ADMIN, name)).toBe("absent")
    expect(await recorded()).toHaveLength(1)
  })
})

describe("listDestinations", () => {
  it("lists the ones that can be chosen first, and each group by label", async () => {
    await createDestination(db, ADMIN, { ...S3, name: "c", label: "b-label" })
    await createDestination(db, ADMIN, { ...S3, name: "a", label: "c-label" })
    await createDestination(db, ADMIN, { ...S3, name: "b", label: "a-label" })
    await createDestination(db, ADMIN, { ...S3, name: "d", label: "0-label" })
    await setDestinationClosed(db, ADMIN, "d", true)

    expect((await listDestinations(db)).map((one) => one.name)).toStrictEqual(["b", "c", "a", "d"])
  })

  it("is empty when nothing is registered", async () => {
    expect(await listDestinations(db)).toStrictEqual([])
  })
})

describe("destinationLabels", () => {
  it("gives the label of every registered name", async () => {
    await createDestination(db, ADMIN, S3)
    await createDestination(db, ADMIN, REMOTE)

    expect(await destinationLabels(db)).toStrictEqual(new Map([["object-storage", "Object storage"], ["other-host", "Another host"]]))
  })
})

describe("the time of the last change", () => {
  it("moves when the destination changes, and not when nothing does", async () => {
    await createDestination(db, ADMIN, S3)
    await db.update(destination).set({ updatedAt: new Date("2026-01-01T00:00:00Z") }).where(eq(destination.name, S3.name))

    await updateDestination(db, ADMIN, S3)
    expect((await findDestination(db, S3.name))?.updatedAt).toStrictEqual(new Date("2026-01-01T00:00:00Z"))

    await updateDestination(db, ADMIN, { ...S3, label: "changed" })
    expect((await findDestination(db, S3.name))?.updatedAt.getTime()).toBeGreaterThan(Date.parse("2026-12-01T00:00:00Z"))
  })
})
