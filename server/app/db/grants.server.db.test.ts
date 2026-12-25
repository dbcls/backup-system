import { sql } from "drizzle-orm"
import { beforeEach, describe, expect, it } from "vitest"

import { COMMAND_LINE_ACTOR, recordEvent } from "~/events.server"

import { getDb, getOwnerDb } from "./client.server"
import { emptyDatabase } from "./_empty.server"
import { applyGrantsFromEnv } from "./grants.server"
import { seedService } from "./_seed.server"

/** The code of Postgres for "permission denied". */
const DENIED = "42501"

/** The code of the error of Postgres behind a statement that failed, or null when the statement succeeded. */
async function codeOf(work: Promise<unknown>): Promise<string | null> {
  const failed: unknown = await work.then(() => null, (error: unknown) => error ?? new Error("rejected with nothing"))
  if (failed === null) return null
  const cause: unknown = failed instanceof Error && failed.cause instanceof Error ? failed.cause : failed
  return cause instanceof Error && "code" in cause && typeof cause.code === "string" ? cause.code : "no code"
}

async function recordOne(): Promise<void> {
  await recordEvent(getDb(), { actor: COMMAND_LINE_ACTOR, action: "grant-admin", subjectType: "admin", subjectId: "somebody", detail: {} })
}

async function records(): Promise<number> {
  const counted = await getOwnerDb().execute<{ n: number }>(sql`select count(*)::int as n from event`)
  return counted.rows[0]?.n ?? -1
}

beforeEach(async () => {
  await emptyDatabase()
})

describe("the role that the Zuke server connects as", () => {
  it("is not the role that owns the schema", async () => {
    const app = (await getDb().execute<{ name: string }>(sql`select current_user as name`)).rows[0]?.name
    const owner = (await getOwnerDb().execute<{ name: string }>(sql`select current_user as name`)).rows[0]?.name

    expect(app).toBeDefined()
    expect(app).not.toBe(owner)
  })

  it("adds a record of an operation and reads it", async () => {
    await recordOne()

    expect((await getDb().execute(sql`select 1 from event`)).rows).toHaveLength(1)
  })

  it.each([
    ["change a record", sql`update event set actor_name = 'somebody else'`],
    ["change the time of a record", sql`update event set occurred_at = now()`],
    ["delete a record", sql`delete from event`],
    ["empty the record", sql`truncate event`],
  ])("cannot %s", async (_what, statement) => {
    await recordOne()

    expect(await codeOf(getDb().execute(statement))).toBe(DENIED)
    expect(await records()).toBe(1)
  })

  it.each([
    ["empty another table", sql`truncate service cascade`],
    ["drop the record", sql`drop table event`],
    ["drop another table", sql`drop table session`],
    ["add a column to the record", sql`alter table event add column note text`],
    ["turn off the checks that the record is under", sql`alter table event disable trigger all`],
    ["make a table", sql`create table mine (id int)`],
  ])("cannot %s", async (_what, statement) => {
    await seedService()

    expect(await codeOf(getDb().execute(statement))).toBe(DENIED)
    expect((await getOwnerDb().execute(sql`select 1 from service`)).rows).toHaveLength(1)
  })

  it("gains nothing on the record by granting to itself", async () => {
    await recordOne()

    // Postgres answers a grant by a role that may not grant with a warning and
    // not with an error, so what is checked is that nothing changed.
    await getDb().execute(sql`grant update, delete, truncate on event to current_user`).catch(() => undefined)

    expect(await codeOf(getDb().execute(sql`update event set actor_name = 'somebody else'`))).toBe(DENIED)
    expect(await codeOf(getDb().execute(sql`delete from event`))).toBe(DENIED)
    expect(await codeOf(getDb().execute(sql`truncate event`))).toBe(DENIED)
    expect(await records()).toBe(1)
  })

  it("reads and writes the rows of every other table", async () => {
    const service = await seedService()

    expect(await codeOf(getDb().execute(sql`update service set label = 'renamed' where id = ${service.id}`))).toBeNull()
    expect(await codeOf(getDb().execute(sql`delete from service where id = ${service.id}`))).toBeNull()
  })

  it("keeps the same privileges when the grants are applied again", async () => {
    await applyGrantsFromEnv(getOwnerDb(), process.env)
    await applyGrantsFromEnv(getOwnerDb(), process.env)
    await recordOne()

    expect(await codeOf(getDb().execute(sql`delete from event`))).toBe(DENIED)
    expect(await codeOf(getDb().execute(sql`select 1 from event`))).toBeNull()
  })
})

describe("the role that owns the schema", () => {
  it("can remove a record, which is what the tests clean up with", async () => {
    await recordOne()

    expect(await codeOf(getOwnerDb().execute(sql`delete from event`))).toBeNull()
    expect(await records()).toBe(0)
  })
})
