import { sql } from "drizzle-orm"
import fc from "fast-check"
import { beforeEach, describe, expect, it } from "vitest"

import { getDb } from "~/db/client.server"
import { COMMAND_LINE_ACTOR } from "~/events.server"
import { emptyDatabase } from "~/db/_empty.server"
import * as s from "~/db/schema"

import { holdRows, waitingOnLocks } from "./_locks"
import { grantAdmin, isAdmin, listAdmins, revokeAdmin, revokeAdminOnScreen } from "./admins.server"
import { acceptInvitation, cancelInvitation, createInvitation, openInvitations } from "./invitations.server"

const db = getDb()
const INVITER = { sub: "inviter", accountName: "inviter", name: "Inviter" }
const NEWCOMER = { sub: "newcomer", accountName: "newcomer", name: "Newcomer" }
const ELSE = { sub: "someone-else", accountName: "else", name: "Else" }

beforeEach(async () => {
  await emptyDatabase()
  await grantAdmin(db, COMMAND_LINE_ACTOR, INVITER)
})

describe("招待リンク", () => {
  it("リンクの値そのものは保存しない", async () => {
    const token = await createInvitation(db, INVITER)

    const rows = await db.select().from(s.adminInvitation)
    expect(rows).toHaveLength(1)
    expect(JSON.stringify(rows)).not.toContain(token)
  })

  it("開いた人を Keycloak のアカウント名と表示名で管理者にする", async () => {
    const token = await createInvitation(db, INVITER)

    expect(await acceptInvitation(db, token, NEWCOMER)).toBe("granted")

    const admin = (await listAdmins(db)).find((one) => one.sub === NEWCOMER.sub)
    expect(admin).toMatchObject({ accountName: NEWCOMER.accountName, name: NEWCOMER.name })
    expect(admin?.lastSeen).not.toBeNull()
    expect(await openInvitations(db)).toEqual([])
  })

  it("1 回だけ使える。同じ人が開き直しても管理者のままで、行は増えない", async () => {
    const token = await createInvitation(db, INVITER)
    await acceptInvitation(db, token, NEWCOMER)

    expect(await acceptInvitation(db, token, NEWCOMER)).toBe("granted")
    expect(await acceptInvitation(db, token, ELSE)).toBe("used")

    expect(await isAdmin(db, "someone-else")).toBe(false)
    expect(await listAdmins(db)).toHaveLength(2)
  })

  it("管理者を外された人が使った招待を開き直しても、使用済みとして扱う", async () => {
    const token = await createInvitation(db, INVITER)
    await acceptInvitation(db, token, NEWCOMER)
    expect(await revokeAdmin(db, COMMAND_LINE_ACTOR, NEWCOMER.sub)).toBe(true)

    expect(await acceptInvitation(db, token, NEWCOMER)).toBe("used")
    expect(await isAdmin(db, NEWCOMER.sub)).toBe(false)
  })

  it("既に管理者の人が開いても使わずに残す", async () => {
    const token = await createInvitation(db, INVITER)

    expect(await acceptInvitation(db, token, INVITER)).toBe("already")

    expect(await openInvitations(db)).toHaveLength(1)
    expect(await acceptInvitation(db, token, NEWCOMER)).toBe("granted")
  })

  it("期限を過ぎたものは使えず、一覧にも出ない", async () => {
    const token = await createInvitation(db, INVITER)
    await db.execute(sql`UPDATE admin_invitation SET expires_at = now() - interval '1 minute'`)

    expect(await acceptInvitation(db, token, NEWCOMER)).toBe("expired")
    expect(await isAdmin(db, NEWCOMER.sub)).toBe(false)
    expect(await openInvitations(db)).toEqual([])
  })

  it("作った招待は 7 日で切れる", async () => {
    await createInvitation(db, INVITER)

    const [open] = await openInvitations(db)
    const days = ((open?.expiresAt.getTime() ?? 0) - (open?.createdAt.getTime() ?? 0)) / 86_400_000
    expect(days).toBeCloseTo(7, 3)
  })

  it("作っていないリンクは使えない", async () => {
    await createInvitation(db, INVITER)
    await fc.assert(fc.asyncProperty(fc.string({ unit: "binary" }), async (token) => {
      expect(await acceptInvitation(db, token, NEWCOMER)).toBe("unknown")
    }), { numRuns: 25 })
    expect(await isAdmin(db, NEWCOMER.sub)).toBe(false)
  })

  it("削除すると使えない。使った後と、無い ID は削除できない", async () => {
    const token = await createInvitation(db, INVITER)
    const [open] = await openInvitations(db)

    expect(await cancelInvitation(db, open?.id ?? "")).toBe(true)
    expect(await acceptInvitation(db, token, NEWCOMER)).toBe("unknown")

    const second = await createInvitation(db, INVITER)
    const [again] = await openInvitations(db)
    await acceptInvitation(db, second, NEWCOMER)
    expect(await cancelInvitation(db, again?.id ?? "")).toBe(false)
    expect(await cancelInvitation(db, "not-an-id")).toBe(false)
  })

  it("管理者を削除すると、その人が作った使われていない招待は使えなくなり、一覧からも消える", async () => {
    const OTHER = { sub: "other", accountName: "other", name: "Other" }
    await grantAdmin(db, COMMAND_LINE_ACTOR, OTHER)
    const left = await createInvitation(db, INVITER)
    const kept = await createInvitation(db, OTHER)

    expect(await revokeAdminOnScreen(db, OTHER, INVITER.sub)).toBe("revoked")

    expect(await acceptInvitation(db, left, NEWCOMER)).toBe("unknown")
    expect(await isAdmin(db, NEWCOMER.sub)).toBe(false)
    expect((await openInvitations(db)).map((one) => one.createdByName)).toEqual([OTHER.name])
    expect(await acceptInvitation(db, kept, NEWCOMER)).toBe("granted")
  })

  it("作成者が削除された後に作られた招待は受け付けない", async () => {
    expect(await revokeAdmin(db, COMMAND_LINE_ACTOR, INVITER.sub)).toBe(true)
    const token = await createInvitation(db, INVITER)

    expect(await acceptInvitation(db, token, NEWCOMER)).toBe("expired")
    expect(await isAdmin(db, NEWCOMER.sub)).toBe(false)
  })

  it("コマンドから削除しても、その人の使われていない招待は消え、使われた招待の記録は残る", async () => {
    const used = await createInvitation(db, INVITER)
    await acceptInvitation(db, used, NEWCOMER)
    const left = await createInvitation(db, INVITER)

    expect(await revokeAdmin(db, COMMAND_LINE_ACTOR, INVITER.sub)).toBe(true)

    expect(await acceptInvitation(db, left, ELSE)).toBe("unknown")
    const rows = await db.select().from(s.adminInvitation)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.usedBySub).toBe(NEWCOMER.sub)
  })

  it("管理者でない人を削除しようとしても、誰の招待も消さない", async () => {
    await createInvitation(db, INVITER)

    expect(await revokeAdmin(db, COMMAND_LINE_ACTOR, "not-an-admin")).toBe(false)

    expect(await openInvitations(db)).toHaveLength(1)
  })

  it("作った人を削除している途中に開いた招待は、削除が終わるのを待ってから拒否する", async () => {
    const token = await createInvitation(db, INVITER)

    // The removal as revokeAdmin runs it: the administrator first, then their unused invitations.
    const removal = await holdRows("DELETE FROM admin_user WHERE keycloak_sub = $1", [INVITER.sub])
    const accepting = acceptInvitation(db, token, NEWCOMER)
    await waitingOnLocks(1)
    await removal.query("DELETE FROM admin_invitation WHERE created_by_sub = $1 AND used_at IS NULL", [INVITER.sub])
    await removal.release()

    expect(await accepting).toBe("unknown")
    expect(await isAdmin(db, NEWCOMER.sub)).toBe(false)
  })

  it("同じリンクを 2 人が同時に開いても、管理者になるのは 1 人だけ", async () => {
    const token = await createInvitation(db, INVITER)

    // Both wait on the invitation's row, in the order they opened the link.
    const held = await holdRows("SELECT id FROM admin_invitation FOR UPDATE")
    const first = acceptInvitation(db, token, { sub: "a", accountName: "a", name: "A" })
    await waitingOnLocks(1)
    const second = acceptInvitation(db, token, { sub: "b", accountName: "b", name: "B" })
    await waitingOnLocks(2)
    await held.release()

    expect(await Promise.all([first, second])).toEqual(["granted", "used"])
    expect((await listAdmins(db)).map((one) => one.sub).filter((sub) => sub === "a" || sub === "b")).toEqual(["a"])
  })
})
