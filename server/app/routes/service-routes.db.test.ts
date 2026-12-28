import { type ActionFunction, createStaticHandler, type LoaderFunction } from "react-router"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { serviceOfRequest } from "~/api/token.server"
import { grantAdmin } from "~/auth/admins.server"
import { createSession, sessionCookie } from "~/auth/session.server"
import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { runIdOf, storeTestRun } from "~/db/_runs.server"
import { COMMAND_LINE_ACTOR } from "~/events.server"
import { addOwner, createService, findService, tokenOf } from "~/services/services.server"

import * as home from "./home"
import * as frame from "./service"
import * as config from "./service-config"
import * as overview from "./service-overview"
import * as plan from "./service-plan"
import * as run from "./service-run"
import * as runs from "./service-runs"
import * as settings from "./service-settings"
import * as setup from "./service-setup"
import * as register from "./services-new"

/** The guards and the intents of the screens of the services, against the test database. */
const db = getDb()

const ALICE = { sub: "sub-alice", accountName: "alice", name: "Alice" }
const BOB = { sub: "sub-bob", accountName: "bob", name: "Bob" }
const ADMIN = { sub: "sub-admin", accountName: "admin", name: "Admin" }

// The generated types of a loader and an action name the parameters of their
// own address; the handler takes the general types.
const handler = createStaticHandler([
  { id: "home", path: "/", loader: home.loader as LoaderFunction },
  { id: "register", path: "/services/new", loader: register.loader as LoaderFunction, action: register.action as ActionFunction },
  {
    id: "frame",
    path: "/services/:id",
    loader: frame.loader as LoaderFunction,
    children: [
      { id: "overview", index: true, loader: overview.loader as LoaderFunction },
      { id: "runs", path: "runs", loader: runs.loader as LoaderFunction },
      { id: "run", path: "runs/:runId", loader: run.loader as LoaderFunction },
      { id: "plan", path: "plan", loader: plan.loader as LoaderFunction },
      { id: "setup", path: "setup", loader: setup.loader as LoaderFunction },
      { id: "settings", path: "settings", loader: settings.loader as LoaderFunction, action: settings.action as ActionFunction },
    ],
  },
  { id: "config", path: "/services/:id/zuke.json", loader: config.loader as LoaderFunction },
])

async function signedIn(person: typeof ALICE): Promise<string> {
  return sessionCookie(await createSession(db, { ...person, idToken: "t" })).split(";")[0] ?? ""
}

interface Answer {
  status: number
  location: string | null
  body: unknown
}

/**
 * What a route answers: a thrown `Response` and a returned one are read the
 * same way. The route is the deepest one of the address, or the one named:
 * the frame of a service is at the address of its overview.
 */
async function ask(path: string, cookie: string | null, fields?: Record<string, string>, routeId?: string): Promise<Answer> {
  const headers = new Headers()
  if (cookie !== null) headers.set("cookie", cookie)
  const request = new Request(`https://zuke.example.jp${path}`, fields === undefined
    ? { headers }
    : { method: "POST", headers, body: new URLSearchParams(fields) })
  // At the address of a service itself, the handler would take the frame: an index route is named.
  const target = routeId ?? (/^\/services\/(?!new$)[^/?]+$/.test(path) ? "overview" : undefined)
  const answer: unknown = await handler.queryRoute(request, target === undefined ? undefined : { routeId: target }).then((value: unknown) => value, (error: unknown) => error)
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

/** The screens of a service that everybody who may see it reads, as what follows the address of the service. */
const READ = ["", "/runs", `/runs/${runIdOf(1)}`, "/setup"]

/** The screens of a service that only an owner opens. */
const OWNED = ["/plan", "/settings"]

let serviceId: string

beforeEach(async () => {
  vi.stubEnv("ZUKE_PUBLIC_URL", "https://zuke.example.jp")
  await emptyDatabase()
  await grantAdmin(db, COMMAND_LINE_ACTOR, ADMIN)
  serviceId = await createService(db, ALICE, { label: "of alice", backup: true })
  await storeTestRun(serviceId, { minute: 1, status: "success" })
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("the screens of a service, for somebody who is not signed in", () => {
  it.each(["/services/new", ...[...READ, ...OWNED, "/zuke.json"].map((suffix) => `service${suffix}`)])("sends %s to sign in and back", async (what) => {
    const path = what.startsWith("service/") || what === "service" ? `/services/${serviceId}${what.slice("service".length)}` : what

    const answer = await ask(path, null)

    expect(answer.status).toBe(302)
    expect(answer.location).toBe(`/auth/login?${new URLSearchParams({ redirect: path }).toString()}`)
  })

  it("sends the frame of a service to sign in", async () => {
    expect((await ask(`/services/${serviceId}`, null, undefined, "frame")).status).toBe(302)
  })

  it("changes nothing on a write", async () => {
    const before = await tokenOf(db, serviceId)

    expect((await ask(`/services/${serviceId}/settings`, null, { intent: "reissue-token" })).status).toBe(302)
    expect((await ask("/services/new", null, { label: "x" })).status).toBe(302)

    expect(await tokenOf(db, serviceId)).toBe(before)
  })

  it("shows the front page with no list of services", async () => {
    expect((await ask("/", null)).body).toStrictEqual({ services: null })
  })
})

describe("the screens of a service, for somebody who may not see it", () => {
  it.each([...READ, ...OWNED, "/zuke.json"])("answers 404 at %j, as for a service that does not exist", async (suffix) => {
    const cookie = await signedIn(BOB)

    expect((await ask(`/services/${serviceId}${suffix}`, cookie)).status).toBe(404)
    expect((await ask(`/services/0199b0a0-0000-7000-8000-00000000dead${suffix}`, cookie)).status).toBe(404)
    expect((await ask(`/services/not-an-id${suffix}`, cookie)).status).toBe(404)
  })

  it("answers 404 for the frame", async () => {
    expect((await ask(`/services/${serviceId}`, await signedIn(BOB), undefined, "frame")).status).toBe(404)
  })

  it.each<Record<string, string>>([
    { intent: "reissue-token" },
    { intent: "add-owner", accountName: "bob" },
    { intent: "rename", label: "of bob" },
  ])("answers 404 to the write %j and changes nothing", async (fields) => {
    const before = await tokenOf(db, serviceId)

    expect((await ask(`/services/${serviceId}/settings`, await signedIn(BOB), fields)).status).toBe(404)

    expect(await tokenOf(db, serviceId)).toBe(before)
    expect(await findService(db, { ...ADMIN, isAdmin: true }, serviceId)).toMatchObject({ label: "of alice", owners: [{ accountName: "alice" }] })
  })

  it("lists none of it on the front page", async () => {
    expect((await ask("/", await signedIn(BOB))).body).toStrictEqual({ services: [] })
  })
})

describe("the screens of a service, for an administrator who is not an owner", () => {
  it("shows the frame, the overview, the history and a run", async () => {
    const cookie = await signedIn(ADMIN)

    expect((await ask(`/services/${serviceId}`, cookie, undefined, "frame")).body).toMatchObject({ service: { id: serviceId, label: "of alice", mine: false }, status: "success" })
    expect((await ask(`/services/${serviceId}`, cookie)).body).toMatchObject({ service: { mine: false }, owners: [{ accountName: "alice", signedIn: true }], policies: [{ policy: "daily" }] })
    expect((await ask(`/services/${serviceId}/runs`, cookie)).body).toMatchObject({ total: 1, runs: [{ id: runIdOf(1) }] })
    expect((await ask(`/services/${serviceId}/runs/${runIdOf(1)}`, cookie)).body).toMatchObject({ run: { id: runIdOf(1), status: "success" } })
  })

  it("shows the copies of the configuration files without what an owner puts on a host", async () => {
    const answer = await ask(`/services/${serviceId}/setup`, await signedIn(ADMIN))

    expect(answer.body).toMatchObject({ setup: null, copies: [{ host: "host-a" }] })
    expect(JSON.stringify(answer.body)).not.toContain(await tokenOf(db, serviceId))
  })

  it.each([...OWNED, "/zuke.json"])("answers 403 at %j", async (suffix) => {
    expect((await ask(`/services/${serviceId}${suffix}`, await signedIn(ADMIN))).status).toBe(403)
  })

  it.each<Record<string, string>>([
    { intent: "reissue-token" },
    { intent: "add-owner", accountName: "admin" },
    { intent: "rename", label: "of the administrator" },
  ])("answers 403 to the write %j and changes nothing", async (fields) => {
    const before = await tokenOf(db, serviceId)

    expect((await ask(`/services/${serviceId}/settings`, await signedIn(ADMIN), fields)).status).toBe(403)

    expect(await tokenOf(db, serviceId)).toBe(before)
    expect(await findService(db, { ...ADMIN, isAdmin: true }, serviceId)).toMatchObject({ label: "of alice", owners: [{ accountName: "alice" }] })
  })

  it("lists the service on the front page", async () => {
    const answer = await ask("/", await signedIn(ADMIN))

    expect(answer.body).toMatchObject({ services: [{ id: serviceId, label: "of alice", status: "success", destinations: [{ name: "object-storage", label: null }], totalBytes: 1200, owners: ["alice"] }] })
  })
})

describe("the front page", () => {
  it("lists the services with a problem first, and then by name", async () => {
    const failing = await createService(db, ALICE, { label: "z fails", backup: true })
    await storeTestRun(failing, { minute: 2, status: "failure" })
    const going = await createService(db, ALICE, { label: "y runs", backup: true })
    await storeTestRun(going, { minute: 3, status: "running" })
    await createService(db, ALICE, { label: "a is not installed", backup: true })
    await createService(db, ALICE, { label: "b is not backed up", backup: false })
    const another = await createService(db, ALICE, { label: "a succeeds", backup: true })
    await storeTestRun(another, { minute: 4, status: "success" })

    const answer = await ask("/", await signedIn(ALICE))

    expect((answer.body as { services: { label: string, status: string }[] }).services.map((one) => [one.label, one.status])).toStrictEqual([
      ["z fails", "failure"],
      ["y runs", "running"],
      ["a succeeds", "success"],
      ["of alice", "success"],
      ["a is not installed", "not-installed"],
      ["b is not backed up", "no-backup"],
    ])
  })
})

describe("the screens of a service, for an owner", () => {
  it("shows the first configuration file with the token, and the command of the scan", async () => {
    const token = await tokenOf(db, serviceId)

    const answer = await ask(`/services/${serviceId}/setup`, await signedIn(ALICE))

    const body = answer.body as { setup: { config: string, scanByArguments: string } }
    expect(JSON.parse(body.setup.config)).toStrictEqual({
      service: { id: serviceId, label: "of alice" },
      server: { url: "https://zuke.example.jp", token },
    })
    expect(body.setup.scanByArguments).toBe(`zuke scan --server https://zuke.example.jp --token ${token} <directory>`)
  })

  it("does not draw a copy of a configuration file that is too large to read", async () => {
    await storeTestRun(serviceId, { minute: 2, status: "running", host: "host-b", policies: [{ name: "daily", note: "x".repeat(70_000) }] })

    const answer = await ask(`/services/${serviceId}/setup`, await signedIn(ALICE))

    expect((answer.body as { copies: { host: string, text: string | null }[] }).copies.map((one) => [one.host, one.text === null])).toStrictEqual([["host-a", false], ["host-b", true]])
  })

  it("gives the configuration file as a file that no cache keeps", async () => {
    const request = new Request(`https://zuke.example.jp/services/${serviceId}/zuke.json`, { headers: { cookie: await signedIn(ALICE) } })
    const answer: unknown = await handler.queryRoute(request)
    if (!(answer instanceof Response)) throw new Error("the route did not answer with a Response")

    expect(answer.headers.get("Content-Disposition")).toBe("attachment; filename=\"zuke.json\"")
    expect(answer.headers.get("Cache-Control")).toBe("private, no-store")
    expect(await answer.json()).toMatchObject({ service: { id: serviceId }, server: { token: await tokenOf(db, serviceId) } })
  })

  it("shows the state of each policy and the newest runs on the overview", async () => {
    await storeTestRun(serviceId, { minute: 5, status: "failure", policy: "weekly", policies: [{ name: "daily", every: "1d", keep_snapshots: 30 }, { name: "weekly", every: "7d", keep_snapshots: 8 }] })

    const cookie = await signedIn(ALICE)
    const answer = await ask(`/services/${serviceId}`, cookie)

    expect(answer.body).toMatchObject({
      service: { mine: true, backup: true },
      policies: [
        { host: "host-a", policy: "daily", inConfig: true, every: "1d", keepSnapshots: 30, finished: { status: "success" }, totalBytes: 1200 },
        { host: "host-a", policy: "weekly", inConfig: true, every: "7d", keepSnapshots: 8, finished: { status: "failure", reason: "the destination refused the connection" }, totalBytes: null },
      ],
      runs: [{ id: runIdOf(5), status: "failure" }, { id: runIdOf(1), status: "success", totalBytes: 1200 }],
    })
    expect((await ask(`/services/${serviceId}`, cookie, undefined, "frame")).body).toMatchObject({ status: "failure" })
  })

  it("shows the history a page at a time, and the first page for a page that is no number", async () => {
    for (let minute = 2; minute <= 55; minute++) await storeTestRun(serviceId, { minute, status: "skipped" })
    const cookie = await signedIn(ALICE)

    const first = (await ask(`/services/${serviceId}/runs`, cookie)).body as { page: number, total: number, runs: { id: string }[] }
    const second = (await ask(`/services/${serviceId}/runs?page=2`, cookie)).body as typeof first
    const far = (await ask(`/services/${serviceId}/runs?page=99`, cookie)).body as typeof first

    expect([first.page, first.total, first.runs.length, first.runs[0]?.id]).toStrictEqual([1, 55, 50, runIdOf(55)])
    expect([second.page, second.runs.length, second.runs.at(-1)?.id]).toStrictEqual([2, 5, runIdOf(1)])
    expect([far.page, far.total, far.runs]).toStrictEqual([99, 55, []])
    for (const page of ["0", "-1", "1.5", "x", "", "1e3"]) {
      expect(((await ask(`/services/${serviceId}/runs?page=${page}`, cookie)).body as typeof first).page).toBe(1)
    }
  })

  it("answers 404 for a run of another service and for an id that no run has", async () => {
    const other = await createService(db, ALICE, { label: "another", backup: true })
    await storeTestRun(other, { minute: 7, status: "success" })
    const cookie = await signedIn(ALICE)

    expect((await ask(`/services/${serviceId}/runs/${runIdOf(7)}`, cookie)).status).toBe(404)
    expect((await ask(`/services/${serviceId}/runs/not-an-id`, cookie)).status).toBe(404)
    expect((await ask(`/services/${other}/runs/${runIdOf(7)}`, cookie)).status).toBe(200)
  })

  it("gives the service a new token, and the one before names no service any more", async () => {
    const before = await tokenOf(db, serviceId)

    const answer = await ask(`/services/${serviceId}/settings`, await signedIn(ALICE), { intent: "reissue-token" })

    expect(answer).toMatchObject({ status: 200, body: { ok: true } })
    const sent = (token: string) => new Request("https://zuke.example.jp/api/v1/scans", { headers: { Authorization: `Bearer ${token}` } })
    expect(await serviceOfRequest(db, sent(before))).toBeNull()
    expect(await serviceOfRequest(db, sent(await tokenOf(db, serviceId)))).toBe(serviceId)
  })

  it("gives the service another name, and keeps its id and its token", async () => {
    const before = await tokenOf(db, serviceId)
    const cookie = await signedIn(ALICE)

    const answer = await ask(`/services/${serviceId}/settings`, cookie, { intent: "rename", label: "  of alice, renamed  " })

    expect(answer).toMatchObject({ status: 200, body: { ok: true } })
    expect((await ask(`/services/${serviceId}`, cookie, undefined, "frame")).body).toMatchObject({ service: { id: serviceId, label: "of alice, renamed" } })
    expect(await tokenOf(db, serviceId)).toBe(before)
  })

  it("adds an owner by the account name, in lower case", async () => {
    const answer = await ask(`/services/${serviceId}/settings`, await signedIn(ALICE), { intent: "add-owner", accountName: " Bob " })

    expect(answer).toMatchObject({ status: 200, body: { ok: true } })
    // Signing in is what gives the row its person.
    expect((await ask(`/services/${serviceId}`, await signedIn(BOB))).body).toMatchObject({ service: { mine: true } })
  })

  it("marks the row of the reader among the owners", async () => {
    await addOwner(db, ALICE, { id: serviceId, label: "of alice" }, "bob")

    const answer = await ask(`/services/${serviceId}/settings`, await signedIn(ALICE))

    expect(answer.body).toMatchObject({ owners: [{ accountName: "alice", me: true, signedIn: true }, { accountName: "bob", me: false, signedIn: false }] })
  })

  it.each([
    ["an empty name of an account", { intent: "add-owner", accountName: "  " }, 400],
    ["a name of an account with a space", { intent: "add-owner", accountName: "bob smith" }, 400],
    ["no name of an account", { intent: "add-owner" }, 400],
    ["somebody who is an owner already", { intent: "add-owner", accountName: "ALICE" }, 409],
    ["an empty name of the service", { intent: "rename", label: "   " }, 400],
    ["a name of the service of two lines", { intent: "rename", label: "a\nb" }, 400],
    ["a name of the service that is too long", { intent: "rename", label: "a".repeat(101) }, 400],
    ["no name of the service", { intent: "rename" }, 400],
    ["an intent that it does not know", { intent: "end" }, 400],
    ["no intent", {}, 400],
    ["an owner that is not there", { intent: "remove-owner", ownerId: "0199b0a0-0000-7000-8000-00000000dead" }, 410],
  ] as const)("refuses %s", async (_what, fields, status) => {
    const answer = await ask(`/services/${serviceId}/settings`, await signedIn(ALICE), fields)

    expect(answer).toMatchObject({ status, body: { ok: false } })
    expect(await findService(db, { ...ADMIN, isAdmin: true }, serviceId)).toMatchObject({ label: "of alice", owners: [{ accountName: "alice" }] })
  })

  it("refuses to remove the only owner who was signed in", async () => {
    const [alice] = (await findService(db, { ...ADMIN, isAdmin: true }, serviceId))?.owners ?? []

    const answer = await ask(`/services/${serviceId}/settings`, await signedIn(ALICE), { intent: "remove-owner", ownerId: alice?.id ?? "" })

    expect(answer).toMatchObject({ status: 409, body: { ok: false } })
  })

  it("goes to the front page after an owner removes themselves", async () => {
    await addOwner(db, ALICE, { id: serviceId, label: "of alice" }, "bob")
    const bobCookie = await signedIn(BOB)
    await ask("/", bobCookie)
    const [alice] = (await findService(db, { ...ADMIN, isAdmin: true }, serviceId))?.owners ?? []
    const aliceCookie = await signedIn(ALICE)

    const answer = await ask(`/services/${serviceId}/settings`, aliceCookie, { intent: "remove-owner", ownerId: alice?.id ?? "" })

    expect(answer).toMatchObject({ status: 302, location: "/" })
    expect((await ask(`/services/${serviceId}`, aliceCookie)).status).toBe(404)
    expect((await ask(`/services/${serviceId}`, bobCookie)).body).toMatchObject({ service: { mine: true } })
  })
})

describe("registering a service", () => {
  it("makes the service for the person and goes to the steps that put zuke on a host", async () => {
    const cookie = await signedIn(BOB)

    const answer = await ask("/services/new", cookie, { label: "  of bob  " })

    expect(answer.status).toBe(302)
    const id = /^\/services\/([0-9a-f-]{36})\/setup$/.exec(answer.location ?? "")?.[1] ?? ""
    expect((await ask(`/services/${id}`, cookie, undefined, "frame")).body).toMatchObject({ service: { label: "of bob", backup: true, mine: true }, status: "not-installed" })
    expect((await ask(`/services/${id}`, cookie)).body).toMatchObject({ owners: [{ accountName: "bob", signedIn: true }], policies: [], runs: [] })
  })

  it("goes to the overview of a service that is not backed up", async () => {
    const cookie = await signedIn(BOB)

    const answer = await ask("/services/new", cookie, { label: "of bob", backup: "no" })

    const id = /^\/services\/([0-9a-f-]{36})$/.exec(answer.location ?? "")?.[1] ?? ""
    expect((await ask(`/services/${id}`, cookie, undefined, "frame")).body).toMatchObject({ service: { backup: false }, status: "no-backup" })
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

    expect(answer.location).toMatch(/\/setup$/)
  })
})
