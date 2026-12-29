import { createHash } from "node:crypto"

import { beforeEach, describe, expect, it } from "vitest"

import { scanLimits, storeScan } from "~/api/scans.server"
import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { seedService } from "~/db/_seed.server"
import { createDestination, setDestinationClosed, updateDestination } from "~/destinations/destinations.server"
import type { DestinationInput, DestinationPlace } from "~/destinations/names"

import type { Choice, Command, Plan, Policy } from "./model"
import { savePlan } from "./plan.server"
import { hostConfigText, hostSetups } from "./setup.server"

/** What an owner is given for each host of a saved plan. */
const db = getDb()
const ADMIN = { sub: "sub-admin", accountName: "admin", name: "Admin" }
const BY = { accountName: "owner" }
const SERVER = { url: "https://zuke.example.jp", token: "the-token-of-the-service" }

const S3: DestinationPlace = { type: "s3", endpoint: "https://s3.example.jp", bucket: "bucket", prefix: "pre", region: null, storageClass: null }
const REMOTE: DestinationPlace = { type: "remote", host: "backup", path: "/srv/backup" }
const LOCAL: DestinationPlace = { type: "local", path: "/mnt/backup" }

function registered(name: string, place: DestinationPlace): DestinationInput {
  return {
    name,
    label: `label of ${name}`,
    place,
    capacityBytes: null,
    prices: { source: "manual", storageYenPerTibMonth: 1, restoreYenPerTib: 0 },
    description: "",
  }
}

/** Stores a scan result of `/data` of a host with the directories. */
async function scanned(serviceId: string, host: string, directories: string[]): Promise<void> {
  const text = [
    JSON.stringify({ zuke_scan: 1, zuke_version: "1.2.3", host, root: "/data", scanned_at: "2026-12-24T03:15:00Z" }),
    ...[...directories, "."].map((path) => JSON.stringify({ path, files: 1, size: 10, changed: { "1d": 1, "7d": 2, "30d": 3 } })),
  ]
  const source = (async function* () {
    for (const line of text) yield await Promise.resolve(line)
  })()
  await storeScan(db, serviceId, source, createHash("sha256").update(text.join("\n")).digest("hex"), scanLimits(10_000))
}

function policy(name: string, slot: number, over: Partial<Policy> = {}): Policy {
  return { id: name, name, everyDays: 1, keepSnapshots: 30, destination: "local", startMinute: 90, weekday: null, slot, maxRemoved: null, lockFile: "", credentialsFile: "", ...over }
}

function choice(host: string, path: string, by: string | null): Choice {
  return { host, path, policy: by }
}

function command(id: string, by: string | null, line: string): Command {
  return { id, policy: by, line, cwd: "", env: "", timeout: "" }
}

/** A service with a scan result of `/data` of the hosts `host-a` and `host-b`, and the plan saved. */
async function planned(draft: Plan) {
  const seeded = await seedService("my service")
  await scanned(seeded.id, "host-b", ["x", "y"])
  await scanned(seeded.id, "host-a", ["x", "y"])
  expect(await savePlan(db, BY, seeded.id, 0, draft)).toStrictEqual({ saved: true })
  return { id: seeded.id, label: "my service" }
}

interface Written {
  service: { id: string, label: string }
  server: { url: string, token: string }
  before?: { command: string[] }[]
  policies: {
    name: string
    before?: { command: string[] }[]
    sources: { name: string, path: string, exclude?: string[] }[]
    destination: Record<string, string>
  }[]
}

async function setups(service: { id: string, label: string }) {
  return (await hostSetups(db, service, SERVER)).map((one) => ({ ...one, file: JSON.parse(one.config) as Written }))
}

beforeEach(async () => {
  await emptyDatabase()
  await createDestination(db, ADMIN, registered("s3", S3))
  await createDestination(db, ADMIN, registered("remote", REMOTE))
  await createDestination(db, ADMIN, registered("local", LOCAL))
})

describe("hostSetups", () => {
  it("gives no host when no owner saved a plan", async () => {
    const seeded = await seedService()
    const service = { id: seeded.id, label: "s" }

    expect(await hostSetups(db, service, SERVER)).toStrictEqual([])
    expect(await hostConfigText(db, service, SERVER, "host-a")).toBeNull()
  })

  it.each<[string, Plan]>([
    ["nothing", { policies: [], choices: [], commands: [] }],
    ["policies and a command, and no directory", { policies: [policy("p", 1)], choices: [], commands: [command("c", null, "true")] }],
    ["only directories that are not copied", { policies: [policy("p", 1)], choices: [choice("host-a", "/data/x", null)], commands: [] }],
  ])("gives no host for a plan of %s", async (_what, draft) => {
    const service = await planned(draft)

    expect(await hostSetups(db, service, SERVER)).toStrictEqual([])
    expect(await hostConfigText(db, service, SERVER, "host-a")).toBeNull()
  })

  it("gives each host its policies, in the order of the hosts, with the commands for every policy in both files", async () => {
    const service = await planned({
      policies: [policy("b-daily", 1), policy("a-daily", 2), policy("a-other", 3), policy("unused", 4)],
      choices: [choice("host-b", "/data/x", "b-daily"), choice("host-a", "/data/y", "a-other"), choice("host-a", "/data/x", "a-daily")],
      commands: [command("1", "a-daily", "of a"), command("2", null, "every"), command("3", "b-daily", "of b"), command("4", "unused", "of nobody")],
    })

    const found = await setups(service)

    expect(found.map((one) => one.host)).toStrictEqual(["host-a", "host-b"])
    expect(found.map((one) => one.file.policies.map((each) => each.name))).toStrictEqual([["a-daily", "a-other"], ["b-daily"]])
    expect(found.map((one) => one.policies.map((each) => [each.name, each.slot]))).toStrictEqual([[["a-daily", 2], ["a-other", 3]], [["b-daily", 1]]])
    for (const one of found) {
      expect(one.file.service).toStrictEqual(service)
      expect(one.file.server).toStrictEqual(SERVER)
      expect(one.file.before?.map((each) => each.command)).toStrictEqual([["/bin/sh", "-c", "every"]])
      expect(one.config).not.toContain("of nobody")
    }
    expect(found.map((one) => one.file.policies.map((each) => each.before?.map((entry) => entry.command[2]) ?? []))).toStrictEqual([[["of a"], []], [["of b"]]])
  })

  it("leaves out of a source the directory below that is not copied", async () => {
    const service = await planned({
      policies: [policy("p", 1)],
      choices: [choice("host-a", "/data", "p"), choice("host-a", "/data/x", null)],
      commands: [],
    })

    const [one] = await setups(service)

    expect(one?.file.policies[0]?.sources).toStrictEqual([{ name: "data", path: "/data", exclude: ["x/"] }])
  })

  it("asks for the file beside the configuration file when an s3 policy names none", async () => {
    const service = await planned({ policies: [policy("p", 1, { destination: "s3" })], choices: [choice("host-a", "/data/x", "p")], commands: [] })

    const [one] = await setups(service)

    expect(one?.needs).toStrictEqual([{ name: "s3", label: "label of s3", type: "s3", credentialsFiles: [null] }])
  })

  it("asks for each key file of one destination once", async () => {
    const names = ["one", "two", "again", "none", "none-again"]
    const files = ["/keys/one", "/keys/two", "/keys/one", "", ""]
    const seeded = await seedService("my service")
    const service = { id: seeded.id, label: "my service" }
    await scanned(service.id, "host-a", names)
    expect(await savePlan(db, BY, service.id, 0, {
      policies: names.map((name, index) => policy(name, index + 1, { destination: "s3", credentialsFile: files[index] ?? "" })),
      choices: names.map((name) => choice("host-a", `/data/${name}`, name)),
      commands: [],
    })).toStrictEqual({ saved: true })

    const [one] = await setups(service)

    expect(one?.needs).toStrictEqual([{ name: "s3", label: "label of s3", type: "s3", credentialsFiles: ["/keys/one", "/keys/two", null] }])
    expect(one?.file.policies.map((each) => each.destination.credentials_file)).toStrictEqual(["/keys/one", "/keys/two", "/keys/one", undefined, undefined])
  })

  it("asks a remote and a local destination for the directory of the service, once each", async () => {
    const service = await planned({
      policies: [policy("r", 1, { destination: "remote" }), policy("l", 2), policy("l2", 3)],
      choices: [choice("host-a", "/data/x", "r"), choice("host-a", "/data/y", "l"), choice("host-a", "/data", "l2")],
      commands: [],
    })

    const [one] = await setups(service)

    expect(one?.needs).toStrictEqual([
      { name: "remote", label: "label of remote", type: "remote", host: "backup", path: `/srv/backup/${service.id}` },
      { name: "local", label: "label of local", type: "local", path: `/mnt/backup/${service.id}` },
    ])
  })

  it("has for each host only what its own destinations need", async () => {
    const service = await planned({
      policies: [policy("a", 1, { destination: "s3" }), policy("b", 2, { destination: "remote" })],
      choices: [choice("host-a", "/data/x", "a"), choice("host-b", "/data/x", "b")],
      commands: [],
    })

    expect((await setups(service)).map((one) => one.needs.map((need) => need.name))).toStrictEqual([["s3"], ["remote"]])
  })

  it("has two commands and one crontab line for each policy, in the order of the plan", async () => {
    const service = await planned({
      policies: [
        policy("monthly", 1, { everyDays: 31, startMinute: 0 }),
        policy("weekly", 2, { everyDays: 7, weekday: 6, startMinute: 1439 }),
        policy("daily", 3, { startMinute: 90 }),
      ],
      choices: [choice("host-a", "/data/x", "daily"), choice("host-a", "/data/y", "weekly"), choice("host-a", "/data", "monthly")],
      commands: [],
    })

    const [one] = await setups(service)

    expect(one?.commands.split("\n")).toStrictEqual(["monthly", "weekly", "daily"].flatMap((name) => [
      `zuke run --config <zuke.json の path> --policy ${name} --dry-run`,
      `zuke run --config <zuke.json の path> --policy ${name}`,
    ]))
    expect(one?.crontab.split("\n")).toStrictEqual([
      "0 0 1 * * <zuke の path> run --config <zuke.json の path> --policy monthly",
      "59 23 * * 6 <zuke の path> run --config <zuke.json の path> --policy weekly",
      "30 1 * * * <zuke の path> run --config <zuke.json の path> --policy daily",
    ])
  })

  it("is made from what the destinations are now, also from one that is closed", async () => {
    const service = await planned({ policies: [policy("p", 1, { destination: "s3" })], choices: [choice("host-a", "/data/x", "p")], commands: [] })
    const before = (await setups(service))[0]?.file.policies[0]?.destination
    expect(before).toStrictEqual({ name: "s3", type: "s3", endpoint: "https://s3.example.jp", bucket: "bucket", prefix: `pre/${service.id}` })

    await updateDestination(db, ADMIN, registered("s3", { type: "s3", endpoint: "https://other.example.jp", bucket: "moved", prefix: null, region: "ap-northeast-1", storageClass: "STANDARD_IA" }))
    await setDestinationClosed(db, ADMIN, "s3", true)

    const after = { name: "s3", type: "s3", endpoint: "https://other.example.jp", bucket: "moved", prefix: service.id, region: "ap-northeast-1", storage_class: "STANDARD_IA" }
    expect((await setups(service))[0]?.file.policies[0]?.destination).toStrictEqual(after)
    const text = await hostConfigText(db, service, SERVER, "host-a")
    expect((JSON.parse(text ?? "null") as Written).policies[0]?.destination).toStrictEqual(after)
  })

  it("does not have the plan of another service", async () => {
    await planned({ policies: [policy("p", 1)], choices: [choice("host-a", "/data/x", "p")], commands: [] })
    const other = await seedService("other")

    expect(await hostSetups(db, { id: other.id, label: "other" }, SERVER)).toStrictEqual([])
    expect(await hostConfigText(db, { id: other.id, label: "other" }, SERVER, "host-a")).toBeNull()
  })
})

describe("hostConfigText", () => {
  it("is the text that hostSetups gives for the host, with any character in the commands", async () => {
    const line = `echo "a\\b" '$x' 保存 \u{1F600} \u2028 </script>`
    const service = await planned({
      policies: [policy("p", 1), policy("q", 2)],
      choices: [choice("host-a", "/data/x", "p"), choice("host-b", "/data/x", "q")],
      commands: [{ ...command("c", null, line), env: "__proto__=1\nconstructor=2" }],
    })

    const found = await setups(service)

    expect(found).toHaveLength(2)
    for (const one of found) {
      expect(await hostConfigText(db, service, SERVER, one.host)).toBe(one.config)
      expect(one.file.before?.[0]?.command).toStrictEqual(["/bin/sh", "-c", line])
      expect(one.config).toContain("\"__proto__\": \"1\"")
      expect(one.config).toContain("\"constructor\": \"2\"")
    }
  })

  it.each(["host-c", "", "HOST-A", "host-a ", "host-a\u0000"])("is null for the host %j, which the plan does not have", async (host) => {
    const service = await planned({ policies: [policy("p", 1)], choices: [choice("host-a", "/data/x", "p")], commands: [] })

    expect(await hostConfigText(db, service, SERVER, host)).toBeNull()
  })

  it("is null for a host whose only choices are not to copy", async () => {
    const service = await planned({ policies: [policy("p", 1)], choices: [choice("host-a", "/data/x", "p"), choice("host-b", "/data/x", null)], commands: [] })

    expect(await hostConfigText(db, service, SERVER, "host-b")).toBeNull()
  })
})
