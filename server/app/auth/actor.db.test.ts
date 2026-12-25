import { sql } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { getDb } from "~/db/client.server"
import { COMMAND_LINE_ACTOR } from "~/events.server"
import { emptyDatabase } from "~/db/_empty.server"
import * as s from "~/db/schema"

import { readActor, requireActor, requireAdmin, withinOneRequest } from "./actor.server"
import { grantAdmin, listAdmins, revokeAdmin } from "./admins.server"
import { createSession, sessionCookie } from "./session.server"

/**
 * Deriving who is making the request, against the test database.
 *
 * The one that matters is "access removed between requests": authorisation is
 * read on every request precisely so that it can change without waiting for a
 * cookie to expire.
 */
const db = getDb()

const PERSON = { sub: "0f3a-1b2c", accountName: "ts-curator", name: "Curator", idToken: "an-id-token" }

beforeEach(async () => {
  vi.stubEnv("ZUKE_PUBLIC_URL", "http://localhost:5173")
  await emptyDatabase()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

function requestFor(token: string | null, path = "/admins"): Request {
  const headers = new Headers()
  if (token !== null) {
    headers.set("cookie", sessionCookie(token).split(";")[0] ?? "")
  }
  return new Request(`http://localhost:5173${path}`, { headers })
}

async function thrownBy(work: () => Promise<unknown>): Promise<Response> {
  const result = await work().then(() => null, (error: unknown) => error)
  if (!(result instanceof Response)) {
    throw new Error("expected a Response to be thrown")
  }
  return result
}

describe("リクエストごとの主体の導出", () => {
  it("cookie が無ければ主体は無い", async () => {
    expect(await readActor(requestFor(null))).toBeNull()
  })

  it("何も指していない cookie では主体は無い", async () => {
    expect(await readActor(requestFor("not-a-session"))).toBeNull()
  })

  it("ログイン済みで admin でない主体は admin ではない", async () => {
    const token = await createSession(db, PERSON)

    const actor = await readActor(requestFor(token))
    expect(actor?.sub).toBe(PERSON.sub)
    expect(actor?.name).toBe(PERSON.name)
    expect(actor?.accountName).toBe(PERSON.accountName)
    expect(actor?.isAdmin).toBe(false)
  })

  it("admin は isAdmin になる", async () => {
    const token = await createSession(db, PERSON)
    await grantAdmin(db, COMMAND_LINE_ACTOR, PERSON)

    const actor = await readActor(requestFor(token))
    expect(actor?.isAdmin).toBe(true)
  })

  it("主体は自分のセッションを識別できる", async () => {
    const token = await createSession(db, PERSON)

    const actor = await readActor(requestFor(token))
    expect(actor?.sessionId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it("admin を外すと、同じ cookie の次のリクエストから反映される", async () => {
    const token = await createSession(db, PERSON)
    await grantAdmin(db, COMMAND_LINE_ACTOR, PERSON)
    expect((await readActor(requestFor(token)))?.isAdmin).toBe(true)

    await revokeAdmin(db, COMMAND_LINE_ACTOR, PERSON.sub)

    const after = await readActor(requestFor(token))
    expect(after?.isAdmin).toBe(false)
  })
})

describe("管理者の最後に使った日時", () => {
  /** A session last seen longer ago than the touch interval, so that the next read moves it. */
  async function sessionFromYesterday(): Promise<string> {
    const token = await createSession(db, PERSON)
    await db.execute(sql`UPDATE session SET last_seen_at = now() - interval '1 day'`)
    return token
  }

  it("セッションを使った admin は、最後に使った日時と今の名前が一覧に残る", async () => {
    const token = await sessionFromYesterday()
    await grantAdmin(db, COMMAND_LINE_ACTOR, { sub: PERSON.sub, accountName: "old", name: "old" })

    await readActor(requestFor(token))

    const [admin] = await listAdmins(db)
    expect(admin?.name).toBe(PERSON.name)
    expect(admin?.accountName).toBe(PERSON.accountName)
    expect(admin?.lastSeen).not.toBeNull()
  })

  it("直前に使ったばかりのセッションでは書き込まない", async () => {
    const token = await createSession(db, PERSON)
    await grantAdmin(db, COMMAND_LINE_ACTOR, { sub: PERSON.sub, accountName: "old", name: "old" })

    await readActor(requestFor(token))

    expect((await listAdmins(db))[0]?.lastSeen).toBeNull()
  })

  it("admin でない人のセッションは、一覧に何も足さない", async () => {
    const token = await sessionFromYesterday()

    await readActor(requestFor(token))

    expect(await listAdmins(db)).toEqual([])
  })
})

describe("担当者の行との結び付け", () => {
  async function ownerRow(accountName: string): Promise<void> {
    const [service] = await db.insert(s.service).values({ label: "service", token: accountName }).returning({ id: s.service.id })
    await db.insert(s.serviceOwner).values({ serviceId: service?.id ?? "", accountName })
  }

  async function subsOfRows(): Promise<(string | null)[]> {
    return (await db.select().from(s.serviceOwner)).map((row) => row.keycloakSub)
  }

  it("ログインした後に足された担当者の行にも、次のリクエストで sub が入る", async () => {
    const token = await createSession(db, PERSON)
    await readActor(requestFor(token))
    await ownerRow(PERSON.accountName)

    await readActor(requestFor(token))

    expect(await subsOfRows()).toEqual([PERSON.sub])
  })

  it("アカウント名の無いセッションは、どの行にも結び付けない", async () => {
    const token = await createSession(db, { ...PERSON, accountName: "" })
    await ownerRow("")
    await ownerRow("somebody")

    await readActor(requestFor(token))

    expect(await subsOfRows()).toEqual([null, null])
  })
})

describe("認可の 3 通りの応答", () => {
  it.each([
    ["/admins?tab=a", "%2Fadmins%3Ftab%3Da"],
    ["/admins.data?page=2", "%2Fadmins%3Fpage%3D2"],
    ["/admins.data?_routes=routes%2Fadmins", "%2Fadmins"],
    ["/admins.data?page=2&_routes=root", "%2Fadmins%3Fpage%3D2"],
    ["/_.data", "%2F"],
  ])("未ログインで %s に来たら、ログインへ送り、画面のアドレスを戻り先にする", async (path, redirect) => {
    const response = await thrownBy(() => requireActor(requestFor(null, path)))

    expect(response.status).toBe(302)
    expect(response.headers.get("location")).toBe(`/auth/login?redirect=${redirect}`)
  })

  it("ログイン済みで admin でなければ 403。ログインし直しても応答は変わらない", async () => {
    const token = await createSession(db, PERSON)

    expect((await thrownBy(() => requireAdmin(requestFor(token)))).status).toBe(403)
  })

  it("未ログインが admin の要る経路に来たら、403 ではなくログインへ送る", async () => {
    expect((await thrownBy(() => requireAdmin(requestFor(null)))).status).toBe(302)
  })

  it("admin には主体を返す", async () => {
    const token = await createSession(db, PERSON)
    await grantAdmin(db, COMMAND_LINE_ACTOR, PERSON)

    expect((await requireAdmin(requestFor(token))).sub).toBe(PERSON.sub)
  })
})

describe("1 回のリクエストの中での主体の導出", () => {
  function requestWith(token: string, method: string): Request {
    return new Request("http://localhost:5173/admins", {
      method,
      headers: { cookie: sessionCookie(token).split(";")[0] ?? "" },
    })
  }

  it("読むだけのリクエストでは、root と route の導出が同じ結果を 1 回の読み取りで得る", async () => {
    const token = await createSession(db, PERSON)
    await grantAdmin(db, COMMAND_LINE_ACTOR, PERSON)

    await withinOneRequest(async () => {
      const first = await readActor(requestWith(token, "GET"))
      // What a second read would see differently, had it gone to the database.
      await revokeAdmin(db, COMMAND_LINE_ACTOR, PERSON.sub)
      const second = await requireActor(requestWith(token, "GET"))
      const third = await requireAdmin(requestWith(token, "GET"))
      expect(first?.isAdmin).toBe(true)
      expect(second).toBe(first)
      expect(third).toBe(first)
    })
  })

  it("並行する導出は 1 つの読み取りを共有する", async () => {
    const token = await createSession(db, PERSON)

    await withinOneRequest(async () => {
      const [one, other] = await Promise.all([readActor(requestWith(token, "GET")), readActor(requestWith(token, "HEAD"))])
      expect(one).not.toBeNull()
      expect(other).toBe(one)
    })
  })

  it("次のリクエストは読み直すので、admin から外すと次のリクエストから反映される", async () => {
    const token = await createSession(db, PERSON)
    await grantAdmin(db, COMMAND_LINE_ACTOR, PERSON)

    const before = await withinOneRequest(() => readActor(requestWith(token, "GET")))
    await revokeAdmin(db, COMMAND_LINE_ACTOR, PERSON.sub)
    const after = await withinOneRequest(() => readActor(requestWith(token, "GET")))

    expect(before?.isAdmin).toBe(true)
    expect(after?.isAdmin).toBe(false)
  })

  it("書き込みのリクエストでは毎回読むので、action が外した権限を同じリクエストの loader が見る", async () => {
    const token = await createSession(db, PERSON)
    await grantAdmin(db, COMMAND_LINE_ACTOR, PERSON)

    await withinOneRequest(async () => {
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        await grantAdmin(db, COMMAND_LINE_ACTOR, PERSON)
        expect((await readActor(requestWith(token, method)))?.isAdmin, method).toBe(true)
        await revokeAdmin(db, COMMAND_LINE_ACTOR, PERSON.sub)
        expect((await readActor(requestWith(token, method)))?.isAdmin, method).toBe(false)
      }
    })
  })

  it("cookie の無いリクエストは、リクエストの中でも主体が無い", async () => {
    await withinOneRequest(async () => {
      expect(await readActor(new Request("http://localhost:5173/"))).toBeNull()
      expect(await readActor(new Request("http://localhost:5173/"))).toBeNull()
    })
  })
})
