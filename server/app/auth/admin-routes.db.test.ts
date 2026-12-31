import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { createRoutesStub } from "react-router"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { emptyDatabase } from "~/db/_empty.server"
import { getDb } from "~/db/client.server"
import { COMMAND_LINE_ACTOR } from "~/events.server"
import Admins, { action, loader } from "~/routes/admins"
import { loader as frameLoader } from "~/routes/admins-frame"
import { action as accept } from "~/routes/admins-invite"

import { grantAdmin, isAdmin, listAdmins } from "./admins.server"
import { invitationTokenOf } from "./invitation-link"
import { openInvitations } from "./invitations.server"
import { createSession, sessionCookie } from "./session.server"

/** The guards and the intents of the two screens of administrators, against the test database. */
const db = getDb()

const ADMIN = { sub: "admin", accountName: "admin", name: "Admin" }
const OTHER = { sub: "other", accountName: "other", name: "Other" }

beforeEach(async () => {
  vi.stubEnv("ZUKE_PUBLIC_URL", "https://zuke.example.jp")
  await emptyDatabase()
  await grantAdmin(db, COMMAND_LINE_ACTOR, ADMIN)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

async function signedIn(person: typeof ADMIN): Promise<string> {
  return sessionCookie(await createSession(db, { ...person, idToken: "t" })).split(";")[0] ?? ""
}

function args(cookie: string | null, fields?: Record<string, string>) {
  const headers = new Headers()
  if (cookie !== null) headers.set("cookie", cookie)
  const request = new Request("https://zuke.example.jp/admins", fields === undefined
    ? { headers }
    : { method: "POST", headers, body: new URLSearchParams(fields) })
  return { request, params: {}, context: {} } as never
}

async function statusThrown(work: () => Promise<unknown>): Promise<number> {
  const thrown = await work().then(() => null, (error: unknown) => error)
  if (!(thrown instanceof Response)) throw new Error("expected a Response to be thrown")
  return thrown.status
}

describe("the list of administrators", () => {
  it("is refused to a reader who is not an administrator, and nothing is changed", async () => {
    const cookie = await signedIn(OTHER)

    expect(await statusThrown(() => loader(args(cookie)))).toBe(403)
    // The frame around the screens of the administrators asks for one itself.
    expect(await statusThrown(() => frameLoader(args(cookie)))).toBe(403)
    expect(await statusThrown(() => frameLoader(args(null)))).toBe(302)
    const writes: Record<string, string>[] = [{ intent: "create-invitation" }, { intent: "revoke-admin", sub: ADMIN.sub }]
    for (const fields of writes) {
      expect(await statusThrown(() => action(args(cookie, fields)))).toBe(403)
      expect(await statusThrown(() => action(args(null, fields)))).toBe(302)
    }
    expect(await openInvitations(db)).toEqual([])
    expect(await isAdmin(db, ADMIN.sub)).toBe(true)
  })

  it("makes a link under the public address that the invited person can accept once", async () => {
    const made = await action(args(await signedIn(ADMIN), { intent: "create-invitation" }))
    if (made.data.status !== "ok" || made.data.done !== "invited") throw new Error("no link")
    const link = new URL(made.data.link)
    expect(link.origin + link.pathname).toBe("https://zuke.example.jp/admins/invite")
    const token = invitationTokenOf(link.hash) ?? ""

    const invited = await signedIn(OTHER)
    expect(await statusThrown(() => accept(args(invited, { token })))).toBe(302)

    expect((await listAdmins(db)).map((one) => one.accountName)).toEqual(["admin", "other"])
    expect(await accept(args(await signedIn({ ...OTHER, sub: "third" }), { token }))).toEqual({ outcome: "used" })
  })

  it("responds to a refusal with its status", async () => {
    const cookie = await signedIn(ADMIN)

    expect((await action(args(cookie, { intent: "revoke-admin", sub: ADMIN.sub }))).init?.status).toBe(409)
    expect((await action(args(cookie, { intent: "revoke-admin", sub: "nobody" }))).init?.status).toBe(410)
    expect((await action(args(cookie, { intent: "cancel-invitation", invitationId: "x" }))).init?.status).toBe(410)
    expect(await statusThrown(() => action(args(cookie, { intent: "other" })))).toBe(400)
  })

  it("draws the administrators and the open invitations, and offers to take away everybody but the reader", async () => {
    await grantAdmin(db, COMMAND_LINE_ACTOR, OTHER)
    const cookie = await signedIn(ADMIN)
    await action(args(cookie, { intent: "create-invitation" }))
    const loaded = await loader(args(cookie))
    const Stub = createRoutesStub([{ path: "/", id: "admins", Component: Admins as never }])

    const html = renderToStaticMarkup(createElement(Stub, { initialEntries: ["/"], hydrationData: { loaderData: { admins: loaded } } }))

    expect(html).toContain("Admin")
    expect(html.match(/value="revoke-admin"/g)).toHaveLength(1)
    expect(html).toContain(`name="sub" value="${OTHER.sub}"`)
    expect(html).not.toContain(`name="sub" value="${ADMIN.sub}"`)
    expect(html).toContain("value=\"cancel-invitation\"")
  })
})
