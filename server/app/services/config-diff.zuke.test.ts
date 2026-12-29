import { readFileSync } from "node:fs"

import { describe, expect, it } from "vitest"

import { compareCopy } from "./config-diff"

function read(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../plan/testdata/${name}`, import.meta.url), "utf8")) as unknown
}

// host-config.json is a file as the Zuke server writes it, and host-config-copy.json is the copy
// that `zuke` sends of that file: a test of `zuke` keeps the same two files, and fails when `zuke`
// sends another copy (cli/internal/config/zukeserver_test.go).
describe("the copy that zuke sends of a file of the Zuke server", () => {
  it("is the same as the file: a host that has the file is shown as a host that runs the plan", () => {
    expect(compareCopy(read("host-config-copy.json"), read("host-config.json"), { lines: true })).toStrictEqual({ same: true })
  })

  it("has no token and no value of an environment variable", () => {
    const copy = JSON.stringify(read("host-config-copy.json"))
    const file = read("host-config.json") as { server: { token: string } }

    expect(copy).not.toContain(file.server.token)
    expect(copy).toContain("\"env\":{\"A\":null,\"B\":null,\"EMPTY\":null}")
  })
})
