import { asc } from "drizzle-orm"
import { beforeEach, describe, expect, it } from "vitest"

import { grantAdmin, grantAdminByAccountName, revokeAdmin, revokeAdminByAccountName, revokeAdminOnScreen } from "~/auth/admins.server"
import { acceptInvitation, createInvitation } from "~/auth/invitations.server"
import { createSession } from "~/auth/session.server"
import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { event } from "~/db/schema"
import { addOwner, createService, endService, findService, reissueToken, removeOwner, reopenService, tokenOf } from "~/services/services.server"

import { COMMAND_LINE_ACTOR, countEvents, listEvents, recordEvent } from "./events.server"

/** Which operations leave a record, what the record says, and that an operation which changed nothing leaves none. */
const db = getDb()

const ALICE = { sub: "sub-alice", accountName: "alice", name: "Alice" }
const BOB = { sub: "sub-bob", accountName: "bob", name: "Bob" }
const ADMIN = { sub: "sub-admin", accountName: "admin", name: "Admin" }

/** The records in the order they were written, without the id and the time. */
async function recorded() {
  const rows = await db.select().from(event).orderBy(asc(event.occurredAt), asc(event.id))
  return rows.map(({ id: _id, occurredAt: _occurredAt, ...rest }) => rest)
}

async function ownerId(serviceId: string, accountName: string): Promise<string> {
  const found = (await findService(db, { ...ADMIN, isAdmin: true }, serviceId))?.owners.find((owner) => owner.accountName === accountName)
  if (found === undefined) throw new Error(`${accountName} is not an owner`)
  return found.id
}

beforeEach(async () => {
  await emptyDatabase()
})

describe("the record of granting and removing an administrator", () => {
  it("says who was made an administrator and by whom, once", async () => {
    expect(await grantAdmin(db, ADMIN, BOB)).toBe(true)
    expect(await grantAdmin(db, ADMIN, BOB)).toBe(false)

    expect(await recorded()).toStrictEqual([{
      actorSub: "sub-admin",
      actorAccountName: "admin",
      actorName: "Admin",
      action: "grant-admin",
      subjectType: "admin",
      subjectId: "sub-bob",
      detail: { accountName: "bob", name: "Bob" },
    }])
  })

  it("names the maker of the invitation, and the invitation, when the grant came through a link", async () => {
    await grantAdmin(db, COMMAND_LINE_ACTOR, ADMIN)
    const token = await createInvitation(db, ADMIN)

    expect(await acceptInvitation(db, token, BOB)).toBe("granted")

    const [, viaLink] = await recorded()
    expect(viaLink).toMatchObject({ actorSub: "sub-admin", actorAccountName: "admin", action: "grant-admin", subjectId: "sub-bob" })
    expect(typeof viaLink?.detail.invitation).toBe("string")
  })

  it("records nothing for a link that grants nobody", async () => {
    await grantAdmin(db, COMMAND_LINE_ACTOR, ADMIN)
    const token = await createInvitation(db, ADMIN)
    await acceptInvitation(db, token, BOB)
    const before = await recorded()

    expect(await acceptInvitation(db, token, ALICE)).toBe("used")
    expect(await acceptInvitation(db, token, BOB)).toBe("granted")
    expect(await acceptInvitation(db, "a".repeat(43), ALICE)).toBe("unknown")
    expect(await acceptInvitation(db, await createInvitation(db, ADMIN), ADMIN)).toBe("already")

    expect(await recorded()).toStrictEqual(before)
  })

  it("says who was removed, with the names they had, and by whom", async () => {
    await grantAdmin(db, COMMAND_LINE_ACTOR, ADMIN)
    await grantAdmin(db, COMMAND_LINE_ACTOR, BOB)

    expect(await revokeAdminOnScreen(db, ADMIN, BOB.sub)).toBe("revoked")

    expect((await recorded()).at(-1)).toStrictEqual({
      actorSub: "sub-admin",
      actorAccountName: "admin",
      actorName: "Admin",
      action: "revoke-admin",
      subjectType: "admin",
      subjectId: "sub-bob",
      detail: { accountName: "bob", name: "Bob" },
    })
  })

  it("records nothing for a removal that the rules refuse or that finds nobody", async () => {
    await grantAdmin(db, COMMAND_LINE_ACTOR, ADMIN)
    const before = await recorded()

    expect(await revokeAdminOnScreen(db, ADMIN, ADMIN.sub)).toBe("self")
    expect(await revokeAdminOnScreen(db, ADMIN, "sub-nobody")).toBe("absent")
    expect(await revokeAdminOnScreen(db, BOB, ADMIN.sub)).toBe("last")
    expect(await revokeAdmin(db, COMMAND_LINE_ACTOR, "sub-nobody")).toBe(false)
    expect(await revokeAdminByAccountName(db, "nobody")).toStrictEqual([])

    expect(await recorded()).toStrictEqual(before)
  })

  it("names the command line for what the command line did", async () => {
    await createSession(db, { ...BOB, idToken: "t" })

    expect((await grantAdminByAccountName(db, "bob")).outcome).toBe("granted")
    expect((await grantAdminByAccountName(db, "bob")).outcome).toBe("already")
    expect((await grantAdminByAccountName(db, "nobody")).outcome).toBe("not-signed-in")
    expect(await revokeAdminByAccountName(db, "bob")).toStrictEqual(["sub-bob"])

    expect((await recorded()).map((one) => [one.actorSub, one.actorAccountName, one.action, one.subjectId])).toStrictEqual([
      ["command-line", "", "grant-admin", "sub-bob"],
      ["command-line", "", "revoke-admin", "sub-bob"],
    ])
  })
})

describe("the record of the operations on a service", () => {
  it("says who registered a service, with its name", async () => {
    const id = await createService(db, ALICE, { label: "my service", backup: false })

    expect(await recorded()).toStrictEqual([{
      actorSub: "sub-alice",
      actorAccountName: "alice",
      actorName: "Alice",
      action: "register-service",
      subjectType: "service",
      subjectId: id,
      detail: { label: "my service", backup: false },
    }])
  })

  it("records nothing, and makes no service, when registering fails", async () => {
    // Postgres does not store a NUL character, so the first statement fails.
    await expect(createService(db, ALICE, { label: "a\u0000b", backup: true })).rejects.toThrow()

    expect(await recorded()).toStrictEqual([])
    expect(await findService(db, { ...ALICE, isAdmin: true }, "0199b0a0-0000-7000-8000-00000000dead")).toBeNull()
  })

  it("says which account was added as an owner, and nothing when the account is one already", async () => {
    const id = await createService(db, ALICE, { label: "my service", backup: true })
    const one = { id, label: "my service" }

    expect(await addOwner(db, ALICE, one, "bob")).toBe("added")
    expect(await addOwner(db, ALICE, one, "bob")).toBe("already")
    expect(await addOwner(db, ALICE, one, "alice")).toBe("already")

    expect((await recorded()).slice(1)).toStrictEqual([{
      actorSub: "sub-alice",
      actorAccountName: "alice",
      actorName: "Alice",
      action: "add-owner",
      subjectType: "service",
      subjectId: id,
      detail: { label: "my service", accountName: "bob" },
    }])
  })

  it("says which account was removed as an owner, and nothing for a removal that is refused", async () => {
    const id = await createService(db, ALICE, { label: "my service", backup: true })
    const one = { id, label: "my service" }
    await addOwner(db, ALICE, one, "bob")
    const before = await recorded()

    expect(await removeOwner(db, ALICE, one, await ownerId(id, "alice"))).toBe("last")
    expect(await removeOwner(db, ALICE, one, "0199b0a0-0000-7000-8000-00000000dead")).toBe("absent")
    expect(await recorded()).toStrictEqual(before)

    expect(await removeOwner(db, ALICE, one, await ownerId(id, "bob"))).toBe("removed")
    expect((await recorded()).at(-1)).toMatchObject({ actorSub: "sub-alice", action: "remove-owner", subjectId: id, detail: { label: "my service", accountName: "bob" } })
  })

  it("says that a service got a new token, and has neither token", async () => {
    const id = await createService(db, ALICE, { label: "my service", backup: true })
    const before = await tokenOf(db, id)

    await reissueToken(db, BOB, { id, label: "my service" })

    const after = await tokenOf(db, id)
    const all = await recorded()
    expect(all.at(-1)).toStrictEqual({
      actorSub: "sub-bob",
      actorAccountName: "bob",
      actorName: "Bob",
      action: "reissue-token",
      subjectType: "service",
      subjectId: id,
      detail: { label: "my service" },
    })
    expect(JSON.stringify(all)).not.toContain(before)
    expect(JSON.stringify(all)).not.toContain(after)
  })
})

describe("the record of the end of a service", () => {
  it("is written by the role of the Zuke server, for the end and for taking it back", async () => {
    const id = await createService(db, ALICE, { label: "my service", backup: true })
    const one = { id, label: "my service" }

    await endService(db, ALICE, one)
    await reopenService(db, BOB, one)

    const [, end, reopen] = await recorded()
    expect(end).toStrictEqual({
      actorSub: "sub-alice",
      actorAccountName: "alice",
      actorName: "Alice",
      action: "end-service",
      subjectType: "service",
      subjectId: id,
      detail: { label: "my service" },
    })
    expect(reopen).toMatchObject({ actorSub: "sub-bob", action: "reopen-service", subjectType: "service", subjectId: id, detail: { label: "my service" } })
    expect(typeof reopen?.detail.endedAt).toBe("string")
  })
})

describe("listEvents", () => {
  it("returns the newest records first, as many as asked for", async () => {
    for (const subjectId of ["first", "second", "third"]) {
      await recordEvent(db, { actor: COMMAND_LINE_ACTOR, action: "grant-admin", subjectType: "admin", subjectId, detail: {} })
    }

    expect((await listEvents(db, { offset: 0, limit: 2 })).map((one) => one.subjectId)).toStrictEqual(["third", "second"])
    expect((await listEvents(db, { offset: 0, limit: 10 })).map((one) => one.subjectId)).toStrictEqual(["third", "second", "first"])
  })

  it("goes on from a position, and keeps to the kinds that are asked for", async () => {
    for (const [action, subjectId] of [["grant-admin", "a"], ["revoke-admin", "b"], ["grant-admin", "c"], ["grant-admin", "d"]] as const) {
      await recordEvent(db, { actor: COMMAND_LINE_ACTOR, action, subjectType: "admin", subjectId, detail: {} })
    }
    const subjects = async (...asked: Parameters<typeof listEvents> extends [unknown, ...infer Rest] ? Rest : never) => (await listEvents(db, ...asked)).map((one) => one.subjectId)

    expect(await subjects({ offset: 1, limit: 2 })).toStrictEqual(["c", "b"])
    expect(await subjects({ offset: 0, limit: 10 }, ["grant-admin"])).toStrictEqual(["d", "c", "a"])
    expect(await subjects({ offset: 2, limit: 10 }, ["grant-admin"])).toStrictEqual(["a"])
    expect(await subjects({ offset: 0, limit: 10 }, ["end-service"])).toStrictEqual([])
    expect(await countEvents(db)).toStrictEqual(new Map([["grant-admin", 3], ["revoke-admin", 1]]))
  })

  it("returns nothing when nothing was recorded", async () => {
    expect(await listEvents(db, { offset: 0, limit: 10 })).toStrictEqual([])
    expect(await countEvents(db)).toStrictEqual(new Map())
  })
})
