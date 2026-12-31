import { createHash } from "node:crypto"

import { eq } from "drizzle-orm"
import { type ActionFunction, createStaticHandler, type LoaderFunction } from "react-router"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { scanLimits, storeScan } from "~/api/scans.server"
import { serviceOfRequest } from "~/api/token.server"
import { grantAdmin } from "~/auth/admins.server"
import { createSession, sessionCookie } from "~/auth/session.server"
import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { runIdOf, storeTestRun } from "~/db/_runs.server"
import { hostConfig, run as runRow, service } from "~/db/schema"
import { createDestination } from "~/destinations/destinations.server"
import { COMMAND_LINE_ACTOR } from "~/events.server"
import { readPlan, savePlan } from "~/plan/plan.server"
import { addOwner, createService, findService, linksOf, tokenOf } from "~/services/services.server"

import * as home from "./home"
import * as frame from "./service"
import * as config from "./service-config"
import * as overview from "./service-overview"
import * as plan from "./service-plan"
import * as run from "./service-run"
import * as runs from "./service-runs"
import * as settings from "./service-settings"
import * as setup from "./service-setup"

/** The guards and the intents of the screens of the services, against the test database. */
const db = getDb()

const ALICE = { sub: "sub-alice", accountName: "alice", name: "Alice" }
const BOB = { sub: "sub-bob", accountName: "bob", name: "Bob" }
const ADMIN = { sub: "sub-admin", accountName: "admin", name: "Admin" }

// The generated types of a loader and an action name the parameters of their
// own address; the handler takes the general types.
const handler = createStaticHandler([
  { id: "home", path: "/", loader: home.loader as LoaderFunction, action: home.action as ActionFunction },
  {
    id: "frame",
    path: "/services/:id",
    loader: frame.loader as LoaderFunction,
    children: [
      { id: "overview", index: true, loader: overview.loader as LoaderFunction },
      { id: "runs", path: "runs", loader: runs.loader as LoaderFunction },
      { id: "run", path: "runs/:runId", loader: run.loader as LoaderFunction },
      { id: "plan", path: "plan", loader: plan.loader as LoaderFunction, action: plan.action as ActionFunction },
      { id: "setup", path: "setup", loader: setup.loader as LoaderFunction },
      { id: "settings", path: "settings", loader: settings.loader as LoaderFunction, action: settings.action as ActionFunction },
    ],
  },
  { id: "config", path: "/services/:id/zuke.json", loader: config.loader as LoaderFunction },
])

async function signedIn(person: typeof ALICE): Promise<string> {
  return sessionCookie(await createSession(db, { ...person, idToken: "t" })).split(";")[0] ?? ""
}

/** The fields of a form. Pairs, for a name that a form sends more than once. */
type Fields = Record<string, string> | [string, string][]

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
async function ask(path: string, cookie: string | null, fields?: Fields, routeId?: string): Promise<Answer> {
  const headers = new Headers()
  if (cookie !== null) headers.set("cookie", cookie)
  const request = new Request(`https://zuke.example.jp${path}`, fields === undefined
    ? { headers }
    : { method: "POST", headers, body: new URLSearchParams(fields) })
  // At the address of a service itself, the handler would take the frame: an index route is named.
  const target = routeId ?? (/^\/services\/[^/?]+$/.test(path) ? "overview" : undefined)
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
type HomeBody = Awaited<ReturnType<typeof home.loader>>

/** The front page of a person who has services to see. */
async function listOf(cookie: string, path = "/") {
  const body = (await ask(path, cookie)).body as HomeBody
  if (body.view !== "list") throw new Error(`the front page shows ${body.view}`)
  return body
}

const namesOn = async (cookie: string, path = "/") => (await listOf(cookie, path)).listing.rows.map((one) => one.label)

const serviceCount = async () => (await db.select({ id: service.id }).from(service)).length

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
  it.each([...READ, ...OWNED, "/zuke.json"])("sends the screen of a service at %j to sign in and back", async (suffix) => {
    const path = `/services/${serviceId}${suffix}`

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
    expect((await ask("/", null, { label: "x" })).status).toBe(302)

    expect(await tokenOf(db, serviceId)).toBe(before)
    expect(await serviceCount()).toBe(1)
  })

  it("shows the front page with no list of services", async () => {
    expect((await ask("/", null)).body).toStrictEqual({ view: "sign-in" })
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

  it("shows the first steps on the front page, and nothing of the service", async () => {
    expect((await ask("/", await signedIn(BOB))).body).toStrictEqual({ view: "first" })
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
    const body = await listOf(await signedIn(ADMIN))

    expect(body).toMatchObject({ isAdmin: true, listing: { total: 1, rows: [{ id: serviceId, label: "of alice", status: "success", destinations: [{ name: "object-storage", label: null }], totalBytes: 1200, mine: false }] } })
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

    const body = await listOf(await signedIn(ALICE))

    expect(body.listing.rows.map((one) => [one.label, one.status])).toStrictEqual([
      ["z fails", "failure"],
      ["y runs", "running"],
      ["a succeeds", "success"],
      ["of alice", "success"],
      ["a is not installed", "not-installed"],
      ["b is not backed up", "no-backup"],
    ])
  })

  it("shows an administrator who owns no service the services of everybody, and none of them as their own", async () => {
    await createService(db, BOB, { label: "of bob", backup: true })
    const cookie = await signedIn(ADMIN)

    expect((await namesOn(cookie)).sort()).toStrictEqual(["of alice", "of bob"])
    const mine = await listOf(cookie, "/?mine=1")
    expect([mine.query.mine, mine.listing.total, mine.listing.choices.mine]).toStrictEqual([true, 0, 0])
  })

  it.each(["", "?mine=", "?mine=0", "?mine=1", "?size=all&page=9"])("shows an owner their own services only at /%s", async (search) => {
    await createService(db, BOB, { label: "of bob", backup: true })

    const body = await listOf(await signedIn(ALICE), `/${search}`)

    expect(body.listing.rows.map((one) => one.label)).toStrictEqual(["of alice"])
    expect(body.isAdmin).toBe(false)
  })

  it("tells an owner nothing of a destination that only a service of somebody else has", async () => {
    const other = await createService(db, BOB, { label: "of bob", backup: true })
    await storeTestRun(other, { minute: 2, status: "success", policies: [{ name: "daily", destination: { name: "only-of-bob" } }] })
    const cookie = await signedIn(ALICE)

    for (const search of ["?destination=only-of-bob", "?unregistered=1&destination=only-of-bob"]) {
      expect(await namesOn(cookie, `/${search}`)).not.toContain("of bob")
    }
    // The name that the address has is a choice, with no service: nothing of the other service is in it.
    const { listing } = await listOf(cookie, "/?destination=only-of-bob")
    expect(listing).toMatchObject({ total: 0, rows: [], choices: { destinations: [{ name: "only-of-bob", label: "only-of-bob", count: 0 }], unregistered: 1 } })
  })

  it("applies the address to the services that the person may see", async () => {
    await createService(db, ALICE, { label: "ｚｕｋｅ", backup: false })
    const cookie = await signedIn(ALICE)

    expect(await namesOn(cookie, "/?name=ZUKE")).toStrictEqual(["ｚｕｋｅ"])
    expect(await namesOn(cookie, "/?status=success")).toStrictEqual(["of alice"])
    expect(await namesOn(cookie, "/?sort=size&order=asc")).toStrictEqual(["of alice", "ｚｕｋｅ"])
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
        { host: "host-a", policy: "weekly", inConfig: true, every: "7d", keepSnapshots: 8, finished: { status: "failure", problem: "the destination refused the connection" }, totalBytes: null },
      ],
      runs: [{ id: runIdOf(5), status: "failure" }, { id: runIdOf(1), status: "success", totalBytes: 1200 }],
    })
    expect((await ask(`/services/${serviceId}`, cookie, undefined, "frame")).body).toMatchObject({ status: "failure" })
  })

  it("shows the history a page at a time, and the first page for a page that is no number", async () => {
    for (let minute = 2; minute <= 55; minute++) await storeTestRun(serviceId, { minute, status: "skipped" })
    const cookie = await signedIn(ALICE)

    const first = (await ask(`/services/${serviceId}/runs`, cookie)).body as { page: number, total: number, runs: { id: string }[] }
    const third = (await ask(`/services/${serviceId}/runs?page=3`, cookie)).body as typeof first
    const far = (await ask(`/services/${serviceId}/runs?page=99`, cookie)).body as typeof first

    expect([first.page, first.total, first.runs.length, first.runs[0]?.id]).toStrictEqual([1, 55, 20, runIdOf(55)])
    expect([third.page, third.runs.length, third.runs.at(-1)?.id]).toStrictEqual([3, 15, runIdOf(1)])
    // A page after the last one shows the last one.
    expect([far.page, far.total, far.runs]).toStrictEqual([3, 55, third.runs])
    for (const page of ["0", "-1", "1.5", "x", "", "1e3"]) {
      expect(((await ask(`/services/${serviceId}/runs?page=${page}`, cookie)).body as typeof first).page).toBe(1)
    }
  })

  it("keeps the history to what the address asks for, and says how many files a partial run left out", async () => {
    await storeTestRun(serviceId, { minute: 2, status: "partial" })
    await storeTestRun(serviceId, { minute: 3, status: "failure", policy: "weekly" })
    const cookie = await signedIn(ALICE)
    const history = async (search: string) => (await ask(`/services/${serviceId}/runs${search}`, cookie)).body as { total: number, runs: { id: string, problem: string | null }[] }

    expect(await history("?status=partial&status=success&policy=daily")).toMatchObject({
      total: 2,
      runs: [{ id: runIdOf(2), problem: "コピーできなかったファイルが 1 個あります。" }, { id: runIdOf(1), problem: null }],
    })
    expect(await history("?policy=daily&status=failure")).toMatchObject({ total: 0, runs: [] })
    expect(await history("?host=nobody")).toMatchObject({ total: 0, runs: [] })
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
    ["an intent that it does not know", { intent: "delete-service" }, 400],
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

    const answer = await ask("/", cookie, { label: "  of bob  " })

    expect(answer.status).toBe(302)
    const id = /^\/services\/([0-9a-f-]{36})\/setup$/.exec(answer.location ?? "")?.[1] ?? ""
    expect((await ask(`/services/${id}`, cookie, undefined, "frame")).body).toMatchObject({ service: { label: "of bob", backup: true, mine: true }, status: "not-installed" })
    expect((await ask(`/services/${id}`, cookie)).body).toMatchObject({ owners: [{ accountName: "bob", signedIn: true }], policies: [], runs: [] })
  })

  it("goes to the overview of a service that is not backed up", async () => {
    const cookie = await signedIn(BOB)

    const answer = await ask("/", cookie, { label: "of bob", backup: "no" })

    const id = /^\/services\/([0-9a-f-]{36})$/.exec(answer.location ?? "")?.[1] ?? ""
    expect((await ask(`/services/${id}`, cookie, undefined, "frame")).body).toMatchObject({ service: { backup: false }, status: "no-backup" })
  })

  it.each([
    ["no name", {}],
    ["an empty name", { label: "   " }],
    ["a name of two lines", { label: "a\nb" }],
    ["a name that is too long", { label: "a".repeat(101) }],
  ])("refuses %s with 400 and makes no service", async (_what, fields: Record<string, string>) => {
    const cookie = await signedIn(BOB)

    expect((await ask("/", cookie, fields)).status).toBe(400)
    expect((await ask("/", cookie)).body).toStrictEqual({ view: "first" })
    expect(await serviceCount()).toBe(1)
  })

  it("backs the service up unless the form says not to", async () => {
    const cookie = await signedIn(BOB)

    const answer = await ask("/", cookie, { label: "s", backup: "something else" })

    expect(answer.location).toMatch(/\/setup$/)
  })
})

const HOST = "host-a"
const OTHER_HOST = "db host & 保存"

/** A destination, and a scan result of `/data` of two hosts, for the service of the case. */
async function scannedHosts(): Promise<void> {
  await createDestination(db, ADMIN, {
    name: "d1",
    label: "d1",
    place: { type: "local", path: "/path/to/mount" },
    capacityBytes: null,
    prices: { source: "manual", storageYenPerTibMonth: 1, restoreYenPerTib: 0 },
    description: "",
  })
  for (const host of [HOST, OTHER_HOST]) {
    const lines = [
      JSON.stringify({ zuke_scan: 1, zuke_version: "1.2.3", host, root: "/data", scanned_at: "2026-12-24T03:15:00Z" }),
      JSON.stringify({ path: ".", files: 1, size: 1000, changed: { "1d": 5, "7d": 7, "30d": 30 } }),
    ]
    const source = (async function* () {
      for (const line of lines) yield await Promise.resolve(line)
    })()
    await storeScan(db, serviceId, source, createHash("sha256").update(lines.join("\n")).digest("hex"), scanLimits(10_000))
  }
}

/** A plan as the screen of the policies sends it: the policy `daily` copies `/data` of the first host, and `other` of the second. */
function draft() {
  const policy = { everyDays: 1, keepSnapshots: 30, destination: "d1", startMinute: 60, weekday: null, maxRemoved: null, lockFile: "", credentialsFile: "" }
  return {
    policies: [
      { ...policy, id: "new-1", name: "daily", slot: 1 },
      { ...policy, id: "new-2", name: "other", slot: 2 },
    ],
    choices: [
      { host: HOST, path: "/data", policy: "new-1" },
      { host: OTHER_HOST, path: "/data", policy: "new-2" },
    ],
    commands: [{ id: "new-1", policy: null, line: "pg_dump db > /data/db.sql", cwd: "", env: "", timeout: "" }],
  }
}

async function plannedService(): Promise<void> {
  await scannedHosts()
  expect(await savePlan(db, { accountName: "alice" }, serviceId, 0, draft())).toStrictEqual({ saved: true })
}

describe("the configuration file of a host of the plan", () => {
  beforeEach(plannedService)

  it.each([[HOST, "daily"], [OTHER_HOST, "other"]])("gives an owner the file of the host %j as a file that no cache keeps", async (host, name) => {
    const request = new Request(`https://zuke.example.jp/services/${serviceId}/zuke.json?host=${encodeURIComponent(host)}`, { headers: { cookie: await signedIn(ALICE) } })

    const answer: unknown = await handler.queryRoute(request)

    if (!(answer instanceof Response)) throw new Error("the route did not answer with a Response")
    expect(answer.status).toBe(200)
    expect(answer.headers.get("Content-Disposition")).toBe("attachment; filename=\"zuke.json\"")
    expect(answer.headers.get("Cache-Control")).toBe("private, no-store")
    const file = await answer.json() as { server: { token: string }, policies: { name: string }[] }
    expect(file.server.token).toBe(await tokenOf(db, serviceId))
    expect(file.policies.map((one) => one.name)).toStrictEqual([name])
  })

  it.each(["?host=host-c", "?host=", "?host=HOST-A", "?host=%00"])("answers 404 to %s, which the plan does not have", async (query) => {
    expect((await ask(`/services/${serviceId}/zuke.json${query}`, await signedIn(ALICE))).status).toBe(404)
  })

  it.each(["", `?host=${HOST}`, "?host=host-c"])("answers 403 to an administrator who is not an owner at zuke.json%s, without the token", async (query) => {
    const answer = await ask(`/services/${serviceId}/zuke.json${query}`, await signedIn(ADMIN))

    expect(answer.status).toBe(403)
    expect(JSON.stringify(answer.body)).not.toContain(await tokenOf(db, serviceId))
  })

  it.each(["", `?host=${HOST}`, "?host=host-c"])("answers 404 to a person who may not see the service at zuke.json%s", async (query) => {
    expect((await ask(`/services/${serviceId}/zuke.json${query}`, await signedIn(BOB))).status).toBe(404)
  })

  it("sends somebody who is not signed in to sign in", async () => {
    expect((await ask(`/services/${serviceId}/zuke.json?host=${HOST}`, null)).status).toBe(302)
  })

  it("gives the first configuration file without ?host=, also when a plan exists", async () => {
    const answer = await ask(`/services/${serviceId}/zuke.json`, await signedIn(ALICE))

    expect(answer.body).toStrictEqual({ service: { id: serviceId, label: "of alice" }, server: { url: "https://zuke.example.jp", token: await tokenOf(db, serviceId) } })
  })
})

describe("the setup screen of a service with a plan", () => {
  beforeEach(plannedService)

  it("gives an owner what goes on each host", async () => {
    const answer = await ask(`/services/${serviceId}/setup`, await signedIn(ALICE))

    const { hosts } = (answer.body as { setup: { hosts: { host: string, config: string, crontab: string }[] } }).setup
    expect(hosts.map((one) => one.host)).toStrictEqual([OTHER_HOST, HOST])
    for (const one of hosts) expect(JSON.parse(one.config)).toMatchObject({ server: { token: await tokenOf(db, serviceId) } })
  })

  it("gives an administrator who is not an owner the lines that differ, and neither what goes on a host nor the token nor a value of a variable", async () => {
    expect(await savePlan(db, { accountName: "alice" }, serviceId, 1, { ...draft(), commands: draft().commands.map((command) => ({ ...command, env: "SECRET_NAME=secret-value-1" })) })).toStrictEqual({ saved: true })

    const admin = await ask(`/services/${serviceId}/setup`, await signedIn(ADMIN))

    expect(admin.body).toMatchObject({ setup: null, copies: [{ host: HOST, state: "different" }, { host: OTHER_HOST }] })
    const text = JSON.stringify(admin.body)
    // The lines of the command are there, so the absence of the value says something.
    expect(text).toContain("SECRET_NAME")
    expect(text).not.toContain("secret-value-1")
    expect(text).not.toContain(await tokenOf(db, serviceId))

    const owner = await ask(`/services/${serviceId}/setup`, await signedIn(ALICE))
    const copies = JSON.stringify((owner.body as { copies: unknown }).copies)
    expect(copies).toContain("SECRET_NAME")
    expect(copies).not.toContain("secret-value-1")
    expect(copies).not.toContain(await tokenOf(db, serviceId))
  })

  interface Copy {
    host: string
    state: string
    afterSave: boolean
    startedAt: string | null
    text: string | null
    lines: unknown[] | null
  }

  it("tells an owner what each host sent, when the plan was saved, and which files differ", async () => {
    const answer = await ask(`/services/${serviceId}/setup`, await signedIn(ALICE))

    const body = answer.body as { saved: { byName: string }, copies: Copy[], setup: { hosts: { host: string, differs: boolean }[] } }
    expect(body.saved.byName).toBe("alice")
    expect(body.copies.map((one) => [one.host, one.state, one.startedAt, one.afterSave])).toStrictEqual([
      // The host that needs a look comes first. Its run arrived before the plan of the case was saved.
      [HOST, "different", "2026-12-01T00:01:00.000Z", false],
      [OTHER_HOST, "absent", null, false],
    ])
    expect(body.copies[0]?.lines?.length).toBeGreaterThan(0)
    expect(body.copies[1]).toMatchObject({ text: null, lines: null })
    expect(body.setup.hosts.map((one) => [one.host, one.differs])).toStrictEqual([[OTHER_HOST, false], [HOST, true]])
  })

  it("says that a copy which arrived after the plan was saved last is of after the save", async () => {
    await db.update(hostConfig).set({ receivedAt: new Date(Date.now() + 60_000) })

    const answer = await ask(`/services/${serviceId}/setup`, await signedIn(ALICE))

    expect((answer.body as { copies: Copy[] }).copies.map((one) => one.afterSave)).toStrictEqual([true, false])
  })

  it("counts in the frame the hosts that run another file than the plan makes, and not a host that the plan does not have", async () => {
    const cookie = await signedIn(ALICE)
    const differing = async () => ((await ask(`/services/${serviceId}`, cookie, undefined, "frame")).body as { differing: number }).differing

    // host-a runs another file, and the other host of the plan sent none.
    expect(await differing()).toBe(1)

    await storeTestRun(serviceId, { minute: 9, status: "running", host: "host-z" })
    expect(await differing()).toBe(1)
  })
})

describe("the frame of a service with no plan", () => {
  it("counts no host as differing", async () => {
    expect((await ask(`/services/${serviceId}`, await signedIn(ALICE), undefined, "frame")).body).toMatchObject({ differing: 0 })
  })
})

describe("the links of a service from the settings", () => {
  const send = async (rows: [string, string][], person = ALICE): Promise<Answer> =>
    ask(`/services/${serviceId}/settings`, await signedIn(person), [
      ["intent", "save-links"],
      ...rows.flatMap(([name, url]): [string, string][] => [["linkName", name], ["linkUrl", url]]),
    ])

  const many = (count: number): [string, string][] => Array.from({ length: count }, (_, index) => [`link ${index}`, `https://example.jp/${index}`])

  it("are saved in the order of the rows, with the empty rows left out", async () => {
    const answer = await send([[" second ", " https://b.example.jp "], ["", "  "], ["first", "http://a.example.jp"]])

    expect(answer).toMatchObject({ status: 200, body: { ok: true } })
    const links = [{ name: "second", url: "https://b.example.jp" }, { name: "first", url: "http://a.example.jp" }]
    expect(await linksOf(db, serviceId)).toStrictEqual(links)
    const cookie = await signedIn(ALICE)
    expect((await ask(`/services/${serviceId}/settings`, cookie)).body).toMatchObject({ links })
    expect((await ask(`/services/${serviceId}`, cookie)).body).toMatchObject({ links })
  })

  it("are all removed by a form with no row", async () => {
    await send(many(2))

    expect((await send([])).status).toBe(200)
    expect(await linksOf(db, serviceId)).toStrictEqual([])
  })

  it("can be twenty, with empty rows beside them, and not twenty-one", async () => {
    expect((await send([...many(20), ["", ""]])).status).toBe(200)

    const answer = await send(many(21))

    expect(answer).toMatchObject({ status: 400, body: { ok: false, reason: "too-many-links" } })
    expect(await linksOf(db, serviceId)).toHaveLength(20)
  })

  it.each<[string, [string, string], "name" | "url"]>([
    ["a script", ["docs", "javascript:alert(1)"], "url"],
    ["a script in upper case", ["docs", "JavaScript:alert(1)"], "url"],
    ["no address", ["docs", ""], "url"],
    ["no name", ["", "https://example.jp"], "name"],
    ["a name of two lines", ["a\nb", "https://example.jp"], "name"],
  ])("are refused for %s, naming the row and the box, and nothing changes", async (_what, row, field) => {
    await send(many(1))

    const answer = await send([["fine", "https://example.jp"], row])

    expect(answer).toMatchObject({ status: 400, body: { ok: false, reason: "links", problems: [{ index: 1, field }] } })
    expect(await linksOf(db, serviceId)).toHaveLength(1)
  })

  it.each<[string, [string, string][]]>([
    ["more names than addresses", [["linkName", "a"], ["linkName", "b"], ["linkUrl", "https://example.jp"]]],
    ["more addresses than names", [["linkName", "a"], ["linkUrl", "https://example.jp"], ["linkUrl", "https://example.jp/2"]]],
  ])("are refused for %s", async (_what, fields) => {
    const answer = await ask(`/services/${serviceId}/settings`, await signedIn(ALICE), [["intent", "save-links"], ...fields])

    expect(answer).toMatchObject({ status: 400, body: { ok: false } })
    expect(await linksOf(db, serviceId)).toStrictEqual([])
  })
})

describe("ending a service from the settings", () => {
  const post = async (intent: string, person = ALICE): Promise<Answer> => ask(`/services/${serviceId}/settings`, await signedIn(person), { intent })
  const frameStatus = async () => ((await ask(`/services/${serviceId}`, await signedIn(ALICE), undefined, "frame")).body as { status: string }).status

  it("shows the status of an ended service until the end is taken back", async () => {
    expect((await post("end")).status).toBe(200)
    expect(await frameStatus()).toBe("ended")
    expect((await ask(`/services/${serviceId}/settings`, await signedIn(ALICE))).body).toMatchObject({ late: null, service: { id: serviceId } })

    expect((await post("reopen")).status).toBe(200)
    expect(await frameStatus()).toBe("success")
  })

  it("answers 409 to ending twice and to taking back an end that there is not", async () => {
    expect(await post("reopen")).toMatchObject({ status: 409, body: { ok: false } })
    await post("end")

    expect(await post("end")).toMatchObject({ status: 409, body: { ok: false } })
  })

  it.each<Record<string, string>>([
    { intent: "save-links", linkName: "a", linkUrl: "https://example.jp" },
    { intent: "end" },
    { intent: "reopen" },
  ])("answers 403 to an administrator who is not an owner and 404 to a stranger, for %j", async (fields) => {
    // Ended beforehand for the taking back, so that only the guard can stop it.
    if (fields.intent === "reopen") await post("end")
    const before = await findService(db, { ...ADMIN, isAdmin: true }, serviceId)

    expect((await ask(`/services/${serviceId}/settings`, await signedIn(ADMIN), fields)).status).toBe(403)
    expect((await ask(`/services/${serviceId}/settings`, await signedIn(BOB), fields)).status).toBe(404)

    expect(await findService(db, { ...ADMIN, isAdmin: true }, serviceId)).toStrictEqual(before)
    expect(await linksOf(db, serviceId)).toStrictEqual([])
  })
})

interface OverviewBody {
  sizes: {
    period: number
    totalBytes: number | null
    growthBytes: number | null
    figure: { days: string[], lines: { key: string, values: (number | null)[] }[] } | null
  }
  links: unknown[]
  late: { host: string, startedAt: string } | null
}

/** Moves the start of a run to so many days before now: the figure and the growth look back from today. */
async function startedDaysAgo(id: string, days: number): Promise<void> {
  await db.update(runRow).set({ startedAt: new Date(Date.now() - days * 86_400_000) }).where(eq(runRow.id, id))
}

describe("the sizes, the links and the late runs on the overview", () => {
  const overviewOf = async (query = "", person = ALICE): Promise<OverviewBody> =>
    (await ask(`/services/${serviceId}${query}`, await signedIn(person), undefined, "overview")).body as OverviewBody

  it.each([["", 90], ["?days=30", 30], ["?days=90", 90], ["?days=365", 365], ["?days=7", 90], ["?days=030", 90], ["?days=x", 90]])("shows for %j a period of %i days", async (query, days) => {
    const { sizes } = await overviewOf(query)

    expect(sizes.period).toBe(days)
    expect(sizes.figure?.days).toHaveLength(days)
    expect(sizes.figure?.lines[0]?.values).toHaveLength(days)
  })

  it("has no figure and no growth when no run said a size", async () => {
    await db.update(runRow).set({ historyBytes: null })

    expect((await overviewOf()).sizes).toMatchObject({ figure: null, growthBytes: null })
  })

  it("shows the size from before the period on every day of it", async () => {
    await startedDaysAgo(runIdOf(1), 100)

    const { sizes } = await overviewOf("?days=30")

    expect(sizes.figure?.lines[0]?.values).toStrictEqual(Array.from({ length: 30 }, () => 1200))
  })

  it("shows the growth over the last 31 days, also to an administrator", async () => {
    await storeTestRun(serviceId, { minute: 2, status: "success", currentBytes: 4100, historyBytes: 200 })
    await startedDaysAgo(runIdOf(1), 40)
    await startedDaysAgo(runIdOf(2), 1)

    const { sizes } = await overviewOf("", ADMIN)

    expect(sizes.totalBytes).toBe(4300)
    expect(sizes.growthBytes).toBeCloseTo(3100 / 31, 6)
  })

  it("says the newest run that arrived after the end, and none before it ended", async () => {
    expect(await overviewOf()).toMatchObject({ late: null, links: [] })

    await db.update(service).set({ endedAt: new Date("2026-12-10T00:00:00Z") })
    await db.update(runRow).set({ receivedAt: new Date("2026-12-11T00:00:00Z") })

    expect((await overviewOf()).late).toStrictEqual({ host: "host-a", startedAt: "2026-12-01T00:01:00.000Z" })
    expect((await ask(`/services/${serviceId}/settings`, await signedIn(ALICE))).body).toMatchObject({ late: { host: "host-a" } })
  })
})

describe("the growth on the front page", () => {
  const growths = async (): Promise<Record<string, number | null>> => {
    const { listing } = await listOf(await signedIn(ALICE))
    return Object.fromEntries(listing.rows.map((one) => [one.label, one.growthBytes]))
  }

  it("is nothing for a pair with less than seven days of results, and for a service with no run", async () => {
    await createService(db, ALICE, { label: "no run", backup: true })
    await startedDaysAgo(runIdOf(1), 6)

    expect(await growths()).toStrictEqual({ "of alice": null, "no run": null })
  })

  it("is less than nothing for a service that shrank", async () => {
    await storeTestRun(serviceId, { minute: 2, status: "success", currentBytes: 700, historyBytes: 190 })
    await startedDaysAgo(runIdOf(1), 45)
    await startedDaysAgo(runIdOf(2), 1)

    expect((await growths())["of alice"]).toBeCloseTo(-310 / 31, 6)
  })
})

describe("the estimates on the overview", () => {
  interface Row {
    host: string
    policy: string
    overEstimate: number | null
  }

  beforeEach(async () => {
    await plannedService()
    await storeTestRun(serviceId, { minute: 2, status: "success", policy: "weekly" })
    // A host that the plan gives no directory to, with a policy of a name that the plan has.
    await storeTestRun(serviceId, { minute: 3, status: "success", host: "host-z", policy: "daily" })
  })

  const overOf = (answer: Answer) => (answer.body as { policies: Row[] }).policies.map((one) => [one.host, one.policy, one.overEstimate])

  // The plan estimates 1,000 bytes and 5 bytes for each of the 30 snapshots; the run of the case before holds 1,200.
  it.each([["an owner", ALICE], ["an administrator who is not an owner", ADMIN]])("are said to %s for a row that holds more, and for no row that the plan does not have", async (_who, person) => {
    const answer = await ask(`/services/${serviceId}`, await signedIn(person))

    const rows = overOf(answer)
    // The policy of the plan comes first.
    expect(rows[0]).toStrictEqual(["host-a", "daily", 1000 + 5 * 30])
    expect(rows.slice(1).sort()).toStrictEqual([
      ["host-a", "weekly", null],
      ["host-z", "daily", null],
    ])
    expect(JSON.stringify(answer.body)).not.toContain(await tokenOf(db, serviceId))
  })

  it.each([
    ["just as much as the estimate", 950, null],
    ["one byte more", 951, 1150],
  ])("are compared with a row that holds %s", async (_what, currentBytes, over) => {
    await storeTestRun(serviceId, { minute: 4, status: "success", currentBytes })

    expect(overOf(await ask(`/services/${serviceId}`, await signedIn(ALICE)))[0]).toStrictEqual(["host-a", "daily", over])
  })
})

describe("saving the plan from the screen of the policies", () => {
  beforeEach(scannedHosts)

  async function send(plan: unknown, person = ALICE, revision = "0"): Promise<Answer> {
    return ask(`/services/${serviceId}/plan`, await signedIn(person), { intent: "save", revision, plan: typeof plan === "string" ? plan : JSON.stringify(plan) })
  }

  it("saves and goes to the setup screen", async () => {
    const answer = await send(draft())

    expect(answer).toMatchObject({ status: 302, location: `/services/${serviceId}/setup` })
    const stored = await readPlan(db, serviceId)
    expect(stored?.revision).toBe(1)
    expect(stored?.savedByName).toBe("alice")
    expect(stored?.commands.map((one) => one.line)).toStrictEqual(["pg_dump db > /data/db.sql"])
  })

  it.each<[string, () => unknown]>([
    ["a NUL character in a command line", () => ({ ...draft(), commands: [{ ...draft().commands[0], line: "a\u0000b" }] })],
    ["half of a surrogate pair in the variables", () => ({ ...draft(), commands: [{ ...draft().commands[0], env: "A=\uD800" }] })],
    ["no commands", () => ({ policies: draft().policies, choices: draft().choices })],
    ["a policy with no lock file field", () => ({ ...draft(), policies: draft().policies.map(({ lockFile: _lockFile, ...rest }) => rest) })],
    ["a limit that is a text", () => ({ ...draft(), policies: draft().policies.map((one) => ({ ...one, maxRemoved: "50" })) })],
    ["no JSON", () => "{"],
  ])("answers 400 to %s and stores nothing", async (_what, plan) => {
    const answer = await send(plan())

    expect(answer.status).toBe(400)
    expect(await readPlan(db, serviceId)).toBeNull()
  })

  it("answers 400 with the problem of a command that has no line, and stores nothing", async () => {
    const answer = await send({ ...draft(), commands: [{ ...draft().commands[0], line: " " }] })

    expect(answer).toMatchObject({ status: 400, body: { kind: "problems", problems: [{ command: "new-1", field: "line" }] } })
    expect(await readPlan(db, serviceId)).toBeNull()
  })

  it.each([["an administrator who is not an owner", ADMIN, 403], ["a person who may not see the service", BOB, 404]])("refuses %s and stores nothing", async (_who, person, status) => {
    expect((await send(draft(), person)).status).toBe(status)
    expect(await readPlan(db, serviceId)).toBeNull()
  })
})
