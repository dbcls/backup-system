import { readFileSync } from "node:fs"

import { eq } from "drizzle-orm"
import { type ActionFunction, createStaticHandler, type LoaderFunction } from "react-router"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { grantAdmin } from "~/auth/admins.server"
import { createSession, sessionCookie } from "~/auth/session.server"
import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { storeTestRun } from "~/db/_runs.server"
import { awsPriceList, event, exchangeRate, run, service } from "~/db/schema"
import { createDestination, findDestination, listDestinations, setDestinationClosed } from "~/destinations/destinations.server"
import { type DestinationInput, TIB } from "~/destinations/names"
import { COMMAND_LINE_ACTOR } from "~/events.server"
import { createNotificationTarget, listNotificationTargets } from "~/notifications/targets.server"
import { DEFAULT_AWS_PRICES } from "~/prices/aws"
import { createService } from "~/services/services.server"

import * as detail from "./destination"
import * as edit from "./destination-edit"
import * as register from "./destination-new"
import * as list from "./destinations"
import * as events from "./events"
import * as home from "./home"
import * as notifications from "./notifications"

/** The guards and the intents of the screens of the destinations and of the notification targets, against the test database. */
const db = getDb()

const ALICE = { sub: "sub-alice", accountName: "alice", name: "Alice" }
const BOB = { sub: "sub-bob", accountName: "bob", name: "Bob" }
const ADMIN = { sub: "sub-admin", accountName: "admin", name: "Admin" }

const handler = createStaticHandler([
  { id: "home", path: "/", loader: home.loader as LoaderFunction },
  { id: "list", path: "/destinations", loader: list.loader as LoaderFunction },
  { id: "register", path: "/destinations/new", loader: register.loader as LoaderFunction, action: register.action as ActionFunction },
  { id: "detail", path: "/destinations/:name", loader: detail.loader as LoaderFunction, action: detail.action as ActionFunction },
  { id: "edit", path: "/destinations/:name/edit", loader: edit.loader as LoaderFunction, action: edit.action as ActionFunction },
  { id: "notifications", path: "/admins/notifications", loader: notifications.loader as LoaderFunction, action: notifications.action as ActionFunction },
  { id: "events", path: "/admins/events", loader: events.loader as LoaderFunction },
])

async function signedIn(person: typeof ALICE): Promise<string> {
  return sessionCookie(await createSession(db, { ...person, idToken: "t" })).split(";")[0] ?? ""
}

type ListBody = Awaited<ReturnType<typeof list.loader>>
type DetailBody = Awaited<ReturnType<typeof detail.loader>>
type EditBody = Awaited<ReturnType<typeof edit.loader>>
type HomeBody = Awaited<ReturnType<typeof home.loader>>
type TargetsBody = Awaited<ReturnType<typeof notifications.loader>>
type EventsBody = Awaited<ReturnType<typeof events.loader>>

/** What an action answers when it does not redirect. Each action has some of the fields. */
interface Said {
  ok: boolean
  message: string
  reason: string
  errors: Record<string, string>
  values: Record<string, string>
}

interface Answer<Body> {
  status: number
  location: string | null
  body: Body
}

/**
 * What a route answers: a thrown `Response` and a returned one are read the
 * same way. `Body` is what the caller expects the route to answer with, and a
 * test of a refusal reads only the status.
 */
async function ask<Body = Said>(path: string, cookie: string | null, fields?: Record<string, string>): Promise<Answer<Body>> {
  const headers = new Headers()
  if (cookie !== null) headers.set("cookie", cookie)
  const request = new Request(`https://zuke.example.jp${path}`, fields === undefined
    ? { headers }
    : { method: "POST", headers, body: new URLSearchParams(fields) })
  const answer: unknown = await handler.queryRoute(request).then((value: unknown) => value, (error: unknown) => error)
  if (!(answer instanceof Response)) return { status: 200, location: null, body: answer as Body }
  const text = await answer.text()
  let body: unknown = text
  try {
    body = JSON.parse(text)
  } catch {
    // Not JSON: a redirect or a refusal with no body.
  }
  return { status: answer.status, location: answer.headers.get("Location"), body: body as Body }
}

const SHARED: DestinationInput = {
  name: "object-storage",
  label: "Object storage",
  place: { type: "s3", endpoint: "https://s3.example.jp", bucket: "zuke", prefix: null, region: null, storageClass: null },
  capacityBytes: 100 * TIB,
  prices: { source: "manual", storageYenPerTibMonth: 300, restoreYenPerTib: 50 },
  description: "ask an administrator for a key",
}

const UNUSED: DestinationInput = {
  name: "other-host",
  label: "Another host",
  place: { type: "remote", host: "zuke-backup", path: "/path/to/backup" },
  capacityBytes: null,
  prices: { source: "manual", storageYenPerTibMonth: 0, restoreYenPerTib: 0 },
  description: "",
}

/** What the form sends for a destination of the type s3 with typed prices. */
const S3_FORM = {
  name: "new-storage",
  label: "New storage",
  type: "s3",
  endpoint: "https://s3.example.jp/",
  bucket: "zuke",
  prefix: "/backup/",
  region: "",
  storageClass: "",
  capacity: "1.5",
  priceSource: "manual",
  storagePrice: "300",
  restorePrice: "0",
  description: "line one\r\nline two\r\n",
}

const AWS_FORM = { ...S3_FORM, name: "aws-ir", region: "ap-northeast-1", storageClass: "GLACIER_IR", priceSource: "aws", capacity: "" }

function load(name: string): string {
  return readFileSync(new URL(`../prices/testdata/${name}.json`, import.meta.url), "utf8")
}

/** Makes the price list of Tokyo the answer of AWS, and counts the requests. */
function awsAnswers(): { requests: () => number } {
  const fetched = vi.fn((input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.includes("/AmazonS3/current/ap-northeast-1/")) return Promise.resolve(new Response(load("s3-ap-northeast-1")))
    if (url.includes("/AWSDataTransfer/current/ap-northeast-1/")) return Promise.resolve(new Response(load("transfer-ap-northeast-1")))
    return Promise.resolve(new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 }))
  })
  vi.stubGlobal("fetch", fetched)
  return { requests: () => fetched.mock.calls.length }
}

let aliceService: string
let bobService: string

beforeEach(async () => {
  vi.stubEnv("ZUKE_PUBLIC_URL", "https://zuke.example.jp")
  // A fetch that fails says so in the log.
  vi.spyOn(console, "error").mockImplementation(() => undefined)
  await emptyDatabase()
  await grantAdmin(db, COMMAND_LINE_ACTOR, ADMIN)
  await createDestination(db, ADMIN, SHARED)
  await createDestination(db, ADMIN, UNUSED)
  aliceService = await createService(db, ALICE, { label: "of alice", backup: true })
  bobService = await createService(db, BOB, { label: "of bob", backup: true })
  await storeTestRun(aliceService, { minute: 1, status: "success", currentBytes: 1000, historyBytes: 200 })
  await storeTestRun(bobService, { minute: 2, status: "success", currentBytes: 30_000, historyBytes: 4000 })
  await storeTestRun(bobService, {
    minute: 3,
    status: "success",
    policy: "weekly",
    // The copy of the configuration file of the newest run is the one that is kept, so it has both policies.
    policies: [
      { name: "daily", every: "1d", keep_snapshots: 30, destination: { name: "object-storage" } },
      { name: "weekly", every: "7d", keep_snapshots: 4, destination: { name: "typed-by-hand" } },
    ],
    currentBytes: 77,
    historyBytes: 0,
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("the screens of the destinations, for somebody who is not signed in", () => {
  it.each(["/destinations", "/destinations/new", "/destinations/object-storage", "/destinations/object-storage/edit", "/admins/notifications"])("sends %s to sign in and back", async (path) => {
    const answer = await ask(path, null)

    expect(answer.status).toBe(302)
    expect(answer.location).toBe(`/auth/login?${new URLSearchParams({ redirect: path }).toString()}`)
  })

  it("changes nothing on a write", async () => {
    expect((await ask("/destinations/new", null, S3_FORM)).status).toBe(302)
    expect((await ask("/destinations/object-storage/edit", null, { ...S3_FORM, label: "changed" })).status).toBe(302)
    expect((await ask("/destinations/other-host", null, { intent: "delete" })).status).toBe(302)
    expect((await ask("/admins/notifications", null, { intent: "register", label: "x", url: "https://hooks.slack.com/services/T/B/x" })).status).toBe(302)

    expect((await listDestinations(db)).map((one) => [one.name, one.label])).toStrictEqual([["other-host", "Another host"], ["object-storage", "Object storage"]])
    expect(await listNotificationTargets(db)).toStrictEqual([])
  })
})

describe("the list of destinations", () => {
  it("shows an owner each destination with what it holds and costs, and nothing about the services of other people", async () => {
    const { body } = await ask<ListBody>("/destinations", await signedIn(ALICE))

    expect(body.isAdmin).toBe(false)
    expect(body.destinations).toStrictEqual([
      { name: "other-host", label: "Another host", type: "remote", closed: false, usageBytes: 0, capacityBytes: null, services: null, prices: { storageYenPerTibMonth: 0, restoreYenPerTib: 0, usd: null } },
      { name: "object-storage", label: "Object storage", type: "s3", closed: false, usageBytes: 35_200, capacityBytes: 100 * TIB, services: null, prices: { storageYenPerTibMonth: 300, restoreYenPerTib: 50, usd: null } },
    ])
    expect(body.unregistered).toStrictEqual([])
    expect(body.priceLists).toStrictEqual([])
  })

  it("shows the same to somebody who owns no service", async () => {
    const { body } = await ask<ListBody>("/destinations", await signedIn({ sub: "sub-carol", accountName: "carol", name: "Carol" }))

    expect(body.destinations.map((one) => [one.name, one.usageBytes, one.services])).toStrictEqual([["other-host", 0, null], ["object-storage", 35_200, null]])
    expect(body.unregistered).toStrictEqual([])
  })

  it("shows an administrator how many services use each one, and the names that nobody registered", async () => {
    const { body } = await ask<ListBody>("/destinations", await signedIn(ADMIN))

    expect(body.isAdmin).toBe(true)
    expect(body.destinations.map((one) => [one.name, one.services])).toStrictEqual([["other-host", 0], ["object-storage", 2]])
    expect(body.unregistered).toStrictEqual([{ name: "typed-by-hand", serviceId: bobService, label: "of bob", bytes: 77 }])
  })

  it("shows an administrator a name that nobody registered also when every run that names it failed", async () => {
    await storeTestRun(aliceService, { minute: 9, status: "failure", policy: "weekly", policies: [{ name: "weekly", every: "7d", keep_snapshots: 4, destination: { name: "mistyped" } }] })

    const { body } = await ask<ListBody>("/destinations", await signedIn(ADMIN))

    expect(body.unregistered).toStrictEqual([
      { name: "mistyped", serviceId: aliceService, label: "of alice", bytes: null },
      { name: "typed-by-hand", serviceId: bobService, label: "of bob", bytes: 77 },
    ])
  })

  it("lists a destination that owners cannot choose any more after the others, and says so", async () => {
    await setDestinationClosed(db, ADMIN, "other-host", true)

    const { body } = await ask<ListBody>("/destinations", await signedIn(ALICE))

    expect(body.destinations.map((one) => [one.name, one.closed])).toStrictEqual([["object-storage", false], ["other-host", true]])
  })

  it("works out the prices of a destination of AWS from the stored price list and rate, and names both", async () => {
    await createDestination(db, ADMIN, { ...SHARED, name: "aws-ir", label: "AWS", place: { type: "s3", endpoint: "https://s3.ap-northeast-1.amazonaws.com", bucket: "b", prefix: null, region: "ap-northeast-1", storageClass: "GLACIER_IR" }, capacityBytes: null, prices: { source: "aws" } })
    await db.insert(exchangeRate).values({ date: "2026-12-24", yenPerUsd: 160 })
    await db.insert(awsPriceList).values({ region: "ap-northeast-1", prices: DEFAULT_AWS_PRICES, publishedAt: new Date("2026-12-14T23:07:27Z") })

    const { body } = await ask<ListBody>("/destinations", await signedIn(ALICE))

    const aws = body.destinations.find((one) => one.name === "aws-ir")?.prices
    expect(aws?.storageYenPerTibMonth).toBeCloseTo(0.005 * 1024 * 160, 6)
    expect(aws?.restoreYenPerTib).toBeCloseTo((0.03 + 0.114) * 1024 * 160, 6)
    expect(aws?.usd?.storagePerGibMonth).toBe(0.005)
    expect(aws?.usd?.restorePerGib).toBeCloseTo(0.144, 12)
    expect(body.rate).toStrictEqual({ yenPerUsd: 160, date: "2026-12-24" })
    expect(body.priceLists).toStrictEqual([{ region: "ap-northeast-1", publishedAt: "2026-12-14T23:07:27.000Z" }])
  })

  it("shows the prices of AWS with the defaults, and says that they are defaults, before anything was fetched", async () => {
    await createDestination(db, ADMIN, { ...SHARED, name: "aws-ir", label: "AWS", place: { type: "s3", endpoint: "https://s3.ap-northeast-1.amazonaws.com", bucket: "b", prefix: null, region: "ap-northeast-1", storageClass: "STANDARD" }, capacityBytes: null, prices: { source: "aws" } })

    const { body } = await ask<ListBody>("/destinations", await signedIn(ALICE))

    const aws = body.destinations.find((one) => one.name === "aws-ir")?.prices
    expect(aws?.storageYenPerTibMonth).toBeCloseTo(0.025 * 1024 * 160, 6)
    expect(body.rate).toStrictEqual({ yenPerUsd: 160, date: null })
    expect(body.priceLists).toStrictEqual([{ region: "ap-northeast-1", publishedAt: null }])
  })
})

describe("the screen of a destination", () => {
  it("shows an owner their own services there, and one number for all the others", async () => {
    const { body } = await ask<DetailBody>("/destinations/object-storage", await signedIn(ALICE))

    expect(body.isAdmin).toBe(false)
    expect(body.destination).toMatchObject({ name: "object-storage", label: "Object storage", usageBytes: 35_200, capacityBytes: 100 * TIB, servicePlace: "s3://zuke/<サービス ID>/", closed: false, priceSource: "manual" })
    expect(body.services).toStrictEqual([{ id: aliceService, label: "of alice", bytes: 1200, endedAt: null, late: false }])
    expect(body.othersBytes).toBe(34_000)
    expect(body.deletable).toBe(false)
    expect(JSON.stringify(body)).not.toContain("of bob")
    expect(JSON.stringify(body)).not.toContain(bobService)
  })

  it("shows somebody who owns no service the sum alone", async () => {
    const { body } = await ask<DetailBody>("/destinations/object-storage", await signedIn({ sub: "sub-carol", accountName: "carol", name: "Carol" }))

    expect(body.services).toStrictEqual([])
    expect(body.othersBytes).toBe(35_200)
  })

  it("shows an administrator every service, the largest first", async () => {
    const { body } = await ask<DetailBody>("/destinations/object-storage", await signedIn(ADMIN))

    expect(body.services).toStrictEqual([
      { id: bobService, label: "of bob", bytes: 34_000, endedAt: null, late: false },
      { id: aliceService, label: "of alice", bytes: 1200, endedAt: null, late: false },
    ])
    expect(body.othersBytes).toBeNull()
  })

  it("tells an administrator that only a destination that no run names can be deleted", async () => {
    const admin = await signedIn(ADMIN)

    expect((await ask<DetailBody>("/destinations/object-storage", admin)).body.deletable).toBe(false)
    expect((await ask<DetailBody>("/destinations/other-host", admin)).body.deletable).toBe(true)
    expect((await ask<DetailBody>("/destinations/other-host", await signedIn(ALICE))).body.deletable).toBe(false)
  })

  it.each(["/destinations/nothing", "/destinations/typed-by-hand", "/destinations/Object-Storage", "/destinations/object-storage%20", "/destinations/%00", "/destinations/a%00b", "/destinations/%E4%BF%9D%E5%AD%98%E5%85%88"])("answers %s as no destination", async (path) => {
    const admin = await signedIn(ADMIN)

    expect((await ask(path, admin)).status).toBe(404)
    expect((await ask(path, admin, { intent: "close" })).status).toBe(404)
    expect((await ask(path, admin, { intent: "delete" })).status).toBe(404)
    expect((await ask(`${path}/edit`, admin)).status).toBe(404)
  })

  it("lists a service whose runs said no size with no size, and still counts the destination as used", async () => {
    const admin = await signedIn(ADMIN)
    await storeTestRun(aliceService, { minute: 9, status: "failure", policy: "weekly", policies: [{ name: "weekly", every: "7d", keep_snapshots: 4, destination: { name: "other-host" } }] })

    const { body } = await ask<DetailBody>("/destinations/other-host", admin)

    expect(body.services).toStrictEqual([{ id: aliceService, label: "of alice", bytes: null, endedAt: null, late: false }])
    expect(body.destination.usageBytes).toBe(0)
    expect(body.deletable).toBe(false)
  })
})

describe("a service that ended on the screen of a destination", () => {
  const END = new Date("2026-12-10T00:00:00Z")

  async function lateOf(path = "/destinations/object-storage", person = ADMIN): Promise<Record<string, boolean>> {
    const { body } = await ask<DetailBody>(path, await signedIn(person))
    return Object.fromEntries(body.services.map((one) => [one.label, one.late]))
  }

  async function arrivedAt(serviceId: string, when: string): Promise<void> {
    await db.update(run).set({ receivedAt: new Date(when) }).where(eq(run.serviceId, serviceId))
  }

  beforeEach(async () => {
    await arrivedAt(aliceService, "2026-12-11T00:00:00Z")
    await arrivedAt(bobService, "2026-12-09T00:00:00Z")
  })

  it("is not late while it has not ended", async () => {
    expect(await lateOf()).toStrictEqual({ "of alice": false, "of bob": false })
  })

  it("is late only when a run that copies here arrived after the end", async () => {
    await db.update(service).set({ endedAt: END })

    expect(await lateOf()).toStrictEqual({ "of alice": true, "of bob": false })
    expect(await lateOf("/destinations/object-storage", ALICE)).toStrictEqual({ "of alice": true })
  })

  it("is not late here when the later run copies to another destination", async () => {
    await db.update(service).set({ endedAt: END })
    await storeTestRun(bobService, { minute: 9, status: "success", policy: "weekly", policies: [{ name: "weekly", destination: { name: "other-host" } }] })

    expect((await lateOf())["of bob"]).toBe(false)
    expect(await lateOf("/destinations/other-host")).toStrictEqual({ "of bob": true })
  })
})

describe("the operations on the screen of a destination", () => {
  it.each(["close", "reopen", "delete"])("refuses %s from somebody who is not an administrator, and changes nothing", async (intent) => {
    const before = await listDestinations(db)

    expect((await ask("/destinations/other-host", await signedIn(ALICE), { intent })).status).toBe(403)

    expect(await listDestinations(db)).toStrictEqual(before)
  })

  it("closes a destination to new policies and opens it again", async () => {
    const admin = await signedIn(ADMIN)

    expect((await ask("/destinations/object-storage", admin, { intent: "close" })).body).toStrictEqual({ ok: true, message: "新規選択を停止しました。" })
    expect((await findDestination(db, "object-storage"))?.closedAt).not.toBeNull()

    const again = await ask("/destinations/object-storage", admin, { intent: "close" })
    expect([again.status, again.body.ok]).toStrictEqual([409, false])

    expect((await ask("/destinations/object-storage", admin, { intent: "reopen" })).body).toStrictEqual({ ok: true, message: "新規選択を再開しました。" })
    expect((await findDestination(db, "object-storage"))?.closedAt).toBeNull()
  })

  it("deletes a destination that no run names, and goes back to the list", async () => {
    const answer = await ask("/destinations/other-host", await signedIn(ADMIN), { intent: "delete" })

    expect([answer.status, answer.location]).toStrictEqual([302, "/destinations"])
    expect(await findDestination(db, "other-host")).toBeNull()
  })

  it("keeps a destination that a run names", async () => {
    const answer = await ask("/destinations/object-storage", await signedIn(ADMIN), { intent: "delete" })

    expect([answer.status, answer.body.ok]).toStrictEqual([409, false])
    expect(await findDestination(db, "object-storage")).not.toBeNull()
  })

  it("answers an operation on a name that no destination has as no destination", async () => {
    const admin = await signedIn(ADMIN)

    for (const intent of ["close", "reopen", "delete"]) {
      expect((await ask("/destinations/nothing", admin, { intent })).status).toBe(404)
    }
  })

  it("refuses an operation that it does not know", async () => {
    expect((await ask("/destinations/object-storage", await signedIn(ADMIN), { intent: "rename" })).status).toBe(400)
    expect((await ask("/destinations/object-storage", await signedIn(ADMIN), {})).status).toBe(400)
  })
})

describe("registering a destination", () => {
  it("is for administrators only", async () => {
    const alice = await signedIn(ALICE)

    expect((await ask("/destinations/new", alice)).status).toBe(403)
    expect((await ask("/destinations/new", alice, S3_FORM)).status).toBe(403)
    expect(await findDestination(db, "new-storage")).toBeNull()
    expect((await ask("/destinations/new", await signedIn(ADMIN))).status).toBe(200)
  })

  it("stores what the form sent, as the configuration files will have it, and opens the screen of the destination", async () => {
    const answer = await ask("/destinations/new", await signedIn(ADMIN), S3_FORM)

    expect([answer.status, answer.location]).toStrictEqual([302, "/destinations/new-storage"])
    expect(await findDestination(db, "new-storage")).toMatchObject({
      name: "new-storage",
      label: "New storage",
      place: { type: "s3", endpoint: "https://s3.example.jp", bucket: "zuke", prefix: "backup", region: null, storageClass: null },
      capacityBytes: 1.5 * TIB,
      prices: { source: "manual", storageYenPerTibMonth: 300, restoreYenPerTib: 0 },
      description: "line one\nline two",
      closedAt: null,
    })
  })

  it("says which fields were refused, gives back what was typed, and stores nothing", async () => {
    const answer = await ask("/destinations/new", await signedIn(ADMIN), { ...S3_FORM, name: "has space", endpoint: "s3.example.jp", capacity: "0" })

    expect(answer.status).toBe(400)
    expect(Object.keys(answer.body.errors).sort()).toStrictEqual(["capacity", "endpoint", "name"])
    expect(answer.body.values).toStrictEqual({ ...S3_FORM, name: "has space", endpoint: "s3.example.jp", capacity: "0" })
    expect(await listDestinations(db)).toHaveLength(2)
  })

  it("refuses a name that a destination has", async () => {
    const answer = await ask("/destinations/new", await signedIn(ADMIN), { ...S3_FORM, name: "object-storage" })

    expect(answer.status).toBe(409)
    expect(Object.keys(answer.body.errors)).toStrictEqual(["name"])
    expect((await findDestination(db, "object-storage"))?.label).toBe("Object storage")
  })

  it.each(["new", "x.data", "_"])("refuses the name %j, which is part of an address of another meaning", async (name) => {
    const answer = await ask("/destinations/new", await signedIn(ADMIN), { ...S3_FORM, name })

    expect(answer.status).toBe(400)
    expect(Object.keys(answer.body.errors)).toStrictEqual(["name"])
  })

  it("fetches the price list of the region of a destination of AWS, so that its prices are there at once", async () => {
    const aws = awsAnswers()

    const answer = await ask("/destinations/new", await signedIn(ADMIN), AWS_FORM)

    expect([answer.status, answer.location]).toStrictEqual([302, "/destinations/aws-ir"])
    expect(aws.requests()).toBe(2)
    const { body } = await ask<DetailBody>("/destinations/aws-ir", await signedIn(ALICE))
    expect(body.priceLists).toStrictEqual([{ region: "ap-northeast-1", publishedAt: "2026-12-14T23:07:27.000Z" }])
    expect(body.priceTable?.minStorageDays).toBe(90)
    expect(body.priceTable?.transferOut).toHaveLength(4)
  })

  it("does not fetch again for a second destination of the same region", async () => {
    const aws = awsAnswers()
    const admin = await signedIn(ADMIN)
    await ask("/destinations/new", admin, AWS_FORM)

    expect((await ask("/destinations/new", admin, { ...AWS_FORM, name: "aws-standard", storageClass: "STANDARD" })).status).toBe(302)

    expect(aws.requests()).toBe(2)
  })

  it("refuses a region that AWS has no price list for, and stores nothing", async () => {
    awsAnswers()

    const answer = await ask("/destinations/new", await signedIn(ADMIN), { ...AWS_FORM, region: "ap-northeast-9" })

    expect(answer.status).toBe(400)
    expect(Object.keys(answer.body.errors)).toStrictEqual(["region"])
    expect(await findDestination(db, "aws-ir")).toBeNull()
  })

  it("stores a destination of AWS when AWS cannot be reached, and shows it with the default prices", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("fetch failed"))))

    const answer = await ask("/destinations/new", await signedIn(ADMIN), AWS_FORM)

    expect([answer.status, answer.location]).toStrictEqual([302, "/destinations/aws-ir"])
    const { body } = await ask<DetailBody>("/destinations/aws-ir", await signedIn(ALICE))
    expect(body.priceLists).toStrictEqual([{ region: "ap-northeast-1", publishedAt: null }])
    expect(body.prices?.usd?.storagePerGibMonth).toBe(0.005)
  })

  it("asks AWS for nothing where the Zuke server must not fetch, and stores the destination", async () => {
    vi.stubEnv("ZUKE_PRICE_FETCH", "off")
    const aws = awsAnswers()

    const answer = await ask("/destinations/new", await signedIn(ADMIN), { ...AWS_FORM, region: "ap-northeast-9" })

    expect([answer.status, answer.location]).toStrictEqual([302, "/destinations/aws-ir"])
    expect(aws.requests()).toBe(0)
    expect((await ask("/destinations/aws-ir/edit", await signedIn(ADMIN), { ...AWS_FORM, region: "ap-northeast-8" })).status).toBe(302)
    expect(aws.requests()).toBe(0)
  })

  it("asks AWS for nothing when the prices are typed, whatever the region", async () => {
    const aws = awsAnswers()

    await ask("/destinations/new", await signedIn(ADMIN), { ...S3_FORM, region: "ap-northeast-1", storageClass: "STANDARD" })

    expect(aws.requests()).toBe(0)
  })

  it("does not ask AWS when another field of the form is refused", async () => {
    const aws = awsAnswers()

    expect((await ask("/destinations/new", await signedIn(ADMIN), { ...AWS_FORM, label: "" })).status).toBe(400)

    expect(aws.requests()).toBe(0)
  })
})

describe("changing a destination", () => {
  it("is for administrators only", async () => {
    const alice = await signedIn(ALICE)

    expect((await ask("/destinations/object-storage/edit", alice)).status).toBe(403)
    expect((await ask("/destinations/object-storage/edit", alice, { ...S3_FORM, label: "changed" })).status).toBe(403)
    expect((await findDestination(db, "object-storage"))?.label).toBe("Object storage")
  })

  it("starts the form with what is stored, in the form that the form sends", async () => {
    const { body } = await ask<EditBody>("/destinations/object-storage/edit", await signedIn(ADMIN))

    expect(body).toStrictEqual({
      name: "object-storage",
      label: "Object storage",
      type: "s3",
      values: {
        name: "object-storage",
        label: "Object storage",
        type: "s3",
        endpoint: "https://s3.example.jp",
        bucket: "zuke",
        prefix: "",
        region: "",
        storageClass: "",
        capacity: "100",
        priceSource: "manual",
        storagePrice: "300",
        restorePrice: "50",
        description: "ask an administrator for a key",
      },
    })
  })

  it("changes nothing when the form is sent as it started", async () => {
    const admin = await signedIn(ADMIN)
    const { body } = await ask<EditBody>("/destinations/object-storage/edit", admin)
    const before = await findDestination(db, "object-storage")

    const answer = await ask("/destinations/object-storage/edit", admin, body.values)

    expect([answer.status, answer.location]).toStrictEqual([302, "/destinations/object-storage"])
    expect(await findDestination(db, "object-storage")).toStrictEqual(before)
  })

  it.each([
    { capacity: "1.2346", storagePrice: "300.1234", restorePrice: "0.0001" },
    { capacity: "0.0001", storagePrice: "0", restorePrice: "1000000000" },
    { capacity: "7999.9999", storagePrice: "0.5", restorePrice: "12.5" },
  ])("changes and records nothing when a form with the numbers $capacity, $storagePrice and $restorePrice is sent as it started", async (numbers) => {
    const admin = await signedIn(ADMIN)
    await ask("/destinations/new", admin, { ...S3_FORM, ...numbers })
    const before = await findDestination(db, "new-storage")
    const records = (await db.select().from(event)).length

    const { body } = await ask<EditBody>("/destinations/new-storage/edit", admin)
    expect(body.values).toMatchObject(numbers)
    const answer = await ask("/destinations/new-storage/edit", admin, body.values)

    expect(answer.status).toBe(302)
    expect(await findDestination(db, "new-storage")).toStrictEqual(before)
    expect(await db.select().from(event)).toHaveLength(records)
  })

  it("changes what the form sent, and keeps the name and the type whatever the form says", async () => {
    const answer = await ask("/destinations/object-storage/edit", await signedIn(ADMIN), { ...S3_FORM, name: "renamed", type: "remote", host: "h", path: "/p", label: "Changed" })

    expect([answer.status, answer.location]).toStrictEqual([302, "/destinations/object-storage"])
    expect(await findDestination(db, "renamed")).toBeNull()
    expect(await findDestination(db, "object-storage")).toMatchObject({
      label: "Changed",
      place: { type: "s3", endpoint: "https://s3.example.jp", bucket: "zuke", prefix: "backup", region: null, storageClass: null },
      capacityBytes: 1.5 * TIB,
    })
  })

  it("says which fields were refused and changes nothing", async () => {
    const answer = await ask("/destinations/other-host/edit", await signedIn(ADMIN), { label: "Changed", host: "-oProxyCommand=x", path: "relative", priceSource: "manual", storagePrice: "0", restorePrice: "0" })

    expect(answer.status).toBe(400)
    expect(Object.keys(answer.body.errors).sort()).toStrictEqual(["host", "path"])
    expect((await findDestination(db, "other-host"))?.label).toBe("Another host")
  })

  it("does not let a destination that is not of the type s3 take its prices from AWS", async () => {
    const answer = await ask("/destinations/other-host/edit", await signedIn(ADMIN), { label: "x", host: "h", path: "/p", priceSource: "aws", region: "ap-northeast-1", storageClass: "STANDARD" })

    expect(answer.status).toBe(400)
    expect(Object.keys(answer.body.errors)).toStrictEqual(["priceSource"])
  })

  it("answers a name that no destination has as no destination", async () => {
    const admin = await signedIn(ADMIN)

    expect((await ask("/destinations/nothing/edit", admin)).status).toBe(404)
    expect((await ask("/destinations/nothing/edit", admin, S3_FORM)).status).toBe(404)
  })
})

describe("the destinations on the screens of the services", () => {
  it("names each destination of a service by what the screens call it, and marks a name that nobody registered", async () => {
    const { body } = await ask<HomeBody>("/", await signedIn(BOB))

    const rows = body.view === "list" ? body.listing.rows : []
    expect(rows).toHaveLength(1)
    expect(rows[0]?.destinations).toStrictEqual([
      { name: "object-storage", label: "Object storage" },
      { name: "typed-by-hand", label: null },
    ])
  })
})

describe("the notification targets", () => {
  const URL_A = "https://hooks.slack.com/services/T00000000/B00000000/aaaaaaaaaaaaaaaaaaaaaaaa"

  it("are for administrators only", async () => {
    const alice = await signedIn(ALICE)
    await createNotificationTarget(db, ADMIN, { type: "slack", label: "a channel", url: URL_A })
    const [target] = await listNotificationTargets(db)

    expect((await ask("/admins/notifications", alice)).status).toBe(403)
    expect((await ask("/admins/notifications", alice, { intent: "register", label: "x", url: "https://hooks.slack.com/services/T/B/x" })).status).toBe(403)
    expect((await ask("/admins/notifications", alice, { intent: "delete", id: target?.id ?? "" })).status).toBe(403)
    expect((await listNotificationTargets(db)).map((one) => one.url)).toStrictEqual([URL_A])
  })

  it("show an administrator each target with its whole address", async () => {
    await createNotificationTarget(db, ADMIN, { type: "slack", label: "a channel", url: URL_A })

    const { body } = await ask<TargetsBody>("/admins/notifications", await signedIn(ADMIN))

    expect(body.targets).toHaveLength(1)
    expect(body.targets[0]).toMatchObject({ type: "slack", label: "a channel", url: URL_A })
  })

  it("register a Slack webhook, and delete it", async () => {
    const admin = await signedIn(ADMIN)

    expect((await ask("/admins/notifications", admin, { intent: "register", label: " a channel ", url: ` ${URL_A} ` })).body).toMatchObject({ ok: true })
    const [target] = await listNotificationTargets(db)
    expect([target?.label, target?.url]).toStrictEqual(["a channel", URL_A])

    expect((await ask("/admins/notifications", admin, { intent: "delete", id: target?.id ?? "" })).body).toMatchObject({ ok: true })
    expect(await listNotificationTargets(db)).toStrictEqual([])
    const again = await ask("/admins/notifications", admin, { intent: "delete", id: target?.id ?? "" })
    expect([again.status, again.body.reason]).toStrictEqual([410, "absent"])
  })

  it.each([
    ["an address of another host", { label: "x", url: "https://example.jp/services/T/B/x" }, 400, "url"],
    ["an address inside the network of the Zuke server", { label: "x", url: "http://localhost:5432/services/x" }, 400, "url"],
    ["no address", { label: "x", url: "" }, 400, "url"],
    ["no label", { label: " ", url: URL_A }, 400, "label"],
  ])("refuse %s", async (_what, fields, status, reason) => {
    const answer = await ask("/admins/notifications", await signedIn(ADMIN), { intent: "register", ...fields })

    expect([answer.status, answer.body.reason]).toStrictEqual([status, reason])
    expect(await listNotificationTargets(db)).toStrictEqual([])
  })

  it("refuse a label that has the address of a webhook in it, and write the address nowhere", async () => {
    const answer = await ask("/admins/notifications", await signedIn(ADMIN), { intent: "register", label: URL_A, url: URL_A })

    expect([answer.status, answer.body.reason]).toStrictEqual([400, "label"])
    expect(await listNotificationTargets(db)).toStrictEqual([])
    expect(JSON.stringify(await db.select().from(event))).not.toContain("hooks.slack.com")
  })

  it("refuse an address that a target has", async () => {
    const admin = await signedIn(ADMIN)
    await ask("/admins/notifications", admin, { intent: "register", label: "a channel", url: URL_A })

    const answer = await ask("/admins/notifications", admin, { intent: "register", label: "again", url: URL_A })

    expect([answer.status, answer.body.reason]).toStrictEqual([409, "taken"])
  })

  it("refuse an operation that they do not know", async () => {
    expect((await ask("/admins/notifications", await signedIn(ADMIN), { intent: "update" })).status).toBe(400)
  })
})

describe("the record of the operations", () => {
  it("writes a change with the digits that were typed, so that a small change reads as a change", async () => {
    const admin = await signedIn(ADMIN)
    const { body: form } = await ask<EditBody>("/destinations/object-storage/edit", admin)
    await ask("/destinations/object-storage/edit", admin, { ...form.values, capacity: "100.4", storagePrice: "300.4", restorePrice: "12345.6789" })

    const { body } = await ask<EventsBody>("/admins/events", admin)

    expect(body.events[0]?.about).toStrictEqual([
      "容量: 100 TiB → 100.4 TiB",
      "保存単価: 300 円/TiB/月 → 300.4 円/TiB/月",
      "復元単価: 50 円/TiB → 12,345.6789 円/TiB",
    ])
  })

  it("says in the words of the screens what was changed of a destination, and never has the address of a notification target", async () => {
    const admin = await signedIn(ADMIN)
    await ask("/destinations/object-storage/edit", admin, { ...S3_FORM, label: "Changed", capacity: "", storagePrice: "350", prefix: "", description: "another text" })
    await ask("/destinations/object-storage", admin, { intent: "close" })
    await ask("/admins/notifications", admin, { intent: "register", label: "a channel", url: "https://hooks.slack.com/services/T00000000/B00000000/aaaaaaaaaaaaaaaaaaaaaaaa" })

    const { body } = await ask<EventsBody>("/admins/events", admin)

    const shown = body.events.slice(0, 3).map((one) => [one.action, one.subject, one.about])
    expect(shown).toStrictEqual([
      ["register-notification-target", "a channel", ["Slack"]],
      ["close-destination", "Changed", []],
      ["update-destination", "Changed", [
        "表示名: Object storage → Changed",
        "容量: 100 TiB → 上限なし",
        "保存単価: 300 円/TiB/月 → 350 円/TiB/月",
        "復元単価: 50 円/TiB → 0 円/TiB",
        "使い方",
      ]],
    ])
    expect(JSON.stringify(await db.select().from(event))).not.toContain("hooks.slack.com")
  })
})
