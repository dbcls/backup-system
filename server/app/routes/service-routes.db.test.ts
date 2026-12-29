import { createHash } from "node:crypto"

import { type ActionFunction, createStaticHandler, type LoaderFunction } from "react-router"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { scanLimits, storeScan } from "~/api/scans.server"
import { serviceOfRequest } from "~/api/token.server"
import { grantAdmin } from "~/auth/admins.server"
import { createSession, sessionCookie } from "~/auth/session.server"
import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { runIdOf, storeTestRun } from "~/db/_runs.server"
import { createDestination } from "~/destinations/destinations.server"
import { COMMAND_LINE_ACTOR } from "~/events.server"
import { readPlan, savePlan } from "~/plan/plan.server"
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

  it("gives an administrator who is not an owner neither the plan nor the token", async () => {
    const answer = await ask(`/services/${serviceId}/setup`, await signedIn(ADMIN))

    expect(answer.body).toMatchObject({ setup: null })
    const text = JSON.stringify(answer.body)
    expect(text).not.toContain(await tokenOf(db, serviceId))
    expect(text).not.toContain("pg_dump")
  })
})

describe("the estimates on the overview", () => {
  interface Row {
    host: string
    policy: string
    estimate: { totalBytes: number, dailyBytes: number, partial: boolean } | null
  }

  beforeEach(async () => {
    await plannedService()
    await storeTestRun(serviceId, { minute: 2, status: "success", policy: "weekly" })
    // A host that the plan gives no directory to, with a policy of a name that the plan has.
    await storeTestRun(serviceId, { minute: 3, status: "success", host: "host-z", policy: "daily" })
  })

  it.each([["an owner", ALICE], ["an administrator who is not an owner", ADMIN]])("are given to %s, and null for a row that the plan does not have", async (_who, person) => {
    const answer = await ask(`/services/${serviceId}`, await signedIn(person))

    const rows = (answer.body as { policies: Row[] }).policies.map((one) => [one.host, one.policy, one.estimate])
    expect(rows.sort()).toStrictEqual([
      ["host-a", "daily", { totalBytes: 1000 + 5 * 30, dailyBytes: 5, partial: false }],
      ["host-a", "weekly", null],
      ["host-z", "daily", null],
    ])
    expect(JSON.stringify(answer.body)).not.toContain(await tokenOf(db, serviceId))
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
