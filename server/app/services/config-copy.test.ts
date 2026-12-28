import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { configCopyText, inFileOrder } from "./config-copy"

describe("inFileOrder", () => {
  it("puts the fields of a copy in the order of a configuration file", () => {
    // The order of the keys here is the one that Postgres gives a JSON object back in.
    const copy = {
      before: [{ env: { A: null }, cwd: "/", command: ["/bin/true"], timeout: "1h" }],
      server: { url: "https://zuke.example.jp" },
      service: { id: "id-1", label: "a service" },
      policies: [{
        name: "daily",
        every: "1d",
        before: [{ timeout: "5m", command: ["/bin/dump"] }],
        sources: [{ name: "dump", path: "/data/dump", exclude: ["tmp/"] }],
        lock_file: "/tmp/daily.lock",
        destination: { name: "object-storage", type: "s3", bucket: "zuke", prefix: "id-1", region: "ap-northeast-1", endpoint: "https://s3.example.jp", storage_class: "GLACIER_IR" },
        max_removed: "50%",
        keep_snapshots: 30,
      }],
    }

    expect(JSON.stringify(inFileOrder(copy))).toBe(JSON.stringify({
      service: { id: "id-1", label: "a service" },
      server: { url: "https://zuke.example.jp" },
      before: [{ command: ["/bin/true"], cwd: "/", env: { A: null }, timeout: "1h" }],
      policies: [{
        name: "daily",
        every: "1d",
        keep_snapshots: 30,
        max_removed: "50%",
        lock_file: "/tmp/daily.lock",
        before: [{ command: ["/bin/dump"], timeout: "5m" }],
        sources: [{ name: "dump", path: "/data/dump", exclude: ["tmp/"] }],
        destination: { name: "object-storage", type: "s3", endpoint: "https://s3.example.jp", bucket: "zuke", prefix: "id-1", region: "ap-northeast-1", storage_class: "GLACIER_IR" },
      }],
    }))
  })

  it("keeps a field that a configuration file does not have, after the ones that it has", () => {
    expect(JSON.stringify(inFileOrder({ zzz: 1, policies: [], aaa: 2, service: { label: "s", extra: true, id: "i" } })))
      .toBe("{\"service\":{\"id\":\"i\",\"label\":\"s\",\"extra\":true},\"policies\":[],\"zzz\":1,\"aaa\":2}")
  })

  it.each([null, "text", 5, [1, 2], { policies: "none", service: 5, before: { command: [] } }, { policies: [null, 5, "x", []] }])("returns a copy of another shape with its values as they are: %j", (copy) => {
    expect(inFileOrder(copy)).toStrictEqual(copy)
  })

  it.each(["__proto__", "constructor", "toString", "hasOwnProperty"])("keeps a field named %s as it is", (name) => {
    const copy: unknown = JSON.parse(`{"${name}":"","service":{"${name}":{"id":1}},"policies":[{"${name}":[]}]}`)

    expect(inFileOrder(copy)).toStrictEqual(copy)
  })

  it("changes the order of the fields only, whatever the copy is", () => {
    fc.assert(fc.property(fc.jsonValue(), (copy) => {
      const parsed: unknown = JSON.parse(JSON.stringify(copy))

      expect(inFileOrder(parsed)).toStrictEqual(parsed)
    }))
  })
})

describe("configCopyText", () => {
  it("writes the copy as a file: two spaces a level, and a line break at the end", () => {
    expect(configCopyText({ server: { url: "u" }, service: { id: "i" } })).toBe("{\n  \"service\": {\n    \"id\": \"i\"\n  },\n  \"server\": {\n    \"url\": \"u\"\n  }\n}\n")
  })
})
