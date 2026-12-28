import fc from "fast-check"
import { describe, expect, it } from "vitest"

import {
  checkDestinationName,
  DESTINATION_FIELDS,
  type DestinationField,
  type DestinationInput,
  type DestinationPlace,
  type DestinationPrices,
  parseDestinationForm,
  placeOfService,
  isDestinationName,
  TIB,
} from "./names"

type Form = Partial<Record<DestinationField, string>>

const S3: Form = {
  name: "object-storage",
  label: "Object storage",
  type: "s3",
  endpoint: "https://s3.example.jp",
  bucket: "backup",
  prefix: "zuke",
  region: "ap-northeast-1",
  storageClass: "STANDARD",
  capacity: "10",
  priceSource: "aws",
}

const REMOTE: Form = { name: "nas", label: "NAS", type: "remote", host: "backup01", path: "/srv/backup", priceSource: "manual", storagePrice: "100", restorePrice: "0" }

const LOCAL: Form = { name: "disk", label: "Disk", type: "local", path: "/mnt/backup", priceSource: "manual", storagePrice: "0", restorePrice: "0" }

function inputOf(values: Form, fixed: Parameters<typeof parseDestinationForm>[1] = null): DestinationInput {
  const parsed = parseDestinationForm(values, fixed)
  if (!parsed.ok) throw new Error(`refused: ${JSON.stringify(parsed.errors)}`)
  return parsed.input
}

function errorFields(values: Form): string[] {
  const parsed = parseDestinationForm(values, null)
  return parsed.ok ? [] : Object.keys(parsed.errors)
}

describe("checkDestinationName", () => {
  it.each(["a", "A-z_0.9", "-", "__", "_a", "...", "news", "renew", "data", "a.data.b", "x".repeat(64)])("accepts %j", (name) => {
    expect(checkDestinationName(name)).toStrictEqual({ name })
  })

  it("removes the spaces around the name", () => {
    expect(checkDestinationName("  nas \n")).toStrictEqual({ name: "nas" })
    expect(checkDestinationName(` ${"x".repeat(64)} `)).toStrictEqual({ name: "x".repeat(64) })
  })

  it.each(["x".repeat(65), "", "   ", ".", "..", " .. ", "_", " _ ", "new", "NEW", "New", "a.data", "a.DATA", ".data", "a b", "a/b", "a\\b", "a?b", "a#b", "a%2e", "é", "保存先", "ａ", "a\nb", "a\u0000"])("refuses %j", (name) => {
    expect(checkDestinationName(name)).toHaveProperty("error")
  })

  it("never accepts a name that is not safe in an address", () => {
    fc.assert(fc.property(fc.string({ unit: "binary", maxLength: 80 }), (typed) => {
      const checked = checkDestinationName(typed)
      if ("error" in checked) return
      expect(checked.name).toMatch(/^[A-Za-z0-9._-]{1,64}$/)
      expect([".", "..", "_", "new"]).not.toContain(checked.name.toLowerCase())
      expect(checked.name.toLowerCase().endsWith(".data")).toBe(false)
    }))
  })
})

describe("parseDestinationForm", () => {
  it("reads a destination of the type s3 with prices of AWS", () => {
    expect(inputOf(S3)).toStrictEqual({
      name: "object-storage",
      label: "Object storage",
      place: { type: "s3", endpoint: "https://s3.example.jp", bucket: "backup", prefix: "zuke", region: "ap-northeast-1", storageClass: "STANDARD" },
      capacityBytes: 10 * TIB,
      prices: { source: "aws" },
      description: "",
    })
  })

  it("reads a destination of the type remote with typed prices", () => {
    expect(inputOf(REMOTE)).toStrictEqual({
      name: "nas",
      label: "NAS",
      place: { type: "remote", host: "backup01", path: "/srv/backup" },
      capacityBytes: null,
      prices: { source: "manual", storageYenPerTibMonth: 100, restoreYenPerTib: 0 },
      description: "",
    })
  })

  it("reads a destination of the type local", () => {
    expect(inputOf(LOCAL).place).toStrictEqual({ type: "local", path: "/mnt/backup" })
  })

  it("reads an s3 destination with typed prices and no prefix, region and class", () => {
    const input = inputOf({ ...S3, priceSource: "manual", storagePrice: "1.5", restorePrice: "2", prefix: "", region: " ", storageClass: "" })

    expect(input.place).toStrictEqual({ type: "s3", endpoint: "https://s3.example.jp", bucket: "backup", prefix: null, region: null, storageClass: null })
    expect(input.prices).toStrictEqual({ source: "manual", storageYenPerTibMonth: 1.5, restoreYenPerTib: 2 })
  })

  it("refuses an empty form with an error under each field that it needs", () => {
    expect(errorFields({})).toStrictEqual(["name", "label", "type", "priceSource"])
  })

  it.each<[DestinationField, Form, string]>([
    ["name", S3, "a b"],
    ["name", S3, "new"],
    ["label", S3, ""],
    ["label", S3, "  "],
    ["label", S3, "a\nb"],
    ["label", S3, "x".repeat(101)],
    ["type", REMOTE, "ftp"],
    ["type", REMOTE, "S3"],
    ["type", REMOTE, ""],
    ["endpoint", S3, ""],
    ["endpoint", S3, "s3.example.jp"],
    ["endpoint", S3, "ftp://s3.example.jp"],
    ["endpoint", S3, "https://s3.example.jp/path"],
    ["endpoint", S3, "https://s3.example.jp?a=1"],
    ["endpoint", S3, "https://s3.example.jp#a"],
    ["endpoint", S3, "https://user@s3.example.jp"],
    ["endpoint", S3, "https://user:pw@s3.example.jp"],
    ["endpoint", S3, "https://s3.example.jp:65536"],
    ["endpoint", S3, "https://s3.exa mple.jp"],
    ["endpoint", S3, "https://s3.example\t.jp"],
    ["endpoint", S3, `https://${"a".repeat(248)}`],
    ["bucket", S3, ""],
    ["bucket", S3, "a/b"],
    ["bucket", S3, "a b"],
    ["bucket", S3, "a".repeat(256)],
    ["prefix", S3, ".."],
    ["prefix", S3, "a/../b"],
    ["prefix", S3, "a/./b"],
    ["prefix", S3, "a//b"],
    ["prefix", S3, "a b"],
    ["prefix", S3, "a\\b"],
    ["prefix", S3, "a".repeat(256)],
    ["region", S3, "ap-northeast-9x"],
    ["region", S3, "AP-NORTHEAST-1"],
    ["region", S3, ""],
    ["region", S3, "tokyo"],
    ["storageClass", S3, "GLACIER"],
    ["storageClass", S3, "DEEP_ARCHIVE"],
    ["storageClass", S3, ""],
    ["storageClass", S3, "standard"],
    ["bucket", S3, "."],
    ["bucket", S3, ".."],
    ["endpoint", S3, "https://a$(id)"],
    ["endpoint", S3, "https://a;b"],
    ["endpoint", S3, "https://-s3.example.jp"],
    ["endpoint", S3, "https://s3.example.jp/a/.."],
    ["endpoint", S3, "https://s3.example.jp//"],
    ["endpoint", S3, "https://s3.example.jp:123456"],
    ["host", REMOTE, ""],
    ["host", REMOTE, "-oProxyCommand=x"],
    ["host", REMOTE, ".host"],
    ["host", REMOTE, "user@host"],
    ["host", REMOTE, "host:22"],
    ["host", REMOTE, "a".repeat(256)],
    ["path", REMOTE, ""],
    ["path", REMOTE, "/"],
    ["path", REMOTE, "///"],
    ["path", REMOTE, "relative"],
    ["path", REMOTE, "~/backup"],
    ["path", REMOTE, "//a"],
    ["path", REMOTE, "/a/../b"],
    ["path", REMOTE, "/a/./b"],
    ["path", REMOTE, "/a/.."],
    ["path", REMOTE, "/a//b"],
    ["path", REMOTE, "/a\nb"],
    ["path", REMOTE, "/a b"],
    ["path", REMOTE, "/a\"b"],
    ["path", REMOTE, "/a$(id)"],
    ["path", REMOTE, "/a`id`"],
    ["path", REMOTE, "/a;b"],
    ["path", REMOTE, "/日本"],
    ["path", LOCAL, "/"],
    ["path", LOCAL, "relative"],
    ["path", LOCAL, `/${"a".repeat(1024)}`],
    ["capacity", S3, "0"],
    ["capacity", S3, "0.0"],
    ["capacity", S3, "8000.1"],
    ["capacity", S3, "1.23456"],
    ["capacity", S3, "0.00001"],
    ["storagePrice", REMOTE, "0.00001"],
    ["restorePrice", REMOTE, "300.12345"],
    ["capacity", S3, "1e3"],
    ["capacity", S3, "-1"],
    ["capacity", S3, "abc"],
    ["capacity", S3, "1,000"],
    ["capacity", S3, "Infinity"],
    ["capacity", S3, ".5"],
    ["capacity", S3, "5."],
    ["priceSource", S3, ""],
    ["priceSource", S3, "AWS"],
    ["priceSource", REMOTE, "aws"],
    ["priceSource", LOCAL, "aws"],
    ["storagePrice", REMOTE, ""],
    ["storagePrice", REMOTE, "-1"],
    ["storagePrice", REMOTE, "abc"],
    ["storagePrice", REMOTE, "1e3"],
    ["storagePrice", REMOTE, "1000000001"],
    ["restorePrice", REMOTE, ""],
    ["restorePrice", REMOTE, "-0.5"],
    ["restorePrice", REMOTE, "NaN"],
    ["restorePrice", REMOTE, "9".repeat(400)],
    ["description", S3, "a".repeat(4001)],
    ["description", S3, "a\u0000b"],
    ["description", S3, "a\u001bb"],
  ])("refuses a wrong %s under its own name (case %#)", (field, form, value) => {
    const parsed = parseDestinationForm({ ...form, [field]: value }, null)

    expect({ value, ok: parsed.ok, fields: parsed.ok ? [] : Object.keys(parsed.errors) }).toStrictEqual({ value, ok: false, fields: [field] })
  })

  it.each([
    ["https://s3.example.jp/", "https://s3.example.jp"],
    ["  https://s3.example.jp  ", "https://s3.example.jp"],
    ["http://minio:9000", "http://minio:9000"],
    ["https://s3.example.jp:443", "https://s3.example.jp"],
    ["HTTPS://S3.Example.JP", "https://s3.example.jp"],
  ])("stores the endpoint %j as the origin %s", (typed, origin) => {
    expect(inputOf({ ...S3, endpoint: typed }).place).toHaveProperty("endpoint", origin)
  })

  it.each([
    ["/zuke/", "zuke"],
    ["///a/b///", "a/b"],
    ["/", null],
    ["", null],
  ])("stores the prefix %j as %j", (typed, prefix) => {
    expect(inputOf({ ...S3, prefix: typed }).place).toHaveProperty("prefix", prefix)
  })

  it.each([
    ["/srv/backup/", "/srv/backup"],
    ["/srv///", "/srv"],
    [" /srv ", "/srv"],
    [`/${"a".repeat(1023)}`, `/${"a".repeat(1023)}`],
  ])("stores the path %j as %j", (typed, path) => {
    expect(inputOf({ ...LOCAL, path: typed }).place).toHaveProperty("path", path)
  })

  it.each([
    ["", null],
    ["  ", null],
    ["0.5", 0.5 * TIB],
    ["8000", 8000 * TIB],
    [" 1 ", TIB],
  ])("reads the capacity %j TiB as %j bytes", (typed, bytes) => {
    expect(inputOf({ ...S3, capacity: typed }).capacityBytes).toBe(bytes)
  })

  it("does not store a capacity of 0 bytes", () => {
    const parsed = parseDestinationForm({ ...S3, capacity: "0.0000000000001" }, null)

    if (parsed.ok) expect(parsed.input.capacityBytes).toBeGreaterThan(0)
    else expect(parsed.errors).toHaveProperty("capacity")
  })

  it("accepts typed prices of 0 and of the largest price", () => {
    expect(inputOf({ ...REMOTE, storagePrice: "0", restorePrice: "1000000000" }).prices).toStrictEqual({ source: "manual", storageYenPerTibMonth: 0, restoreYenPerTib: 1_000_000_000 })
  })

  it.each([
    ["a\r\nb\rc\n", "a\nb\nc"],
    ["a \n\n  ", "a"],
    ["  indented\tand a tab", "  indented\tand a tab"],
    ["a".repeat(4000), "a".repeat(4000)],
    [`${"a".repeat(4000)}\r\n`, "a".repeat(4000)],
    [`${"a\r\n".repeat(1999)}aa`, `${"a\n".repeat(1999)}aa`],
  ])("stores the description %# as it is read", (typed, description) => {
    expect(inputOf({ ...S3, description: typed }).description).toBe(description)
  })

  it("does not read the name and the type of the form for a destination that exists", () => {
    const form: Form = { ...S3, name: "bad name", type: "local", host: "backup01", path: "/srv/backup", priceSource: "manual", storagePrice: "1", restorePrice: "1" }

    const input = inputOf(form, { name: "nas", type: "remote" })

    expect(input.name).toBe("nas")
    expect(input.place).toStrictEqual({ type: "remote", host: "backup01", path: "/srv/backup" })
  })

  it("reads only the fields of the fixed type", () => {
    const parsed = parseDestinationForm({ ...LOCAL, type: "local" }, { name: "disk", type: "s3" })

    expect(parsed.ok ? [] : Object.keys(parsed.errors)).toStrictEqual(["endpoint", "bucket"])
  })

  it("drops the fields of another type, even wrong ones", () => {
    const input = inputOf({ ...REMOTE, endpoint: "not a url", bucket: "a b", prefix: "..", region: "?", storageClass: "?" })

    expect(input.place).toStrictEqual({ type: "remote", host: "backup01", path: "/srv/backup" })
  })

  it("drops the typed prices when the prices are from AWS", () => {
    expect(inputOf({ ...S3, storagePrice: "abc", restorePrice: "-1" }).prices).toStrictEqual({ source: "aws" })
  })

  it("reads back every valid destination that a form sends", () => {
    fc.assert(fc.property(destinationInput, (input) => {
      expect(parseDestinationForm(formOf(input), null)).toStrictEqual({ ok: true, input })
    }), { numRuns: 500 })
  })

  it("never throws, whatever the form sends", () => {
    const values = fc.record(Object.fromEntries(DESTINATION_FIELDS.map((field) => [field, fc.oneof(fc.string(), fc.constantFrom(S3[field] ?? "", REMOTE[field] ?? "", "manual", "local"))])), { requiredKeys: [] })
    fc.assert(fc.property(values, (form) => {
      expect(typeof parseDestinationForm(form, null).ok).toBe("boolean")
    }))
  })
})

const NAME_CHARS = /^[A-Za-z0-9._-]{1,64}$/

const name = fc.stringMatching(NAME_CHARS)
  .filter((one) => ![".", "..", "_", "new"].includes(one.toLowerCase()) && !one.toLowerCase().endsWith(".data"))

const label = fc.string({ unit: "grapheme", minLength: 1, maxLength: 100 })
  // eslint-disable-next-line no-control-regex
  .filter((one) => one === one.trim() && one !== "" && one.length <= 100 && !/[\u0000-\u001f\u007f]/.test(one))

const description = fc.array(fc.oneof(fc.string({ unit: "grapheme", maxLength: 40 }), fc.constantFrom("\n", "\t", " ")), { maxLength: 20 })
  .map((parts) => parts.join("").trimEnd())
  // eslint-disable-next-line no-control-regex
  .filter((one) => one.length <= 4000 && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(one))

const hostLabel = fc.stringMatching(/^[a-z][a-z0-9]{0,10}$/)

const endpoint = fc.record({
  scheme: fc.constantFrom("https", "http"),
  labels: fc.array(hostLabel, { minLength: 1, maxLength: 4 }),
  port: fc.option(fc.integer({ min: 1024, max: 65_535 })),
}).map(({ scheme, labels, port }) => `${scheme}://${labels.join(".")}${port === null ? "" : `:${port}`}`)

const part = fc.stringMatching(NAME_CHARS).filter((one) => one !== "." && one !== "..")

const prefix = fc.option(fc.array(part, { minLength: 1, maxLength: 3 }).map((parts) => parts.join("/")))

const path = fc.array(fc.stringMatching(/^[A-Za-z0-9._-]{1,30}$/).filter((one) => one !== "." && one !== ".."), { minLength: 1, maxLength: 5 })
  .map((parts) => `/${parts.join("/")}`)
  .filter((one) => one === one.trim())

/** A record with the usual prototype, so that a strict comparison is fair. */
const record = <T>(model: { [K in keyof T]: fc.Arbitrary<T[K]> }) => fc.record<T>(model, { noNullPrototype: true }) as unknown as fc.Arbitrary<T>

const price = fc.integer({ min: 0, max: 100_000_000_000 }).map((hundredths) => hundredths / 100)

const manual: fc.Arbitrary<DestinationPrices> = record<Extract<DestinationPrices, { source: "manual" }>>({ source: fc.constant("manual"), storageYenPerTibMonth: price, restoreYenPerTib: price })

type S3Place = Extract<DestinationPlace, { type: "s3" }>

const s3Place = (region: fc.Arbitrary<string | null>, storageClass: fc.Arbitrary<string | null>): fc.Arbitrary<DestinationPlace> =>
  record<S3Place>({ type: fc.constant("s3"), endpoint, bucket: part, prefix, region, storageClass })

const anyS3 = s3Place(fc.option(fc.stringMatching(/^[a-z0-9-]{1,64}$/)), fc.option(fc.stringMatching(/^[A-Z0-9_]{1,64}$/)))

const awsS3 = s3Place(
  fc.constantFrom("ap-northeast-1", "us-east-1", "us-gov-west-1", "eu-central-2"),
  fc.constantFrom("STANDARD", "STANDARD_IA", "ONEZONE_IA", "GLACIER_IR"),
)

const otherPlace: fc.Arbitrary<DestinationPlace> = fc.oneof(
  record<Extract<DestinationPlace, { type: "remote" }>>({ type: fc.constant("remote"), host: fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/), path }),
  record<Extract<DestinationPlace, { type: "local" }>>({ type: fc.constant("local"), path }),
)

interface PlaceAndPrices {
  place: DestinationPlace
  prices: DestinationPrices
}

const placeAndPrices = fc.oneof(
  record<PlaceAndPrices>({ place: fc.oneof(anyS3, otherPlace), prices: manual }),
  record<PlaceAndPrices>({ place: awsS3, prices: fc.constant<DestinationPrices>({ source: "aws" }) }),
)

const destinationInput: fc.Arbitrary<DestinationInput> = fc.tuple(
  name,
  label,
  placeAndPrices,
  fc.option(fc.integer({ min: 1, max: 8000 }).map((tib) => tib * TIB)),
  description,
).map(([nameOf, labelOf, { place, prices }, capacityBytes, descriptionOf]) => ({ name: nameOf, label: labelOf, place, capacityBytes, prices, description: descriptionOf }))

/** The values that a form sends for a destination. */
function formOf(input: DestinationInput): Form {
  const fields = Object.fromEntries(Object.entries(input.place).map(([key, value]) => [key, value ?? ""])) as Form
  const prices: Form = input.prices.source === "aws"
    ? { priceSource: "aws" }
    : { priceSource: "manual", storagePrice: String(input.prices.storageYenPerTibMonth), restorePrice: String(input.prices.restoreYenPerTib) }
  return {
    name: input.name,
    label: input.label,
    ...fields,
    ...prices,
    capacity: input.capacityBytes === null ? "" : String(input.capacityBytes / TIB),
    description: input.description,
  }
}

describe("isDestinationName", () => {
  it.each(["a", "_", ".", "new", "x".repeat(64)])("takes %j as a text that can be looked up", (text) => {
    expect(isDestinationName(text)).toBe(true)
  })

  it.each(["", "x".repeat(65), "a b", "a/b", "a\u0000", "\u0000", "%00", "保存先", "a\n"])("takes %j as the name of nothing", (text) => {
    expect(isDestinationName(text)).toBe(false)
  })
})

describe("the numbers of the form", () => {
  it.each(["1.2346", "0.0001", "7999.9999", "8000"])("reads the capacity %s, and reads back the same bytes from what the form then shows", (typed) => {
    const bytes = inputOf({ ...S3, capacity: typed }).capacityBytes ?? 0
    // What the form of a destination that exists starts with.
    const shown = String(Number((bytes / TIB).toFixed(4)))

    expect(shown).toBe(String(Number(typed)))
    expect(inputOf({ ...S3, capacity: shown }).capacityBytes).toBe(bytes)
  })

  it("reads back every capacity that the form takes", () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 8000 * 10_000 }), (tenThousandths) => {
      const typed = String(tenThousandths / 10_000)
      const bytes = inputOf({ ...S3, capacity: typed }).capacityBytes ?? 0

      expect(String(Number((bytes / TIB).toFixed(4)))).toBe(typed)
    }))
  })

  it("writes every price that the form takes back as a text that the form takes", () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 1_000_000_000 * 10_000 }), (tenThousandths) => {
      const typed = String(tenThousandths / 10_000)
      const prices = inputOf({ ...REMOTE, storagePrice: typed, restorePrice: typed }).prices

      expect(prices).toStrictEqual({ source: "manual", storageYenPerTibMonth: Number(typed), restoreYenPerTib: Number(typed) })
      expect(String(Number(typed))).toMatch(/^[0-9]+(?:\.[0-9]{1,4})?$/)
    }))
  })
})

describe("placeOfService", () => {
  const s3 = { type: "s3", endpoint: "https://s3.example.jp", bucket: "b", region: null, storageClass: null } as const

  it.each<[DestinationPlace, string]>([
    [{ ...s3, prefix: null }, "s3://b/id-1/"],
    [{ ...s3, prefix: "a/b" }, "s3://b/a/b/id-1/"],
    [{ type: "remote", host: "backup01", path: "/srv/backup" }, "backup01:/srv/backup/id-1/"],
    [{ type: "local", path: "/mnt/backup" }, "/mnt/backup/id-1/"],
  ])("puts the id of the service under the place (%#)", (place, text) => {
    expect(placeOfService(place, "id-1")).toBe(text)
  })
})
