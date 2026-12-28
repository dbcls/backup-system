import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { AWS_STORAGE_CLASSES, DEFAULT_AWS_PRICES } from "~/prices/aws"

import type { DestinationPlace } from "./names"
import { awsClassOf, awsPriceTable, unitPrices } from "./prices"

const GIB = 1024 ** 3
const TIB = 1024 ** 4

function s3(storageClass: string | null): DestinationPlace {
  return { type: "s3", endpoint: "https://s3.ap-northeast-1.amazonaws.com", bucket: "b", prefix: null, region: "ap-northeast-1", storageClass }
}

const aws = (storageClass: string | null) => ({ place: s3(storageClass), prices: { source: "aws" as const } })

describe("unitPrices", () => {
  const typed = { source: "manual" as const, storageYenPerTibMonth: 123.45, restoreYenPerTib: 0 }

  it("passes typed prices through, whatever the rate, the usage and the price list are", () => {
    for (const list of [undefined, DEFAULT_AWS_PRICES]) {
      expect(unitPrices({ place: s3("STANDARD"), prices: typed }, 900 * TIB, 999, list)).toStrictEqual({ storageYenPerTibMonth: 123.45, restoreYenPerTib: 0, usd: null })
    }
  })

  it.each([
    ["nothing", 0, 0.025],
    ["one byte under 50 TiB", 50 * TIB - 1, 0.025],
    ["just under 50 TiB", 51_199 * GIB, 0.025],
    ["exactly 50 TiB", 50 * TIB, 0.024],
    ["one byte under 500 TiB", 500 * TIB - 1, 0.024],
    ["exactly 500 TiB", 500 * TIB, 0.023],
    ["above 500 TiB", 5000 * TIB, 0.023],
  ])("takes the step of storage that %s is in", (_, usage, usd) => {
    const prices = unitPrices(aws("STANDARD"), usage, 150, DEFAULT_AWS_PRICES)

    expect(prices?.usd?.storagePerGibMonth).toBe(usd)
    expect(prices?.storageYenPerTibMonth).toBeCloseTo(usd * 1024 * 150, 8)
  })

  it.each([
    ["STANDARD", 0.114],
    ["STANDARD_IA", 0.124],
    ["ONEZONE_IA", 0.124],
    ["GLACIER_IR", 0.144],
  ])("adds the retrieval of %s and the first step of the transfer out, whatever the usage is", (storageClass, usd) => {
    for (const usage of [0, 20 * TIB, 1000 * TIB]) {
      const prices = unitPrices(aws(storageClass), usage, 150, DEFAULT_AWS_PRICES)

      expect(prices?.usd?.restorePerGib).toBeCloseTo(usd, 12)
      expect(prices?.restoreYenPerTib).toBeCloseTo(usd * 1024 * 150, 6)
    }
  })

  it.each([null, "", "GLACIER", "standard"])("gives nothing for prices of AWS with the class %j", (storageClass) => {
    expect(unitPrices(aws(storageClass), 0, 150, DEFAULT_AWS_PRICES)).toBeNull()
  })

  it("gives nothing for prices of AWS at a destination that is not s3", () => {
    const place: DestinationPlace = { type: "remote", host: "h", path: "/p" }

    expect(unitPrices({ place, prices: { source: "aws" } }, 0, 150, DEFAULT_AWS_PRICES)).toBeNull()
  })

  it("gives nothing for prices of AWS with no price list", () => {
    expect(unitPrices(aws("STANDARD"), 0, 150, undefined)).toBeNull()
  })
})

describe("awsClassOf", () => {
  it.each(AWS_STORAGE_CLASSES)("is %s for an s3 destination of that class", (storageClass) => {
    expect(awsClassOf(s3(storageClass))).toBe(storageClass)
  })

  it.each<DestinationPlace>([s3(null), s3("DEEP_ARCHIVE"), s3(""), { type: "local", path: "/p" }, { type: "remote", host: "h", path: "/p" }])("is nothing for another place (%#)", (place) => {
    expect(awsClassOf(place)).toBeNull()
  })
})

describe("awsPriceTable", () => {
  it("lists the steps in bytes, and the last one has no end", () => {
    const table = awsPriceTable(DEFAULT_AWS_PRICES, "STANDARD", 150)

    expect(table.storage.map((step) => [step.fromBytes, step.toBytes, step.usdPerGib])).toStrictEqual([
      [0, 51_200 * GIB, 0.025],
      [51_200 * GIB, 512_000 * GIB, 0.024],
      [512_000 * GIB, null, 0.023],
    ])
    expect(table.transferOut.map((step) => [step.fromBytes, step.toBytes])).toStrictEqual([
      [0, 10_240 * GIB],
      [10_240 * GIB, 51_200 * GIB],
      [51_200 * GIB, 153_600 * GIB],
      [153_600 * GIB, null],
    ])
  })

  it("gives the prices of requests for 1,000 requests", () => {
    const table = awsPriceTable(DEFAULT_AWS_PRICES, "STANDARD", 150)

    expect(table.write.usdPer1000).toBeCloseTo(0.0047, 12)
    expect(table.write.yenPer1000).toBeCloseTo(0.705, 12)
    expect(table.read.usdPer1000).toBeCloseTo(0.00037, 12)
    expect(table.read.yenPer1000).toBeCloseTo(0.0555, 12)
  })

  it.each([
    ["STANDARD", 0],
    ["STANDARD_IA", 30],
    ["ONEZONE_IA", 30],
    ["GLACIER_IR", 90],
  ] as const)("says that %s is charged for %d days at least", (storageClass, days) => {
    expect(awsPriceTable(DEFAULT_AWS_PRICES, storageClass, 150).minStorageDays).toBe(days)
  })

  it("converts every price with the rate that it is given", () => {
    fc.assert(fc.property(fc.double({ min: 50, max: 300, noNaN: true }), fc.constantFrom(...AWS_STORAGE_CLASSES), (rate, storageClass) => {
      const table = awsPriceTable(DEFAULT_AWS_PRICES, storageClass, rate)

      for (const step of [...table.storage, ...table.transferOut, table.retrieval]) {
        expect(step.yenPerTib).toBeCloseTo(step.usdPerGib * 1024 * rate, 6)
      }
      for (const request of [table.write, table.read]) expect(request.yenPer1000).toBeCloseTo(request.usdPer1000 * rate, 9)
    }))
  })
})
