import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { createRoutesStub } from "react-router"
import { beforeEach, describe, expect, it } from "vitest"

import { grantAdmin, revokeAdminOnScreen } from "~/auth/admins.server"
import { createSession, sessionCookie } from "~/auth/session.server"
import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { COMMAND_LINE_ACTOR } from "~/events.server"
import { addOwner, createService, reissueToken, tokenOf } from "~/services/services.server"

import Events, { loader } from "./events"

/** Who may read the record of the operations, and what the page says of each record. */
const db = getDb()

const ADMIN = { sub: "sub-admin", accountName: "admin", name: "Admin" }
const ALICE = { sub: "sub-alice", accountName: "alice", name: "Alice" }
const BOB = { sub: "sub-bob", accountName: "bob", name: "Bob" }

async function signedIn(person: typeof ADMIN): Promise<string> {
  return sessionCookie(await createSession(db, { ...person, idToken: "t" })).split(";")[0] ?? ""
}

function args(cookie: string | null) {
  const headers = new Headers()
  if (cookie !== null) headers.set("cookie", cookie)
  return { request: new Request("https://zuke.example.jp/admins/events", { headers }), params: {}, context: {} } as never
}

async function thrown(work: () => Promise<unknown>): Promise<Response> {
  const answer = await work().then(() => null, (error: unknown) => error)
  if (!(answer instanceof Response)) throw new Error("expected a Response to be thrown")
  return answer
}

function render(loaderData: Awaited<ReturnType<typeof loader>>): string {
  const Stub = createRoutesStub([{ path: "/admins/events", Component: () => createElement(Events, { loaderData } as never) }])
  return renderToStaticMarkup(createElement(Stub, { initialEntries: ["/admins/events"] }))
}

beforeEach(async () => {
  await emptyDatabase()
  await grantAdmin(db, COMMAND_LINE_ACTOR, ADMIN)
})

describe("the page of the record of the operations", () => {
  it("sends somebody who is not signed in to sign in", async () => {
    const answer = await thrown(() => loader(args(null)))

    expect(answer.status).toBe(302)
    expect(answer.headers.get("Location")).toBe("/auth/login?redirect=%2Fadmins%2Fevents")
  })

  it("is refused to an owner of a service, who is not an administrator", async () => {
    await createService(db, ALICE, { label: "of alice", backup: true })
    const cookie = await signedIn(ALICE)

    expect((await thrown(() => loader(args(cookie)))).status).toBe(403)
  })

  it("shows an administrator every record, the newest first, with who did what to what", async () => {
    const id = await createService(db, ALICE, { label: "of alice", backup: true })
    await addOwner(db, ALICE, { id, label: "of alice" }, "bob")
    await reissueToken(db, ALICE, { id, label: "of alice" })
    await grantAdmin(db, ADMIN, BOB)
    await revokeAdminOnScreen(db, ADMIN, BOB.sub)

    const data = await loader(args(await signedIn(ADMIN)))

    expect(data.events.map((one) => [one.actor, one.action, one.subject, one.subjectId, one.about])).toStrictEqual([
      ["Admin (admin)", "revoke-admin", "Bob", "sub-bob", []],
      ["Admin (admin)", "grant-admin", "Bob", "sub-bob", []],
      ["Alice (alice)", "reissue-token", "of alice", id, []],
      ["Alice (alice)", "add-owner", "of alice", id, ["bob"]],
      ["Alice (alice)", "register-service", "of alice", id, []],
      ["command line", "grant-admin", "Admin", "sub-admin", []],
    ])
    const html = render(data)
    for (const label of ["管理者を削除", "管理者を追加", "token を再発行", "担当者を追加", "サービスを登録"]) expect(html).toContain(label)
    // The id, which does not change, is beside the name that the subject had.
    expect(html).toContain(id)
    expect(html).not.toContain(await tokenOf(db, id))
  })

  it("says so when nothing is recorded", () => {
    expect(render({ query: { actions: [], size: 20, page: 1 }, any: false, total: 0, page: 1, choices: [], events: [] })).toContain("まだありません。")
  })
})
