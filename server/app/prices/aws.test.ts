import { readFileSync } from "node:fs"

import fc from "fast-check"
import { describe, expect, it } from "vitest"

import {
  AWS_STORAGE_CLASSES,
  awsOfferUrls,
  DEFAULT_AWS_PRICES,
  DEFAULT_AWS_PRICES_PUBLISHED_AT,
  isAwsRegion,
  isAwsStorageClass,
  parseAwsOffers,
  PriceListError,
  readStoredPrices,
} from "./aws"

interface Dimension {
  beginRange: string
  endRange: string
  unit: string
  pricePerUnit: Record<string, unknown>
}

interface Offer {
  offerCode: string
  publicationDate: string
  products: Record<string, { sku: string, productFamily?: string, attributes: Record<string, string> }>
  terms: { OnDemand: Record<string, Record<string, { priceDimensions: Record<string, Dimension> }>> }
}

function load(name: string): Offer {
  return JSON.parse(readFileSync(new URL(`./testdata/${name}.json`, import.meta.url), "utf8")) as Offer
}

const TOKYO = "ap-northeast-1"
const FILES = { s3: load(`s3-${TOKYO}`), transfer: load(`transfer-${TOKYO}`) }

type Which = keyof typeof FILES

function offers() {
  return structuredClone(FILES)
}

function parse(files = offers(), region = TOKYO) {
  return parseAwsOffers(region, files.s3, files.transfer)
}

/** The sku of the one product of the fixture with the `usagetype`. */
function skuOf(offer: Offer, usagetype: string): string {
  const found = Object.keys(offer.products).filter((sku) => offer.products[sku]?.attributes.usagetype === usagetype)
  if (found.length !== 1) throw new Error(`${found.length} products of ${usagetype}`)
  return found[0] ?? ""
}

/** The products that the parser reads. */
const RELEVANT: [Which, string][] = [
  ...["", "SIA-", "ZIA-", "GIR-"].flatMap((infix): [Which, string][] => [
    ["s3", `APN1-TimedStorage-${infix}ByteHrs`],
    ["s3", `APN1-Requests-${infix}Tier1`],
    ["s3", `APN1-Requests-${infix}Tier2`],
  ]),
  ["s3", "APN1-Retrieval-SIA"],
  ["s3", "APN1-Retrieval-ZIA"],
  ["s3", "APN1-Retrieval-GIR"],
  ["transfer", "APN1-DataTransfer-Out-Bytes"],
]

function termOf(files: ReturnType<typeof offers>, which: Which, usagetype: string) {
  const terms = files[which].terms.OnDemand[skuOf(files[which], usagetype)] ?? {}
  const term = Object.values(terms)[0]
  if (term === undefined) throw new Error(`no term of ${usagetype}`)
  return { terms, term }
}

/** The price dimensions of a product, in the order of the steps. */
function stepsOf(files: ReturnType<typeof offers>, which: Which, usagetype: string): Dimension[] {
  return Object.values(termOf(files, which, usagetype).term.priceDimensions)
    .sort((a, b) => Number(a.beginRange) - Number(b.beginRange))
}

function step(files: ReturnType<typeof offers>, which: Which, usagetype: string, index = 0): Dimension {
  const found = stepsOf(files, which, usagetype)[index]
  if (found === undefined) throw new Error(`no step ${index} of ${usagetype}`)
  return found
}

describe("parseAwsOffers", () => {
  it("reads the prices of Tokyo", () => {
    const { prices, publishedAt } = parse()

    expect(prices).toEqual(DEFAULT_AWS_PRICES)
    expect(publishedAt).toEqual(new Date(DEFAULT_AWS_PRICES_PUBLISHED_AT))
  })

  it("reads the prices of a region that has no prefix in its usagetype", () => {
    const { prices } = parseAwsOffers("us-east-1", load("s3-us-east-1"), load("transfer-us-east-1"))

    expect(prices.classes.STANDARD).toEqual({
      storage: [{ from: 0, usd: 0.023 }, { from: 51_200, usd: 0.022 }, { from: 512_000, usd: 0.021 }],
      retrievalUsd: 0,
      writeUsd: 0.000005,
      readUsd: 0.0000004,
    })
    expect(prices.classes.STANDARD_IA.storage).toEqual([{ from: 0, usd: 0.0125 }])
    expect(prices.classes.ONEZONE_IA.storage).toEqual([{ from: 0, usd: 0.01 }])
    expect(prices.classes.GLACIER_IR).toEqual({ storage: [{ from: 0, usd: 0.004 }], retrievalUsd: 0.03, writeUsd: 0.00002, readUsd: 0.00001 })
    expect(prices.transferOut).toEqual([{ from: 0, usd: 0.09 }, { from: 10_240, usd: 0.085 }, { from: 51_200, usd: 0.07 }, { from: 153_600, usd: 0.05 }])
  })

  it("reads the steps by their ranges and not by the order of the file", () => {
    const files = offers()
    const { term } = termOf(files, "transfer", "APN1-DataTransfer-Out-Bytes")
    term.priceDimensions = Object.fromEntries(Object.entries(term.priceDimensions).reverse())

    expect(parse(files).prices).toEqual(DEFAULT_AWS_PRICES)
  })

  it("has in the fixtures the products that look like the ones it reads", () => {
    const usagetypes = Object.values(FILES.s3.products).map((product) => product.attributes.usagetype)

    expect(usagetypes).toEqual(expect.arrayContaining([
      "APN1-Requests-Annotation-Tier1",
      "APN1-Tables-Requests-Tier1",
      "APN1-TimedStorage-INT-FA-ByteHrs",
      "APN1-TimedStorage-GlacierStaging",
    ]))
    expect(Object.values(FILES.s3.products).some((product) => product.productFamily === "Data Transfer")).toBe(true)
    expect(Object.values(FILES.transfer.products).length).toBeGreaterThan(5)
  })

  it.each(RELEVANT)("fails when the %s offer has no %s", (which, usagetype) => {
    const files = offers()
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
    delete files[which].products[skuOf(files[which], usagetype)]

    expect(() => parse(files)).toThrow(PriceListError)
  })

  it.each(RELEVANT)("fails when the %s offer has two of %s", (which, usagetype) => {
    const files = offers()
    const sku = skuOf(files[which], usagetype)
    const product = files[which].products[sku]
    if (product !== undefined) files[which].products.COPY = product

    expect(() => parse(files)).toThrow(PriceListError)
  })

  const CHANGES: [string, (files: ReturnType<typeof offers>, which: Which, usagetype: string) => void][] = [
    ["has no term", (files, which, usagetype) => {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete files[which].terms.OnDemand[skuOf(files[which], usagetype)]
    }],
    ["has two terms", (files, which, usagetype) => {
      const { terms, term } = termOf(files, which, usagetype)
      terms.SECOND = term
    }],
    ["has no price dimension", (files, which, usagetype) => {
      termOf(files, which, usagetype).term.priceDimensions = {}
    }],
    ["has another unit", (files, which, usagetype) => {
      step(files, which, usagetype).unit = "TB"
    }],
    ["has another currency", (files, which, usagetype) => {
      step(files, which, usagetype).pricePerUnit = { CNY: "0.1" }
    }],
    ["has a second currency", (files, which, usagetype) => {
      step(files, which, usagetype).pricePerUnit.CNY = "0.1"
    }],
    ["does not start at 0", (files, which, usagetype) => {
      step(files, which, usagetype).beginRange = "1"
    }],
    ["does not reach Inf", (files, which, usagetype) => {
      const last = stepsOf(files, which, usagetype).at(-1)
      if (last !== undefined) last.endRange = "999999999"
    }],
    ...["-1", "NaN", "", "1e3", "Infinity", "9".repeat(400)].map((price): typeof CHANGES[number] => [
      `has the price ${price.slice(0, 10)}`,
      (files, which, usagetype) => {
        step(files, which, usagetype).pricePerUnit = { USD: price }
      },
    ]),
    ["has a number as its price", (files, which, usagetype) => {
      step(files, which, usagetype).pricePerUnit = { USD: 0.1 }
    }],
  ]

  it.each(CHANGES)("fails when a price it reads %s", (_, change) => {
    fc.assert(fc.property(fc.constantFrom(...RELEVANT), ([which, usagetype]) => {
      const files = offers()
      change(files, which, usagetype)

      expect(() => parse(files)).toThrow(PriceListError)
    }))
  })

  it.each([
    ["a gap", "10241"],
    ["an overlap", "10239"],
  ])("fails for %s between two steps", (_, begin) => {
    const files = offers()
    step(files, "transfer", "APN1-DataTransfer-Out-Bytes", 1).beginRange = begin

    expect(() => parse(files)).toThrow(PriceListError)
  })

  it("fails for a step that is empty", () => {
    const files = offers()
    step(files, "transfer", "APN1-DataTransfer-Out-Bytes", 0).endRange = "0"
    step(files, "transfer", "APN1-DataTransfer-Out-Bytes", 1).beginRange = "0"

    expect(() => parse(files)).toThrow(PriceListError)
  })

  it("fails for a price of one value that has two steps", () => {
    const files = offers()
    const { term } = termOf(files, "s3", "APN1-Retrieval-GIR")
    const first = step(files, "s3", "APN1-Retrieval-GIR")
    term.priceDimensions.SECOND = { ...first, beginRange: "100", endRange: "Inf" }
    first.endRange = "100"

    expect(() => parse(files)).toThrow(PriceListError)
  })

  it.each(["us-east-1", "ap-northeast-3", ""])("fails for the files of Tokyo read as %j", (region) => {
    expect(() => parse(offers(), region)).toThrow(PriceListError)
  })

  it("fails for the two files in each other's place", () => {
    expect(() => parseAwsOffers(TOKYO, FILES.transfer, FILES.s3)).toThrow(PriceListError)
  })

  it("fails for a publication date that is no time", () => {
    const files = offers()
    files.s3.publicationDate = "yesterday"

    expect(() => parse(files)).toThrow(PriceListError)
  })

  it.each([null, undefined, "", "<html>", 1, [], {}, { products: "none" }])("fails for %j in place of an offer", (value) => {
    expect(() => parseAwsOffers(TOKYO, value, FILES.transfer)).toThrow(PriceListError)
    expect(() => parseAwsOffers(TOKYO, FILES.s3, value)).toThrow(PriceListError)
  })

  it("names what it did not find", () => {
    const files = offers()
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
    delete files.s3.products[skuOf(files.s3, "APN1-Retrieval-GIR")]

    expect(() => parse(files)).toThrow("no product for the retrieval of GLACIER_IR")
  })
})

describe("readStoredPrices", () => {
  const stored = () => JSON.parse(JSON.stringify(DEFAULT_AWS_PRICES)) as typeof DEFAULT_AWS_PRICES

  it("reads back what was stored as JSON", () => {
    const price = fc.double({ min: 0, max: 1000, noNaN: true }).map((value) => value + 0)
    const tiers = fc.uniqueArray(fc.integer({ min: 1, max: 1_000_000 }), { maxLength: 4 }).chain((borders) => {
      const froms = [0, ...borders.sort((a, b) => a - b)]
      return fc.tuple(...froms.map((from) => price.map((usd) => ({ from, usd }))))
    })
    const prices = fc.record({ storage: tiers, retrievalUsd: price, writeUsd: price, readUsd: price })
    const region = fc.record({
      classes: fc.record({ STANDARD: prices, STANDARD_IA: prices, ONEZONE_IA: prices, GLACIER_IR: prices }),
      transferOut: tiers,
    })

    fc.assert(fc.property(region, (value) => {
      expect(readStoredPrices(JSON.parse(JSON.stringify(value)))).toEqual(value)
    }))
  })

  it.each<[string, (value: ReturnType<typeof stored>) => unknown]>([
    ["no class", (value) => ({ transferOut: value.transferOut })],
    ["a class missing", (value) => ({ ...value, classes: { ...value.classes, GLACIER_IR: undefined } })],
    ["an unknown class", (value) => ({ ...value, classes: { ...value.classes, DEEP_ARCHIVE: value.classes.STANDARD } })],
    ["an unknown field", (value) => ({ ...value, more: 1 })],
    ["no transfer out", (value) => ({ classes: value.classes })],
    ["no step", (value) => ({ ...value, transferOut: [] })],
    ["a first step above 0", (value) => ({ ...value, transferOut: [{ from: 1, usd: 1 }] })],
    ["steps out of order", (value) => ({ ...value, transferOut: [...value.transferOut].reverse() })],
    ["two steps with one start", (value) => ({ ...value, transferOut: [{ from: 0, usd: 1 }, { from: 0, usd: 2 }] })],
    ["a negative price", (value) => ({ ...value, transferOut: [{ from: 0, usd: -1 }] })],
    ["a price of NaN", (value) => ({ ...value, transferOut: [{ from: 0, usd: NaN }] })],
    ["a price as a text", (value) => ({ ...value, classes: { ...value.classes, STANDARD: { ...value.classes.STANDARD, readUsd: "0.1" } } })],
    ["a price of null", (value) => ({ ...value, classes: { ...value.classes, STANDARD: { ...value.classes.STANDARD, writeUsd: null } } })],
    ["null", () => null],
    ["a text", (value) => JSON.stringify(value)],
    ["an array", (value) => [value]],
  ])("returns null for %s", (_, change) => {
    expect(readStoredPrices(change(stored()))).toBeNull()
  })
})

describe("isAwsRegion", () => {
  it.each(["ap-northeast-1", "us-east-1", "eu-west-1", "us-gov-west-1", "ap-southeast-7", "cn-north-1", "me-central-1", "il-central-1", "us-isob-east-1", "eusc-de-east-1"])("takes %s", (region) => {
    expect(isAwsRegion(region)).toBe(true)
  })

  it.each(["", "tokyo", "ap-northeast", "AP-NORTHEAST-1", " us-east-1", "us-east-1 ", "us-east-1\n", "us-east-1/..", "../us-east-1", "us-east-1-bos-1", "us-east-1?x=1"])("refuses %j", (text) => {
    expect(isAwsRegion(text)).toBe(false)
  })
})

describe("awsOfferUrls", () => {
  it("names the two files of a region", () => {
    expect(awsOfferUrls(TOKYO)).toEqual({
      s3: "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonS3/current/ap-northeast-1/index.json",
      transfer: "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSDataTransfer/current/ap-northeast-1/index.json",
    })
  })

  it("refuses a text that would change the path", () => {
    expect(() => awsOfferUrls("../../x")).toThrow(PriceListError)
  })
})

describe("isAwsStorageClass", () => {
  it("takes the classes that have prices and no other text", () => {
    expect(AWS_STORAGE_CLASSES.every(isAwsStorageClass)).toBe(true)
    expect(["", "standard", "DEEP_ARCHIVE", "toString"].some(isAwsStorageClass)).toBe(false)
  })
})
