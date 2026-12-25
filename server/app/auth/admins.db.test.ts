import fc from "fast-check"
import { beforeEach, describe, expect, it } from "vitest"

import { getDb } from "~/db/client.server"
import { COMMAND_LINE_ACTOR } from "~/events.server"
import { emptyDatabase } from "~/db/_empty.server"

import { holdRows, waitingOnLocks } from "./_locks"
import {
  grantAdmin,
  grantAdminByAccountName,
  isAdmin,
  listAdmins,
  recordAdminSeen,
  revokeAdmin,
  revokeAdminByAccountName,
  revokeAdminOnScreen,
} from "./admins.server"
import { createSession } from "./session.server"

const db = getDb()

const SUBJECT = { sub: "0f3a-1b2c", accountName: "curator", name: "Curator" }

function person(sub: string) {
  return { sub, accountName: sub, name: sub }
}

beforeEach(async () => {
  await emptyDatabase()
})

describe("admin の付け外し", () => {
  it("付けると admin になる", async () => {
    expect(await grantAdmin(db, COMMAND_LINE_ACTOR, SUBJECT)).toBe(true)

    expect(await isAdmin(db, SUBJECT.sub)).toBe(true)
    expect(await listAdmins(db)).toMatchObject([{ ...SUBJECT, lastSeen: null }])
  })

  it("既に admin の人に付け直しても、何も変わらない", async () => {
    await grantAdmin(db, COMMAND_LINE_ACTOR, SUBJECT)

    expect(await grantAdmin(db, COMMAND_LINE_ACTOR, { ...SUBJECT, name: "another name" })).toBe(false)

    expect((await listAdmins(db)).map((admin) => admin.name)).toEqual([SUBJECT.name])
  })

  it("外すと admin でなくなり、もう一度付けられる", async () => {
    await grantAdmin(db, COMMAND_LINE_ACTOR, SUBJECT)

    expect(await revokeAdmin(db, COMMAND_LINE_ACTOR, SUBJECT.sub)).toBe(true)
    expect(await isAdmin(db, SUBJECT.sub)).toBe(false)
    expect(await revokeAdmin(db, COMMAND_LINE_ACTOR, SUBJECT.sub)).toBe(false)
    expect(await grantAdmin(db, COMMAND_LINE_ACTOR, SUBJECT)).toBe(true)
  })

  it("一度も付けていない sub は admin ではない", async () => {
    expect(await isAdmin(db, "never-granted")).toBe(false)
  })

  it("並べる順は付けた順", async () => {
    await grantAdmin(db, COMMAND_LINE_ACTOR, SUBJECT)
    await grantAdmin(db, COMMAND_LINE_ACTOR, person("second"))

    expect((await listAdmins(db)).map((admin) => admin.sub)).toEqual([SUBJECT.sub, "second"])
  })
})

describe("ログイン", () => {
  it("アカウント名と表示名を改名に追随させ、最後に使った日時を残す", async () => {
    await grantAdmin(db, COMMAND_LINE_ACTOR, SUBJECT)

    const before = new Date(Date.now() - 1000)
    await recordAdminSeen(db, SUBJECT.sub, { accountName: "renamed", name: "Renamed" })

    const [admin] = await listAdmins(db)
    expect(admin).toMatchObject({ accountName: "renamed", name: "Renamed" })
    expect(admin?.lastSeen?.getTime()).toBeGreaterThanOrEqual(before.getTime())
  })

  it("admin でない人がログインしても、admin を作らない", async () => {
    await recordAdminSeen(db, "not-an-admin", person("somebody"))

    expect(await listAdmins(db)).toHaveLength(0)
  })
})

describe("画面からの削除", () => {
  const ME = person("me")

  it("他の admin を外す", async () => {
    await grantAdmin(db, COMMAND_LINE_ACTOR, ME)
    await grantAdmin(db, COMMAND_LINE_ACTOR, SUBJECT)

    expect(await revokeAdminOnScreen(db, ME, SUBJECT.sub)).toBe("revoked")

    expect(await isAdmin(db, SUBJECT.sub)).toBe(false)
  })

  it("自分自身は外せない", async () => {
    await grantAdmin(db, COMMAND_LINE_ACTOR, ME)
    await grantAdmin(db, COMMAND_LINE_ACTOR, SUBJECT)

    expect(await revokeAdminOnScreen(db, ME, ME.sub)).toBe("self")

    expect(await isAdmin(db, ME.sub)).toBe(true)
  })

  it("最後の 1 人は外せない", async () => {
    await grantAdmin(db, COMMAND_LINE_ACTOR, SUBJECT)

    // The one pressing is not in the list any more (taken away from the command
    // line meanwhile), so only the count stands between them and an empty list.
    expect(await revokeAdminOnScreen(db, ME, SUBJECT.sub)).toBe("last")

    expect(await isAdmin(db, SUBJECT.sub)).toBe(true)
  })

  it("2 人が同時に互いを外そうとすると、先に始めた方だけが外し、後の方は最後の 1 人として拒否される", async () => {
    const a = person("a")
    const b = person("b")
    await grantAdmin(db, COMMAND_LINE_ACTOR, a)
    await grantAdmin(db, COMMAND_LINE_ACTOR, b)

    const held = await holdRows("SELECT keycloak_sub FROM admin_user FOR UPDATE")
    const first = revokeAdminOnScreen(db, a, b.sub)
    await waitingOnLocks(1)
    const second = revokeAdminOnScreen(db, b, a.sub)
    await waitingOnLocks(2)
    await held.release()

    expect(await Promise.all([first, second])).toEqual(["revoked", "last"])
    expect((await listAdmins(db)).map((admin) => admin.sub)).toEqual(["a"])
  })

  it("admin でない sub は、外したことにしない", async () => {
    await grantAdmin(db, COMMAND_LINE_ACTOR, ME)

    expect(await revokeAdminOnScreen(db, ME, "nobody")).toBe("absent")
  })

  it("どんな順で外しても、押した本人と少なくとも 1 人は残る", async () => {
    const subs = ["a", "b", "c", "d"]
    await fc.assert(fc.asyncProperty(
      fc.constantFrom(...subs),
      fc.array(fc.constantFrom(...subs, "nobody"), { maxLength: 8 }),
      async (actor, targets) => {
        await emptyDatabase()
        for (const sub of subs) await grantAdmin(db, COMMAND_LINE_ACTOR, person(sub))

        for (const target of targets) await revokeAdminOnScreen(db, person(actor), target)

        const left = (await listAdmins(db)).map((admin) => admin.sub)
        expect(left).toContain(actor)
        expect(left.length).toBeGreaterThanOrEqual(1)
      },
    ), { numRuns: 25 })
  })
})

describe("コマンドからアカウント名で付ける", () => {
  async function signIn(sub: string, accountName: string): Promise<void> {
    await createSession(db, { sub, accountName, name: `name of ${sub}`, idToken: "t" })
  }

  it("ログインしている人の sub と表示名で付ける。名前の大文字と前後の空白は区別しない", async () => {
    await signIn("s1", "curator")

    expect(await grantAdminByAccountName(db, "  Curator ")).toEqual({ outcome: "granted", sub: "s1" })

    expect(await listAdmins(db)).toMatchObject([{ sub: "s1", accountName: "curator", name: "name of s1" }])
  })

  it("同じ人のセッションが複数あっても 1 人として扱い、付け直すと already", async () => {
    await signIn("s1", "curator")
    await signIn("s1", "curator")

    expect((await grantAdminByAccountName(db, "curator")).outcome).toBe("granted")
    expect(await grantAdminByAccountName(db, "curator")).toEqual({ outcome: "already", sub: "s1" })
  })

  it("ログインしていない名前では付けない", async () => {
    await signIn("s1", "curator")

    expect(await grantAdminByAccountName(db, "nobody")).toEqual({ outcome: "not-signed-in" })
    expect(await listAdmins(db)).toEqual([])
  })

  it("アカウント名の無いセッションは、空の名前では選べない", async () => {
    await signIn("s1", "")

    for (const typed of ["", "   "]) {
      expect(await grantAdminByAccountName(db, typed)).toEqual({ outcome: "not-signed-in" })
    }
    expect(await listAdmins(db)).toEqual([])
  })

  it("同じ名前の sub が 2 つあれば、どちらにも付けない", async () => {
    await signIn("s1", "curator")
    await signIn("s2", "curator")

    const result = await grantAdminByAccountName(db, "curator")

    expect(result).toEqual({ outcome: "ambiguous", subs: ["s1", "s2"] })
    expect(await listAdmins(db)).toEqual([])
  })
})

describe("コマンドからアカウント名で外す", () => {
  it("最後の 1 人でも外せる", async () => {
    await grantAdmin(db, COMMAND_LINE_ACTOR, SUBJECT)

    expect(await revokeAdminByAccountName(db, "CURATOR")).toEqual([SUBJECT.sub])
    expect(await listAdmins(db)).toEqual([])
  })

  it("同じ名前の管理者は全員外し、他の人は残す", async () => {
    await grantAdmin(db, COMMAND_LINE_ACTOR, SUBJECT)
    await grantAdmin(db, COMMAND_LINE_ACTOR, { ...SUBJECT, sub: "s2" })
    await grantAdmin(db, COMMAND_LINE_ACTOR, person("other"))

    expect((await revokeAdminByAccountName(db, "curator")).toSorted()).toEqual([SUBJECT.sub, "s2"].toSorted())
    expect((await listAdmins(db)).map((admin) => admin.sub)).toEqual(["other"])
  })

  it("空の名前は、アカウント名の無い管理者を指さない", async () => {
    await grantAdmin(db, COMMAND_LINE_ACTOR, { ...SUBJECT, accountName: "" })

    expect(await revokeAdminByAccountName(db, " ")).toEqual([])
    expect(await isAdmin(db, SUBJECT.sub)).toBe(true)
  })
})
