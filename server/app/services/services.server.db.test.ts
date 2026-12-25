import { eq } from "drizzle-orm"
import fc from "fast-check"
import { beforeEach, describe, expect, it } from "vitest"

import { serviceOfRequest } from "~/api/token.server"
import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { service, serviceOwner } from "~/db/schema"

import { cleanAccountName, cleanLabel, MAX_ACCOUNT_NAME, MAX_LABEL } from "./names"
import { bindOwnerRows } from "./owners.server"
import { addOwner, createService, findService, firstConfig, listServices, reissueToken, removeOwner, tokenOf } from "./services.server"

const db = getDb()

const ALICE = { sub: "sub-alice", accountName: "alice", name: "Alice", isAdmin: false }
const BOB = { sub: "sub-bob", accountName: "bob", name: "Bob", isAdmin: false }
const ADMIN = { sub: "sub-admin", accountName: "admin", name: "Admin", isAdmin: true }

const ABSENT = "0199b0a0-0000-7000-8000-00000000dead"

function withToken(token: string): Request {
  return new Request("http://zuke.example.org/api/v1/scans", { method: "POST", headers: { Authorization: `Bearer ${token}` } })
}

/** The service as the functions that record an operation take it. The tests of the records check the name. */
function named(id: string): { id: string, label: string } {
  return { id, label: "a service" }
}

async function ownerId(serviceId: string, accountName: string): Promise<string> {
  const found = (await findService(db, ADMIN, serviceId))?.owners.find((owner) => owner.accountName === accountName)
  if (found === undefined) throw new Error(`${accountName} is not an owner`)
  return found.id
}

beforeEach(async () => {
  await emptyDatabase()
})

describe("cleanLabel", () => {
  it("drops the spaces around a name and keeps the ones inside", () => {
    expect(cleanLabel("  my service  ")).toBe("my service")
  })

  it("accepts a name of exactly the longest length and refuses one more", () => {
    expect(cleanLabel("a".repeat(MAX_LABEL))).toBe("a".repeat(MAX_LABEL))
    expect(cleanLabel("a".repeat(MAX_LABEL + 1))).toBeNull()
  })

  it.each(["", "   ", "a\nb", "a\tb", "a\u0000b", "a\u007fb", "\r"])("refuses %j", (typed) => {
    expect(cleanLabel(typed)).toBeNull()
  })

  it("returns nothing or a name of one line that fits, for any text", () => {
    fc.assert(fc.property(fc.string({ unit: "binary", maxLength: 150 }), (typed) => {
      const label = cleanLabel(typed)
      if (label === null) return
      expect(label.length).toBeGreaterThan(0)
      expect(label.length).toBeLessThanOrEqual(MAX_LABEL)
      // eslint-disable-next-line no-control-regex
      expect(label).not.toMatch(/[\u0000-\u001f\u007f]/)
      expect(cleanLabel(label)).toBe(label)
    }))
  })
})

describe("cleanAccountName", () => {
  it("puts a name into lower case and drops the spaces around it", () => {
    expect(cleanAccountName("  Alice-01  ")).toBe("alice-01")
  })

  it("accepts a name of exactly the longest length and refuses one more", () => {
    expect(cleanAccountName("a".repeat(MAX_ACCOUNT_NAME))).toBe("a".repeat(MAX_ACCOUNT_NAME))
    expect(cleanAccountName("a".repeat(MAX_ACCOUNT_NAME + 1))).toBeNull()
  })

  it.each(["", "  ", "a b", "a\tb", "a\nb", "a\u0000b", "a\u3000b"])("refuses %j", (typed) => {
    expect(cleanAccountName(typed)).toBeNull()
  })
})

describe("createService", () => {
  it("makes the service with the person as its owner, and a token that the API accepts", async () => {
    const id = await createService(db, ALICE, { label: "my service", backup: true })

    const found = await findService(db, ALICE, id)
    expect(found).toMatchObject({ id, label: "my service", backup: true, endedAt: null, mine: true })
    expect(found?.owners.map((owner) => [owner.accountName, owner.signedIn])).toStrictEqual([["alice", true]])
    expect(await serviceOfRequest(db, withToken(await tokenOf(db, id)))).toBe(id)
  })

  it("keeps the choice not to back the service up", async () => {
    const id = await createService(db, ALICE, { label: "rebuilt from its input", backup: false })

    expect((await findService(db, ALICE, id))?.backup).toBe(false)
  })

  it("gives every service an id and a token of its own", async () => {
    const ids = await Promise.all(Array.from({ length: 8 }, () => createService(db, ALICE, { label: "same name", backup: true })))
    const tokens = await Promise.all(ids.map((id) => tokenOf(db, id)))

    expect(new Set(ids).size).toBe(8)
    expect(new Set(tokens).size).toBe(8)
  })

  it("names the owner by the sub when the account has no name", async () => {
    const id = await createService(db, { sub: "sub-nameless", accountName: "", name: "Nameless" }, { label: "s", backup: true })

    const found = await findService(db, { sub: "sub-nameless", accountName: "", isAdmin: false }, id)
    expect(found?.owners.map((owner) => owner.accountName)).toStrictEqual(["sub-nameless"])
    expect(found?.mine).toBe(true)
  })
})

describe("who sees a service", () => {
  it("shows a service to its owner and to an administrator, and to nobody else", async () => {
    const id = await createService(db, ALICE, { label: "of alice", backup: true })

    expect((await findService(db, ALICE, id))?.mine).toBe(true)
    expect((await findService(db, ADMIN, id))?.mine).toBe(false)
    expect(await findService(db, BOB, id)).toBeNull()
  })

  it("answers an id that nothing has as it answers a service of somebody else", async () => {
    expect(await findService(db, BOB, ABSENT)).toBeNull()
    expect(await findService(db, ADMIN, ABSENT)).toBeNull()
  })

  it.each(["", "not-a-uuid", "0199b0a0-0000-7000-8000-00000000dea", "'; drop table service; --"])("answers the id %j with nothing", async (id) => {
    expect(await findService(db, ADMIN, id)).toBeNull()
  })

  it("finds a service by its id in upper case", async () => {
    const id = await createService(db, ALICE, { label: "s", backup: true })

    expect((await findService(db, ALICE, id.toUpperCase()))?.id).toBe(id)
  })

  it("lists every service for an administrator and only their own for anybody else, newest first", async () => {
    const first = await createService(db, ALICE, { label: "first of alice", backup: true })
    const second = await createService(db, BOB, { label: "of bob", backup: true })
    const third = await createService(db, ALICE, { label: "second of alice", backup: false })

    expect((await listServices(db, ALICE)).map((one) => one.id)).toStrictEqual([third, first])
    expect((await listServices(db, BOB)).map((one) => one.id)).toStrictEqual([second])
    expect((await listServices(db, ADMIN)).map((one) => [one.id, one.mine])).toStrictEqual([[third, false], [second, false], [first, false]])
    expect(await listServices(db, { sub: "sub-nobody", accountName: "nobody", isAdmin: false })).toStrictEqual([])
  })

  it("does not show a service to somebody whose account name is that of an owner and whose sub is another", async () => {
    const id = await createService(db, ALICE, { label: "of alice", backup: true })

    expect(await findService(db, { sub: "sub-impostor", accountName: "alice", isAdmin: false }, id)).toBeNull()
  })
})

describe("the owners of a service", () => {
  it("adds an owner who sees the service once they are signed in, and not before", async () => {
    const id = await createService(db, ALICE, { label: "s", backup: true })

    expect(await addOwner(db, ALICE, named(id), "bob")).toBe("added")

    expect(await findService(db, BOB, id)).toBeNull()
    expect((await findService(db, ALICE, id))?.owners.map((owner) => [owner.accountName, owner.signedIn])).toStrictEqual([["alice", true], ["bob", false]])

    await bindOwnerRows(db, BOB)

    expect((await findService(db, BOB, id))?.mine).toBe(true)
    expect((await listServices(db, BOB)).map((one) => one.id)).toStrictEqual([id])
  })

  it("binds the rows of every service that waits for the account name, whatever the case it signs in with", async () => {
    const first = await createService(db, ALICE, { label: "first", backup: true })
    const second = await createService(db, ALICE, { label: "second", backup: true })
    await addOwner(db, ALICE, named(first), "bob")
    await addOwner(db, ALICE, named(second), "bob")

    await bindOwnerRows(db, { sub: BOB.sub, accountName: " BOB " })

    expect((await listServices(db, BOB)).map((one) => one.id).sort()).toStrictEqual([first, second].sort())
  })

  it("keeps the first person who signed in under a name when another signs in under it later", async () => {
    const id = await createService(db, ALICE, { label: "s", backup: true })
    await addOwner(db, ALICE, named(id), "bob")
    await bindOwnerRows(db, BOB)

    await bindOwnerRows(db, { sub: "sub-second-bob", accountName: "bob" })

    expect((await findService(db, BOB, id))?.mine).toBe(true)
    expect(await findService(db, { sub: "sub-second-bob", accountName: "bob", isAdmin: false }, id)).toBeNull()
  })

  it("keeps somebody an owner after their account name changes", async () => {
    const id = await createService(db, ALICE, { label: "s", backup: true })

    await bindOwnerRows(db, { sub: ALICE.sub, accountName: "alice-renamed" })

    expect((await findService(db, { ...ALICE, accountName: "alice-renamed" }, id))?.mine).toBe(true)
  })

  it("binds nobody for an account with no name", async () => {
    const id = await createService(db, ALICE, { label: "s", backup: true })
    await db.insert(serviceOwner).values({ serviceId: id, accountName: "" })

    await bindOwnerRows(db, { sub: "sub-nameless", accountName: "" })

    expect(await findService(db, { sub: "sub-nameless", accountName: "", isAdmin: false }, id)).toBeNull()
  })

  it("says so when the account is an owner already, and adds no second row", async () => {
    const id = await createService(db, ALICE, { label: "s", backup: true })

    expect(await addOwner(db, ALICE, named(id), "alice")).toBe("already")
    expect((await findService(db, ALICE, id))?.owners).toHaveLength(1)
  })

  it("removes an owner, who then sees the service no more", async () => {
    const id = await createService(db, ALICE, { label: "s", backup: true })
    await addOwner(db, ALICE, named(id), "bob")
    await bindOwnerRows(db, BOB)

    expect(await removeOwner(db, ALICE, named(id), await ownerId(id, "alice"))).toBe("removed")

    expect(await findService(db, ALICE, id)).toBeNull()
    expect((await findService(db, BOB, id))?.mine).toBe(true)
  })

  it("refuses to remove the last owner who was signed in, while a row that waits can go", async () => {
    const id = await createService(db, ALICE, { label: "s", backup: true })
    await addOwner(db, ALICE, named(id), "bob")

    expect(await removeOwner(db, ALICE, named(id), await ownerId(id, "alice"))).toBe("last")
    expect(await removeOwner(db, ALICE, named(id), await ownerId(id, "bob"))).toBe("removed")
    expect((await findService(db, ALICE, id))?.owners.map((owner) => owner.accountName)).toStrictEqual(["alice"])
  })

  it("leaves one owner when two remove each other at the same moment", async () => {
    const id = await createService(db, ALICE, { label: "s", backup: true })
    await addOwner(db, ALICE, named(id), "bob")
    await bindOwnerRows(db, BOB)
    const [alice, bob] = [await ownerId(id, "alice"), await ownerId(id, "bob")]

    const outcomes = await Promise.all([removeOwner(db, ALICE, named(id), alice), removeOwner(db, ALICE, named(id), bob)])

    expect(outcomes.sort()).toStrictEqual(["last", "removed"])
    expect((await findService(db, ADMIN, id))?.owners).toHaveLength(1)
  })

  it.each([
    ["an id of no owner", ABSENT],
    ["something that is no id", "bob"],
  ])("answers %s as absent", async (_what, owner) => {
    const id = await createService(db, ALICE, { label: "s", backup: true })

    expect(await removeOwner(db, ALICE, named(id), owner)).toBe("absent")
  })

  it("does not remove an owner of another service", async () => {
    const mine = await createService(db, ALICE, { label: "mine", backup: true })
    const theirs = await createService(db, BOB, { label: "theirs", backup: true })

    expect(await removeOwner(db, ALICE, named(mine), await ownerId(theirs, "bob"))).toBe("absent")
    expect((await findService(db, BOB, theirs))?.mine).toBe(true)
  })
})

describe("the token of a service", () => {
  it("is replaced by a new one, and the one before names no service any more", async () => {
    const id = await createService(db, ALICE, { label: "s", backup: true })
    const before = await tokenOf(db, id)

    await reissueToken(db, ALICE, named(id))

    const after = await tokenOf(db, id)
    expect(after).not.toBe(before)
    expect(await serviceOfRequest(db, withToken(before))).toBeNull()
    expect(await serviceOfRequest(db, withToken(after))).toBe(id)
  })

  it("leaves the token of every other service as it is", async () => {
    const first = await createService(db, ALICE, { label: "first", backup: true })
    const second = await createService(db, ALICE, { label: "second", backup: true })
    const kept = await tokenOf(db, second)

    await reissueToken(db, ALICE, named(first))

    expect(await tokenOf(db, second)).toBe(kept)
  })

  it("is stored as it is, so that every configuration file can have the same one", async () => {
    const id = await createService(db, ALICE, { label: "s", backup: true })

    const [row] = await db.select({ token: service.token }).from(service).where(eq(service.id, id))

    expect(row?.token).toBe(await tokenOf(db, id))
  })
})

describe("firstConfig", () => {
  it("has the service and the server, and nothing about what to copy", () => {
    const text = firstConfig("https://zuke.example.org", { id: ABSENT, label: "my service" }, "the-token")

    expect(JSON.parse(text)).toStrictEqual({
      service: { id: ABSENT, label: "my service" },
      server: { url: "https://zuke.example.org", token: "the-token" },
    })
    expect(text.endsWith("}\n")).toBe(true)
  })

  it("writes any name of a service so that it reads back as the same name", () => {
    fc.assert(fc.property(fc.string({ unit: "binary", maxLength: 60 }), (typed) => {
      const label = cleanLabel(typed)
      if (label === null) return
      const config = JSON.parse(firstConfig("https://zuke.example.org", { id: ABSENT, label }, "t")) as { service: { label: string } }
      expect(config.service.label).toBe(label)
    }))
  })
})
