import { asc } from "drizzle-orm"
import { beforeEach, describe, expect, it } from "vitest"

import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { event } from "~/db/schema"

import { createNotificationTarget, deleteNotificationTarget, listNotificationTargets } from "./targets.server"

/** Registering and deleting a notification target, and what each operation records. */
const db = getDb()

const ADMIN = { sub: "sub-admin", accountName: "admin", name: "Admin" }

const URL_A = "https://hooks.slack.com/services/T00000000/B00000000/aaaaaaaaaaaaaaaaaaaaaaaa"
const URL_B = "https://hooks.slack.com/services/T00000000/B00000000/bbbbbbbbbbbbbbbbbbbbbbbb"

async function recorded() {
  const rows = await db.select().from(event).orderBy(asc(event.occurredAt), asc(event.id))
  return rows.map((row) => ({ action: row.action, subjectType: row.subjectType, subjectId: row.subjectId, detail: row.detail }))
}

beforeEach(async () => {
  await emptyDatabase()
})

describe("createNotificationTarget", () => {
  it("stores the target with its address as it is, and lists the targets in the order of registering", async () => {
    expect(await createNotificationTarget(db, ADMIN, { type: "slack", label: "second channel", url: URL_B })).toBe("created")
    expect(await createNotificationTarget(db, ADMIN, { type: "slack", label: "a channel", url: URL_A })).toBe("created")

    expect((await listNotificationTargets(db)).map((one) => [one.type, one.label, one.url])).toStrictEqual([
      ["slack", "second channel", URL_B],
      ["slack", "a channel", URL_A],
    ])
  })

  it("records the registration without the address", async () => {
    await createNotificationTarget(db, ADMIN, { type: "slack", label: "a channel", url: URL_A })

    const [target] = await listNotificationTargets(db)
    const records = await recorded()
    expect(records).toStrictEqual([{
      action: "register-notification-target",
      subjectType: "notification-target",
      subjectId: target?.id,
      detail: { label: "a channel", type: "slack" },
    }])
    expect(JSON.stringify(await db.select().from(event))).not.toContain("hooks.slack.com")
  })

  it("refuses an address that a target has, and records nothing", async () => {
    await createNotificationTarget(db, ADMIN, { type: "slack", label: "a channel", url: URL_A })

    expect(await createNotificationTarget(db, ADMIN, { type: "slack", label: "the same channel", url: URL_A })).toBe("taken")

    expect(await listNotificationTargets(db)).toHaveLength(1)
    expect(await recorded()).toHaveLength(1)
  })

  it("takes two targets with one label", async () => {
    await createNotificationTarget(db, ADMIN, { type: "slack", label: "a channel", url: URL_A })

    expect(await createNotificationTarget(db, ADMIN, { type: "slack", label: "a channel", url: URL_B })).toBe("created")
  })
})

describe("deleteNotificationTarget", () => {
  it("deletes the target and records it without the address", async () => {
    await createNotificationTarget(db, ADMIN, { type: "slack", label: "a channel", url: URL_A })
    await createNotificationTarget(db, ADMIN, { type: "slack", label: "another", url: URL_B })
    const [first, second] = await listNotificationTargets(db)

    expect(await deleteNotificationTarget(db, ADMIN, first?.id ?? "")).toBe("deleted")

    expect((await listNotificationTargets(db)).map((one) => one.id)).toStrictEqual([second?.id])
    expect((await recorded())[2]).toStrictEqual({
      action: "delete-notification-target",
      subjectType: "notification-target",
      subjectId: first?.id,
      detail: { label: "a channel", type: "slack" },
    })
    expect(JSON.stringify(await db.select().from(event))).not.toContain("hooks.slack.com")
  })

  it("takes the id in upper case", async () => {
    await createNotificationTarget(db, ADMIN, { type: "slack", label: "a channel", url: URL_A })
    const [target] = await listNotificationTargets(db)

    expect(await deleteNotificationTarget(db, ADMIN, target?.id.toUpperCase() ?? "")).toBe("deleted")
  })

  it.each(["", "not an id", "00000000-0000-4000-8000-000000000000", "'; drop table notification_target; --"])("says that the target %j is not there, and records nothing", async (id) => {
    await createNotificationTarget(db, ADMIN, { type: "slack", label: "a channel", url: URL_A })

    expect(await deleteNotificationTarget(db, ADMIN, id)).toBe("absent")

    expect(await listNotificationTargets(db)).toHaveLength(1)
    expect(await recorded()).toHaveLength(1)
  })

  it("says so when the target was deleted already", async () => {
    await createNotificationTarget(db, ADMIN, { type: "slack", label: "a channel", url: URL_A })
    const [target] = await listNotificationTargets(db)
    await deleteNotificationTarget(db, ADMIN, target?.id ?? "")

    expect(await deleteNotificationTarget(db, ADMIN, target?.id ?? "")).toBe("absent")
  })
})
