import { createHash } from "node:crypto"

import { beforeEach, describe, expect, it } from "vitest"

import { scanLimits, storeScan } from "~/api/scans.server"
import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { seedService } from "~/db/_seed.server"
import { hostConfig as hostConfigRow } from "~/db/schema"
import { createDestination, updateDestination } from "~/destinations/destinations.server"
import type { DestinationInput } from "~/destinations/names"
import { sentCopy } from "~/services/config-diff"
import { renameService } from "~/services/services.server"

import { hostConfig } from "./config"
import { compareCopies, differingHosts } from "./copies.server"
import type { Plan } from "./model"
import { savePlan } from "./plan.server"
import { configFacts } from "./setup.server"

/** The copies that hosts sent, compared with the files that the plan makes, against the test database. */
const db = getDb()
const ADMIN = { sub: "sub-admin", accountName: "admin", name: "Admin" }
const URL = "https://zuke.example.jp"
const LABEL = "my service"

const DESTINATION: DestinationInput = {
  name: "s3",
  label: "s3",
  place: { type: "s3", endpoint: "https://s3.example.jp", bucket: "bucket", prefix: null, region: null, storageClass: null },
  capacityBytes: null,
  prices: { source: "manual", storageYenPerTibMonth: 1, restoreYenPerTib: 0 },
  description: "",
}

let serviceId: string
let token: string

async function scanned(host: string): Promise<void> {
  const text = [
    JSON.stringify({ zuke_scan: 1, zuke_version: "1.2.3", host, root: "/data", scanned_at: "2026-12-24T03:15:00Z" }),
    JSON.stringify({ path: ".", files: 1, size: 10, changed: { "1d": 1, "7d": 2, "30d": 3 } }),
  ]
  const source = (async function* () {
    for (const line of text) yield await Promise.resolve(line)
  })()
  await storeScan(db, serviceId, source, createHash("sha256").update(text.join("\n")).digest("hex"), scanLimits(10_000))
}

/** A plan with one policy for each host, each with a command that has the variables `env`. */
async function planned(hosts: string[], env = ""): Promise<void> {
  const draft: Plan = {
    policies: hosts.map((host, index) => ({ id: host, name: `policy-${host}`, everyDays: 1, keepSnapshots: 30, destination: "s3", startMinute: 90, weekday: null, slot: index + 1, maxRemoved: null, lockFile: "", credentialsFile: "" })),
    choices: hosts.map((host) => ({ host, path: "/data", policy: host })),
    commands: [{ id: "c", policy: null, line: "pg_dump db > /data/db.sql", cwd: "", env, timeout: "" }],
  }
  for (const host of hosts) await scanned(host)
  expect(await savePlan(db, { accountName: "owner" }, serviceId, 0, draft)).toStrictEqual({ saved: true })
}

/** The copy that a host with the file of the plan sends. */
async function fileOf(host: string): Promise<Record<string, unknown>> {
  const read = await configFacts(db, { id: serviceId, label: LABEL }, { url: URL, token: "" })
  const config = read === null ? null : hostConfig(read.facts, host)
  if (config === null) throw new Error(`no file for ${host}`)
  return sentCopy(config) as Record<string, unknown>
}

async function sends(host: string, config: unknown, startedAt = new Date("2026-12-20T00:00:00Z")): Promise<void> {
  await db.insert(hostConfigRow).values({ serviceId, host, config, startedAt })
}

const service = () => ({ id: serviceId, label: LABEL })
const compare = () => compareCopies(db, service(), URL, { lines: true })
const states = async () => (await compare()).hosts.map((one) => [one.host, one.state])

beforeEach(async () => {
  await emptyDatabase()
  await createDestination(db, ADMIN, DESTINATION)
  const seeded = await seedService(LABEL)
  serviceId = seeded.id
  token = seeded.token
})

describe("compareCopies", () => {
  it("compares nothing when no owner saved a plan", async () => {
    await sends("host-b", { a: 1 })
    await sends("host-a", { a: 2 })

    const found = await compare()

    expect(found.saved).toBeNull()
    expect(found.hosts.map((one) => [one.host, one.state, one.lines])).toStrictEqual([["host-a", "uncompared", null], ["host-b", "uncompared", null]])
    expect(await differingHosts(db, service(), URL)).toStrictEqual([])
  })

  it("says who saved the plan", async () => {
    await planned(["host-a"])

    const { saved } = await compare()

    expect(saved?.byName).toBe("owner")
    expect(saved?.at).toBeInstanceOf(Date)
  })

  it("says that a host of the plan with no copy sent none", async () => {
    await planned(["host-a"])

    expect((await compare()).hosts).toStrictEqual([{ host: "host-a", state: "absent", copy: null, lines: null }])
    expect(await differingHosts(db, service(), URL)).toStrictEqual([])
  })

  it("says that a host which has the file of the plan runs the same", async () => {
    await planned(["host-a"])
    await sends("host-a", await fileOf("host-a"))

    expect(await states()).toStrictEqual([["host-a", "same"]])
    expect(await differingHosts(db, service(), URL)).toStrictEqual([])
  })

  it.each([
    ["names of different lengths", "LONG_NAME=1\nB=2"],
    ["names that are not typed in alphabetical order", "B=1\nA=2"],
  ])("says the same for a file with variables of %s, which the database stores in an order of its own", async (_what, env) => {
    await planned(["host-a"], env)
    await sends("host-a", await fileOf("host-a"))

    const [one] = (await compare()).hosts

    expect([one?.state, one?.lines]).toStrictEqual(["same", null])
  })

  it("shows the lines of one value that differs, without the token and the values of the variables", async () => {
    await planned(["host-a"], "SECRET_NAME=secret-value-1")
    const copy = await fileOf("host-a") as { policies: { keep_snapshots: number }[] }
    const [policy] = copy.policies
    if (policy !== undefined) policy.keep_snapshots = 7
    await sends("host-a", copy)

    const [one] = (await compare()).hosts

    expect(one?.state).toBe("different")
    expect(one?.lines?.filter((line) => line.kind === "removed" || line.kind === "added")).toStrictEqual([
      { kind: "removed", text: "      \"keep_snapshots\": 7," },
      { kind: "added", text: "      \"keep_snapshots\": 30," },
    ])
    expect(JSON.stringify(one)).not.toContain("secret-value-1")
    expect(JSON.stringify(one)).not.toContain(token)
  })

  it("does not give the lines when they are not asked for", async () => {
    await planned(["host-a"])
    await sends("host-a", { note: "x" })

    expect((await compareCopies(db, service(), URL, { lines: false })).hosts[0]).toMatchObject({ state: "different", lines: null })
    expect((await compare()).hosts[0]?.lines).not.toBeNull()
  })

  it.each([
    // As Postgres writes it, `{"note": "…"}` has 12 characters around the text.
    ["a copy of 65,536 characters", 65_536 - 12, "different", false],
    ["a copy of 65,537 characters", 65_537 - 12, "large", true],
  ] as const)("for %s says %s, and reads it only when it is not large", async (_what, length, state, large) => {
    await planned(["host-a"])
    await sends("host-a", { note: "x".repeat(length) })

    const [one] = (await compare()).hosts

    expect(one).toMatchObject({ state, copy: { large } })
    expect([one?.lines === null, one?.copy?.config === null]).toStrictEqual([large, large])
    // Nothing says that a copy that was not read differs: the tab is not marked for it.
    expect(await differingHosts(db, service(), URL)).toStrictEqual(large ? [] : ["host-a"])
  })

  it("reads the copy of a host of the plan however many other hosts sent one since", async () => {
    await planned(["host-a"])
    await sends("host-a", await fileOf("host-a"), new Date("2026-01-01T00:00:00Z"))
    for (let other = 0; other < 55; other++) await sends(`other-${String(other).padStart(2, "0")}`, { other }, new Date(Date.UTC(2026, 11, 1, 0, other)))

    const found = (await compare()).hosts

    expect(found.find((one) => one.host === "host-a")?.state).toBe("same")
    // The fifty newest of the others, and the host of the plan.
    expect(found).toHaveLength(51)
  })

  it("hands on neither a token nor a value of a variable that a stored copy has", async () => {
    await planned(["host-a"])
    await sends("host-a", { ...await fileOf("host-a"), server: { url: URL, token: "token-in-a-copy" }, before: [{ command: ["/bin/true"], env: { NAME: "value-in-a-copy" } }] })

    const text = JSON.stringify(await compare())

    expect(text).not.toContain("token-in-a-copy")
    expect(text).not.toContain("value-in-a-copy")
    expect(text).toContain("NAME")
  })

  it("lists the hosts that differ, and neither the hosts that the plan does not have nor the others", async () => {
    await planned(["host-a", "host-b", "host-c"])
    await sends("host-a", await fileOf("host-a"))
    await sends("host-b", { ...await fileOf("host-b"), policies: [] })
    await sends("host-z", await fileOf("host-a"))

    expect(await states()).toStrictEqual([["host-a", "same"], ["host-b", "different"], ["host-c", "absent"], ["host-z", "unplanned"]])
    // The copy of a host that the plan does not have never goes away, so the tab is not marked for it.
    expect(await differingHosts(db, service(), URL)).toStrictEqual(["host-b"])
  })

  it("still says the same after the service is renamed", async () => {
    await planned(["host-a"])
    await sends("host-a", await fileOf("host-a"))

    await renameService(db, serviceId, "another name")

    expect((await compareCopies(db, { id: serviceId, label: "another name" }, URL, { lines: true })).hosts[0]?.state).toBe("same")
  })

  it("says that a host differs after an administrator changes the endpoint of the destination", async () => {
    await planned(["host-a"])
    await sends("host-a", await fileOf("host-a"))

    await updateDestination(db, ADMIN, { ...DESTINATION, place: { type: "s3", endpoint: "https://s3-new.example.jp", bucket: "bucket", prefix: null, region: null, storageClass: null } })

    expect(await states()).toStrictEqual([["host-a", "different"]])
    expect(await differingHosts(db, service(), URL)).toStrictEqual(["host-a"])
  })

  it("does not read the copies of another service", async () => {
    await planned(["host-a"])
    const other = await seedService("another")
    await db.insert(hostConfigRow).values({ serviceId: other.id, host: "host-z", config: {}, startedAt: new Date() })

    expect(await states()).toStrictEqual([["host-a", "absent"]])
  })
})
