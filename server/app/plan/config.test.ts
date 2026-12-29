import fc from "fast-check"
import { describe, expect, it } from "vitest"

import type { DestinationPlace } from "~/destinations/names"
import { inFileOrder } from "~/services/config-copy"

import { type ConfigFacts, configText, excludePattern, hostConfig, type NamedChoice, plannedHosts, policiesOfHost, shellCommand } from "./config"
import type { Command, Policy } from "./model"

const SERVICE = { id: "0196f1a0-0000-7000-8000-000000000001", label: "サービス \"A\" <b> & c\\d" }
const SERVER = { url: "https://zuke.example.jp", token: "token-of-the-test" }

const PLACES = new Map<string, DestinationPlace>([
  ["s3-plain", { type: "s3", endpoint: "https://s3.example.jp", bucket: "zuke", prefix: null, region: null, storageClass: null }],
  ["s3-full", { type: "s3", endpoint: "https://s3.ap-northeast-1.amazonaws.com", bucket: "b", prefix: "zuke/prod", region: "ap-northeast-1", storageClass: "GLACIER_IR" }],
  ["ssh", { type: "remote", host: "zuke-nig", path: "/home/zuke/backup" }],
  ["mount", { type: "local", path: "/mnt/nas/zuke" }],
])

function policy(name: string, over: Partial<Policy> = {}): Policy {
  return { id: `id-${name}`, name, everyDays: 1, keepSnapshots: 30, destination: "s3-plain", startMinute: 0, weekday: null, slot: 1, maxRemoved: null, lockFile: "", credentialsFile: "", ...over }
}

function choice(path: string, by: string | null, sourceName: string | null = null, host = "host-a"): NamedChoice {
  return { host, path, policy: by === null ? null : `id-${by}`, sourceName: by === null ? null : sourceName }
}

function command(by: string | null, line: string, over: Partial<Command> = {}): Command {
  return { id: `${by ?? ""} ${line}`, policy: by === null ? null : `id-${by}`, line, cwd: "", env: "", timeout: "", ...over }
}

/**
 * A plan with each kind of destination, each value that a policy and a
 * command can have, and directories whose names have the characters that an
 * exclude pattern reads as something else.
 */
const FACTS: ConfigFacts = {
  service: SERVICE,
  server: SERVER,
  policies: [
    policy("daily"),
    policy("weekly", { everyDays: 7, weekday: 3, keepSnapshots: 8, destination: "s3-full", maxRemoved: 0, lockFile: "/var/lock/zuke weekly.lock", credentialsFile: "/etc/zuke/aws.credentials" }),
    policy("every-3-days", { everyDays: 3, keepSnapshots: 10, destination: "ssh", maxRemoved: 100, credentialsFile: "/not/for/ssh" }),
    policy("monthly", { everyDays: 31, keepSnapshots: 12, destination: "mount" }),
    policy("other-host"),
    policy("unused", { destination: null }),
  ],
  choices: [
    choice("/data", "daily", "data"),
    choice("/data/!bang", null),
    choice("/data/**", null),
    choice("/data/[x]", null),
    choice("/data/a*b", null),
    choice("/data/a*b/keep", "daily", "a_b-keep"),
    choice("/data/back\\slash", null),
    choice("/data/line\nbreak", null),
    choice("/data/mid!dle", null),
    choice("/data/q?", "weekly", "q_"),
    choice("/data/q?/!deep", null),
    choice("/data/sp ace/日本語", "every-3-days", "sp_ace-___"),
    choice("/srv/monthly", "monthly", "monthly"),
    choice("/data", "other-host", "data-2", "host-b"),
  ],
  commands: [
    command(null, "/usr/local/bin/prepare.sh --all"),
    command(null, "echo \"a b\" 'c' \\$HOME > /tmp/x && true | cat", { cwd: "/tmp/work dir", env: "A=1\nB=x y=z\nEMPTY=\n\n", timeout: "1h30m" }),
    command("daily", "pg_dump -Fc db > /data/dump/db.dump"),
    command("weekly", "find . -name '*.tmp' -delete", { timeout: "30s" }),
    command("other-host", "true"),
    command("unused", "false"),
  ],
  places: PLACES,
}

describe("hostConfig", () => {
  // The same file is in cli/internal/config/testdata/zuke-server.json, where a test of `zuke` reads it.
  // When the output changes on purpose, `vitest -u` writes the file here; copy it to the other place.
  it("writes the file that zuke is tested against", async () => {
    const config = hostConfig(FACTS, "host-a")
    if (config === null) throw new Error("no file")

    await expect(configText(config)).toMatchFileSnapshot("./testdata/host-config.json")
  })

  it("writes the fields in the order that the copies of the hosts are shown in", () => {
    const config = hostConfig(FACTS, "host-a")

    expect(JSON.stringify(inFileOrder(config))).toBe(JSON.stringify(config))
  })

  it("gives a host only the policies that copy its directories, and every host the commands for every policy", () => {
    const b = hostConfig(FACTS, "host-b")

    expect(b?.policies.map((one) => one.name)).toStrictEqual(["other-host"])
    expect(b?.policies[0]?.before).toStrictEqual([{ command: ["/bin/sh", "-c", "true"] }])
    expect(b?.before).toStrictEqual(hostConfig(FACTS, "host-a")?.before)
    expect(hostConfig(FACTS, "host-a")?.policies.map((one) => one.name)).toStrictEqual(["daily", "weekly", "every-3-days", "monthly"])
  })

  it("gives no file to a host that no policy copies a directory of", () => {
    const facts = { ...FACTS, choices: [...FACTS.choices, choice("/only/not/copied", null, null, "host-c")] }

    expect(hostConfig(facts, "host-c")).toBeNull()
    expect(hostConfig(facts, "host-z")).toBeNull()
    expect(hostConfig(facts, "")).toBeNull()
  })

  it("writes no field for a value that the owner left to zuke", () => {
    const config = hostConfig({ ...FACTS, policies: [policy("daily")], choices: [choice("/data", "daily", "data")], commands: [] }, "host-a")

    expect(config).toStrictEqual({
      service: SERVICE,
      server: SERVER,
      policies: [{
        name: "daily",
        every: "1d",
        keep_snapshots: 30,
        sources: [{ name: "data", path: "/data" }],
        destination: { name: "s3-plain", type: "s3", endpoint: "https://s3.example.jp", bucket: "zuke", prefix: SERVICE.id },
      }],
    })
  })

  it("writes the file of a key only for an S3 destination", () => {
    const of = (destination: string) => hostConfig({
      ...FACTS,
      policies: [policy("daily", { destination, credentialsFile: "/keys/file" })],
      choices: [choice("/data", "daily", "data")],
      commands: [],
    }, "host-a")?.policies[0]?.destination

    expect(of("s3-plain")).toMatchObject({ credentials_file: "/keys/file" })
    expect(of("ssh")).toStrictEqual({ name: "ssh", type: "remote", host: "zuke-nig", path: `/home/zuke/backup/${SERVICE.id}` })
    expect(of("mount")).toStrictEqual({ name: "mount", type: "local", path: `/mnt/nas/zuke/${SERVICE.id}` })
  })

  it("puts the service under the prefix of an S3 destination, or at the top of a bucket that has none", () => {
    const config = hostConfig(FACTS, "host-a")

    expect(config?.policies[0]?.destination.prefix).toBe(SERVICE.id)
    expect(config?.policies[1]?.destination.prefix).toBe(`zuke/prod/${SERVICE.id}`)
  })

  it("keeps a directory of a source out of it only when the directory has a choice of its own directly below", () => {
    const config = hostConfig({
      ...FACTS,
      policies: [policy("daily"), policy("weekly")],
      choices: [
        choice("/a", "daily", "a"),
        choice("/a/b", null),
        // Under a directory that is kept out already: `zuke run` does not walk into `/a/b`.
        choice("/a/b/c", null),
        choice("/a/b/d", "weekly", "b-d"),
        choice("/a/b/d/e", "daily", "b-d-e"),
        choice("/ab", "weekly", "ab"),
      ],
      commands: [],
    }, "host-a")

    expect(config?.policies.map((one) => one.sources)).toStrictEqual([
      [{ name: "a", path: "/a", exclude: ["b/"] }, { name: "b-d-e", path: "/a/b/d/e" }],
      [{ name: "b-d", path: "/a/b/d", exclude: ["e/"] }, { name: "ab", path: "/ab" }],
    ])
  })

  it("does not keep a directory of another host out of a source", () => {
    const config = hostConfig({
      ...FACTS,
      policies: [policy("daily"), policy("other-host")],
      choices: [choice("/data", "daily", "data"), choice("/data/x", "other-host", "x", "host-b"), choice("/data/y", null, null, "host-b")],
      commands: [],
    }, "host-a")

    expect(config?.policies[0]?.sources).toStrictEqual([{ name: "data", path: "/data" }])
  })

  it("refuses a plan that is no saved plan: a policy that copies with no destination, a destination that is not registered, a source with no name", () => {
    const base = { ...FACTS, commands: [] }

    expect(() => hostConfig({ ...base, policies: [policy("daily", { destination: null })], choices: [choice("/data", "daily", "data")] }, "host-a")).toThrow(/no destination/)
    expect(() => hostConfig({ ...base, policies: [policy("daily", { destination: "gone" })], choices: [choice("/data", "daily", "data")] }, "host-a")).toThrow(/no destination/)
    expect(() => hostConfig({ ...base, policies: [policy("daily")], choices: [{ host: "host-a", path: "/data", policy: "id-daily", sourceName: null }] }, "host-a")).toThrow(/no name/)
  })

  it("writes a line that an owner typed as one argument of a shell, whatever it has in it", () => {
    fc.assert(fc.property(fc.string({ unit: "grapheme", minLength: 1 }), (line) => {
      const config = hostConfig({ ...FACTS, policies: [policy("daily")], choices: [choice("/data", "daily", "data")], commands: [command(null, line)] }, "host-a")
      if (config === null) throw new Error("no file")

      const read = JSON.parse(configText(config)) as { before: { command: string[] }[] }
      expect(read.before).toStrictEqual([{ command: ["/bin/sh", "-c", line] }])
    }))
  })
})

describe("shellCommand", () => {
  it("names the shell that cron uses", () => {
    expect(shellCommand("a | b > c")).toStrictEqual(["/bin/sh", "-c", "a | b > c"])
  })
})

describe("plannedHosts and policiesOfHost", () => {
  it("lists the hosts with a directory that is copied, by name", () => {
    expect(plannedHosts(FACTS.choices)).toStrictEqual(["host-a", "host-b"])
    expect(plannedHosts([choice("/x", null)])).toStrictEqual([])
    expect(plannedHosts([])).toStrictEqual([])
  })

  it("lists the policies of a host in the order of the plan", () => {
    expect(policiesOfHost(FACTS.policies, FACTS.choices, "host-a").map((one) => one.name)).toStrictEqual(["daily", "weekly", "every-3-days", "monthly"])
    expect(policiesOfHost(FACTS.policies, FACTS.choices, "host-z")).toStrictEqual([])
  })
})

/** What a pattern of one directory matches when no character of it is special: the pattern without its escapes. */
function unescaped(pattern: string): string {
  return pattern.replace(/\\(.)/gsu, "$1")
}

describe("excludePattern", () => {
  it.each([
    ["/data", "/data/tmp", "tmp/"],
    ["/data", "/data/a/b", "a/b/"],
    ["/", "/proc", "proc/"],
    ["/", "/a/b", "a/b/"],
    ["/data", "/data/a*b", "a\\*b/"],
    ["/data", "/data/q?", "q\\?/"],
    ["/data", "/data/[x]", "\\[x]/"],
    ["/data", "/data/back\\slash", "back\\\\slash/"],
    ["/data", "/data/**", "\\*\\*/"],
    ["/data", "/data/!bang", "\\!bang/"],
    ["/data", "/data/mid!dle", "mid!dle/"],
    ["/data", "/data/a/!b", "a/!b/"],
    ["/data", "/data/\\!", "\\\\!/"],
    ["/da*ta", "/da*ta/x", "x/"],
  ])("writes %j under %j as %j", (source, below, pattern) => {
    expect(excludePattern(source, below)).toBe(pattern)
  })

  const name = fc.string({ unit: "grapheme", minLength: 1 }).filter((text) => !text.includes("/") && text !== "." && text !== "..")

  it("escapes every character that a pattern reads as something else, and nothing more", () => {
    fc.assert(fc.property(fc.array(name, { minLength: 1, maxLength: 4 }), fc.constantFrom("/", "/data", "/a/b"), (names, source) => {
      const relative = names.join("/")
      const pattern = excludePattern(source, `${source === "/" ? "" : source}/${relative}`)

      expect(unescaped(pattern)).toBe(`${relative}/`)
      // Without its escaped characters, the pattern has no special character left.
      expect(pattern.replace(/\\./gsu, "")).not.toMatch(/[*?[\\]/)
      expect(pattern.startsWith("!")).toBe(false)
      expect(pattern.startsWith("/")).toBe(false)
    }))
  })
})
