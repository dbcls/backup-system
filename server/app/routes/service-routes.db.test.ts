import { type ActionFunction, createStaticHandler, type LoaderFunction } from "react-router"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { serviceOfRequest } from "~/api/token.server"
import { grantAdmin } from "~/auth/admins.server"
import { createSession, sessionCookie } from "~/auth/session.server"
import { getDb } from "~/db/client.server"
import { COMMAND_LINE_ACTOR } from "~/events.server"
import { emptyDatabase } from "~/db/_empty.server"
import { addOwner, createService, findService, tokenOf } from "~/services/services.server"

import * as home from "./home"
import * as detail from "./service"
import * as config from "./service-config"
import * as plan from "./service-plan"
import * as register from "./services-new"

/** The guards and the intents of the pages of the services, against the test database. */
const db = getDb()

const ALICE = { sub: "sub-alice", accountName: "alice", name: "Alice" }
const BOB = { sub: "sub-bob", accountName: "bob", name: "Bob" }
const ADMIN = { sub: "sub-admin", accountName: "admin", name: "Admin" }

// The generated types of a loader and an action name the parameters of their
// own address; the handler takes the general types.
const handler = createStaticHandler([
  { id: "home", path: "/", loader: home.loader as LoaderFunction },
  { id: "register", path: "/services/new", loader: register.loader as LoaderFunction, action: register.action as ActionFunction },
  { id: "detail", path: "/services/:id", loader: detail.loader as LoaderFunction, action: detail.action as ActionFunction },
  { id: "config", path: "/services/:id/zuke.json", loader: config.loader as LoaderFunction },
  { id: "plan", path: "/services/:id/plan", loader: plan.loader as LoaderFunction },
])

async function signedIn(person: typeof ALICE): Promise<string> {
  return sessionCookie(await createSession(db, { ...person, idToken: "t" })).split(";")[0] ?? ""
}

interface Answer {
  status: number
  location: string | null
  body: unknown
}

/** What a route answers: a thrown `Response` and a returned one are read the same way. */
async function ask(path: string, cookie: string | null, fields?: Record<string, string>): Promise<Answer> {
  const headers = new Headers()
  if (cookie !== null) headers.set("cookie", cookie)
  const request = new Request(`https://zuke.example.jp${path}`, fields === undefined
    ? { headers }
    : { method: "POST", headers, body: new URLSearchParams(fields) })
  const answer: unknown = await handler.queryRoute(request).then((value: unknown) => value, (error: unknown) => error)
  if (!(answer instanceof Response)) return { status: 200, location: null, body: answer }
  // The handler makes a JSON response of what a route returns with `data()`.
  const text = await answer.text()
  let body: unknown = text
  try {
    body = JSON.parse(text)
  } catch {
    // Not JSON: a redirect or a refusal with no body.
  }
  return { status: answer.status, location: answer.headers.get("Location"), body }
}

let serviceId: string

beforeEach(async () => {
  vi.stubEnv("ZUKE_PUBLIC_URL", "https://zuke.example.jp")
  await emptyDatabase()
  await grantAdmin(db, COMMAND_LINE_ACTOR, ADMIN)
  serviceId = await createService(db, ALICE, { label: "of alice", backup: true })
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("the pages of a service, for somebody who is not signed in", () => {
  it.each([
    ["/services/new", "/services/new"],
    ["the service", ""],
    ["the configuration file", "/zuke.json"],
    ["the page of the scan results", "/plan"],
  ])("sends %s to sign in and back", async (what, suffix) => {
    const path = what === "/services/new" ? what : `/services/${serviceId}${suffix}`

    const answer = await ask(path, null)

    expect(answer.status).toBe(302)
    expect(answer.location).toBe(`/auth/login?${new URLSearchParams({ redirect: path }).toString()}`)
  })

  it("changes nothing on a write", async () => {
    const before = await tokenOf(db, serviceId)

    expect((await ask(`/services/${serviceId}`, null, { intent: "reissue-token" })).status).toBe(302)
    expect((await ask("/services/new", null, { label: "x" })).status).toBe(302)

    expect(await tokenOf(db, serviceId)).toBe(before)
  })

  it("shows the front page with no list of services", async () => {
    expect((await ask("/", null)).body).toStrictEqual({ services: null })
  })
})

describe("the pages of a service, for somebody who may not see it", () => {
  it.each(["", "/zuke.json", "/plan"])("answers 404 at %j, as for a service that does not exist", async (suffix) => {
    const cookie = await signedIn(BOB)

    expect((await ask(`/services/${serviceId}${suffix}`, cookie)).status).toBe(404)
    expect((await ask(`/services/0199b0a0-0000-7000-8000-00000000dead${suffix}`, cookie)).status).toBe(404)
    expect((await ask(`/services/not-an-id${suffix}`, cookie)).status).toBe(404)
  })

  it.each<Record<string, string>>([
    { intent: "reissue-token" },
    { intent: "add-owner", accountName: "bob" },
  ])("answers 404 to the write %j and changes nothing", async (fields) => {
    const before = await tokenOf(db, serviceId)

    expect((await ask(`/services/${serviceId}`, await signedIn(BOB), fields)).status).toBe(404)

    expect(await tokenOf(db, serviceId)).toBe(before)
    expect((await findService(db, { ...ADMIN, isAdmin: true }, serviceId))?.owners).toHaveLength(1)
  })

  it("lists none of it on the front page", async () => {
    expect((await ask("/", await signedIn(BOB))).body).toStrictEqual({ services: [] })
  })
})

describe("the pages of a service, for an administrator who is not an owner", () => {
  it("shows the service without what an owner puts on a host", async () => {
    const answer = await ask(`/services/${serviceId}`, await signedIn(ADMIN))

    expect(answer.body).toMatchObject({ service: { id: serviceId, mine: false }, setup: null })
    expect(JSON.stringify(answer.body)).not.toContain(await tokenOf(db, serviceId))
  })

  it("answers 403 for the configuration file", async () => {
    expect((await ask(`/services/${serviceId}/zuke.json`, await signedIn(ADMIN))).status).toBe(403)
  })

  it.each<Record<string, string>>([
    { intent: "reissue-token" },
    { intent: "add-owner", accountName: "admin" },
  ])("answers 403 to the write %j and changes nothing", async (fields) => {
    const before = await tokenOf(db, serviceId)

    expect((await ask(`/services/${serviceId}`, await signedIn(ADMIN), fields)).status).toBe(403)

    expect(await tokenOf(db, serviceId)).toBe(before)
    expect((await findService(db, { ...ADMIN, isAdmin: true }, serviceId))?.owners).toHaveLength(1)
  })

  it("lists the service on the front page", async () => {
    const answer = await ask("/", await signedIn(ADMIN))

    expect(answer.body).toMatchObject({ services: [{ id: serviceId, label: "of alice", owners: ["alice"] }] })
  })
})

describe("the pages of a service, for an owner", () => {
  it("shows the first configuration file with the token, and the command of the scan", async () => {
    const token = await tokenOf(db, serviceId)

    const answer = await ask(`/services/${serviceId}`, await signedIn(ALICE))

    const body = answer.body as { setup: { config: string, scanCommand: string } }
    expect(JSON.parse(body.setup.config)).toStrictEqual({
      service: { id: serviceId, label: "of alice" },
      server: { url: "https://zuke.example.jp", token },
    })
    expect(body.setup.scanCommand).toBe(`zuke scan --server https://zuke.example.jp --token ${token} <directory>`)
  })

  it("gives the configuration file as a file that no cache keeps", async () => {
    const request = new Request(`https://zuke.example.jp/services/${serviceId}/zuke.json`, { headers: { cookie: await signedIn(ALICE) } })
    const answer: unknown = await handler.queryRoute(request)
    if (!(answer instanceof Response)) throw new Error("the route did not answer with a Response")

    expect(answer.headers.get("Content-Disposition")).toBe("attachment; filename=\"zuke.json\"")
    expect(answer.headers.get("Cache-Control")).toBe("private, no-store")
    expect(await answer.json()).toMatchObject({ service: { id: serviceId }, server: { token: await tokenOf(db, serviceId) } })
  })

  it("gives the service a new token, and the one before names no service any more", async () => {
    const before = await tokenOf(db, serviceId)

    const answer = await ask(`/services/${serviceId}`, await signedIn(ALICE), { intent: "reissue-token" })

    expect(answer).toMatchObject({ status: 200, body: { ok: true } })
    const sent = (token: string) => new Request("https://zuke.example.jp/api/v1/scans", { headers: { Authorization: `Bearer ${token}` } })
    expect(await serviceOfRequest(db, sent(before))).toBeNull()
    expect(await serviceOfRequest(db, sent(await tokenOf(db, serviceId)))).toBe(serviceId)
  })

  it("adds an owner by the account name, in lower case", async () => {
    const answer = await ask(`/services/${serviceId}`, await signedIn(ALICE), { intent: "add-owner", accountName: " Bob " })

    expect(answer).toMatchObject({ status: 200, body: { ok: true } })
    // Signing in is what gives the row its person.
    expect((await ask(`/services/${serviceId}`, await signedIn(BOB))).body).toMatchObject({ service: { mine: true } })
  })

  it.each([
    ["an empty name", { intent: "add-owner", accountName: "  " }, 400],
    ["a name with a space", { intent: "add-owner", accountName: "bob smith" }, 400],
    ["no name", { intent: "add-owner" }, 400],
    ["somebody who is an owner already", { intent: "add-owner", accountName: "ALICE" }, 409],
    ["an intent that it does not know", { intent: "end" }, 400],
    ["no intent", {}, 400],
    ["an owner that is not there", { intent: "remove-owner", ownerId: "0199b0a0-0000-7000-8000-00000000dead" }, 410],
  ] as const)("refuses %s", async (_what, fields, status) => {
    const answer = await ask(`/services/${serviceId}`, await signedIn(ALICE), fields)

    expect(answer).toMatchObject({ status, body: { ok: false } })
    expect((await findService(db, { ...ADMIN, isAdmin: true }, serviceId))?.owners).toHaveLength(1)
  })

  it("refuses to remove the only owner who was signed in", async () => {
    const [alice] = (await findService(db, { ...ADMIN, isAdmin: true }, serviceId))?.owners ?? []

    const answer = await ask(`/services/${serviceId}`, await signedIn(ALICE), { intent: "remove-owner", ownerId: alice?.id ?? "" })

    expect(answer).toMatchObject({ status: 409, body: { ok: false } })
  })

  it("goes to the front page after an owner removes themselves", async () => {
    await addOwner(db, ALICE, { id: serviceId, label: "of alice" }, "bob")
    const bobCookie = await signedIn(BOB)
    await ask("/", bobCookie)
    const [alice] = (await findService(db, { ...ADMIN, isAdmin: true }, serviceId))?.owners ?? []
    const aliceCookie = await signedIn(ALICE)

    const answer = await ask(`/services/${serviceId}`, aliceCookie, { intent: "remove-owner", ownerId: alice?.id ?? "" })

    expect(answer).toMatchObject({ status: 302, location: "/" })
    expect((await ask(`/services/${serviceId}`, aliceCookie)).status).toBe(404)
    expect((await ask(`/services/${serviceId}`, bobCookie)).body).toMatchObject({ service: { mine: true } })
  })
})

describe("registering a service", () => {
  it("makes the service for the person and goes to its page", async () => {
    const cookie = await signedIn(BOB)

    const answer = await ask("/services/new", cookie, { label: "  of bob  ", backup: "no" })

    expect(answer.status).toBe(302)
    const id = answer.location?.replace("/services/", "") ?? ""
    expect((await ask(`/services/${id}`, cookie)).body).toMatchObject({
      service: { label: "of bob", backup: false, mine: true, owners: [{ accountName: "bob", signedIn: true }] },
    })
  })

  it.each([
    ["no name", {}],
    ["an empty name", { label: "   " }],
    ["a name of two lines", { label: "a\nb" }],
    ["a name that is too long", { label: "a".repeat(101) }],
  ])("refuses %s with 400 and makes no service", async (_what, fields) => {
    const cookie = await signedIn(BOB)

    expect((await ask("/services/new", cookie, fields)).status).toBe(400)
    expect((await ask("/", cookie)).body).toStrictEqual({ services: [] })
  })

  it("backs the service up unless the form says not to", async () => {
    const cookie = await signedIn(BOB)

    const answer = await ask("/services/new", cookie, { label: "s", backup: "something else" })

    const id = answer.location?.replace("/services/", "") ?? ""
    expect((await ask(`/services/${id}`, cookie)).body).toMatchObject({ service: { backup: true } })
  })
})
