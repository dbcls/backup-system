/**
 * The unit prices of AWS S3, read out of the public price list of AWS. The
 * list is two JSON files per region: the offer `AmazonS3` (storage, retrieval,
 * requests) and the offer `AWSDataTransfer` (data sent to the internet).
 *
 * A price that cannot be identified is an error and never a guess: each lookup
 * must match exactly one product, so that a changed price list is not read as
 * a wrong price.
 *
 * This module does not fetch and reads no database. Only the server loads it:
 * what a screen needs of the storage classes is in `storage-classes.ts`.
 */

import { z } from "zod"

import { type AwsClassPrices, type AwsRegionPrices, type AwsStorageClass, isAwsRegion, type Tier } from "./storage-classes"

export { AWS_STORAGE_CLASSES, type AwsClassPrices, type AwsRegionPrices, type AwsStorageClass, isAwsRegion, isAwsStorageClass, MIN_STORAGE_DAYS, type Tier } from "./storage-classes"

export class PriceListError extends Error {
  override name = "PriceListError"
}

const OFFERS = "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws"

/** The two files of one region. The region is part of the path, so a text that is no region code is refused. */
export function awsOfferUrls(region: string): { s3: string, transfer: string } {
  if (!isAwsRegion(region)) throw new PriceListError(`not an AWS region code: ${JSON.stringify(region)}`)
  return {
    s3: `${OFFERS}/AmazonS3/current/${region}/index.json`,
    transfer: `${OFFERS}/AWSDataTransfer/current/${region}/index.json`,
  }
}

const record = z.record(z.string(), z.unknown())

const offerSchema = z.object({
  offerCode: z.string(),
  publicationDate: z.iso.datetime(),
  products: record,
  terms: z.object({ OnDemand: record }),
})

type Offer = z.infer<typeof offerSchema>

const productSchema = z.object({
  productFamily: z.unknown().optional(),
  attributes: record,
})

type Product = z.infer<typeof productSchema>

const termSchema = z.object({ priceDimensions: record })

const dimensionSchema = z.object({
  beginRange: z.string().regex(/^\d+$/),
  endRange: z.string().regex(/^(?:\d+|Inf)$/),
  unit: z.string(),
  // A price list of another currency has another key, and is refused.
  pricePerUnit: z.strictObject({ USD: z.string().regex(/^\d+(?:\.\d+)?$/) }),
})

function readOffer(value: unknown, offerCode: string): Offer {
  const parsed = offerSchema.safeParse(value)
  if (!parsed.success) throw new PriceListError(`the ${offerCode} offer does not have the form of a price list: ${z.prettifyError(parsed.error)}`)
  if (parsed.data.offerCode !== offerCode) throw new PriceListError(`expected the ${offerCode} offer, got ${JSON.stringify(parsed.data.offerCode)}`)
  return parsed.data
}

/**
 * The steps of the price of the one product that `matches`. A product that
 * does not have the form of a product matches nothing, so it is reported as
 * not found when it is the one that is needed.
 */
function tiersOf(offer: Offer, what: string, unit: string, matches: (product: Product) => boolean): Tier[] {
  const skus = Object.entries(offer.products).flatMap(([sku, value]) => {
    const product = productSchema.safeParse(value)
    return product.success && matches(product.data) ? [sku] : []
  })
  const [sku] = skus
  if (sku === undefined) throw new PriceListError(`no product for ${what}`)
  if (skus.length > 1) throw new PriceListError(`${skus.length} products for ${what}: ${skus.join(", ")}`)

  const terms = record.safeParse(offer.terms.OnDemand[sku])
  const all = terms.success ? Object.values(terms.data) : []
  if (all.length !== 1) throw new PriceListError(`expected one OnDemand term for ${what}, found ${all.length}`)
  const term = termSchema.safeParse(all[0])
  if (!term.success) throw new PriceListError(`no price dimensions for ${what}`)

  const dimensions = Object.values(term.data.priceDimensions).map((value) => {
    const parsed = dimensionSchema.safeParse(value)
    if (!parsed.success) throw new PriceListError(`unreadable price of ${what}: ${z.prettifyError(parsed.error)}`)
    if (parsed.data.unit !== unit) throw new PriceListError(`expected the unit ${unit} for ${what}, found ${JSON.stringify(parsed.data.unit)}`)
    const usd = Number(parsed.data.pricePerUnit.USD)
    if (!Number.isFinite(usd)) throw new PriceListError(`the price of ${what} is not a finite number`)
    return { begin: parsed.data.beginRange, end: parsed.data.endRange, usd }
  })
  // The order of the keys of the file says nothing about the order of the steps.
  dimensions.sort((a, b) => Number(a.begin) - Number(b.begin))

  let next = "0"
  for (const { begin, end } of dimensions) {
    if (begin !== next || (end !== "Inf" && !(Number(end) > Number(begin)))) {
      throw new PriceListError(`the steps of the price of ${what} do not join at ${next}`)
    }
    next = end
  }
  if (next !== "Inf") throw new PriceListError(`the steps of the price of ${what} do not reach Inf`)

  return dimensions.map(({ begin, usd }) => ({ from: Number(begin), usd }))
}

/** The price of the one product that `matches`, for a price that has no steps. */
function priceOf(offer: Offer, what: string, unit: string, matches: (product: Product) => boolean): number {
  const tiers = tiersOf(offer, what, unit, matches)
  const [only] = tiers
  if (only === undefined || tiers.length > 1) throw new PriceListError(`expected one price for ${what}, found ${tiers.length}`)
  return only.usd
}

interface ClassKeys {
  volumeType: string
  /** The part of the `group` and of the `usagetype` that names the class. */
  infix: "" | "SIA-" | "ZIA-" | "GIR-"
}

const CLASS_KEYS: Record<AwsStorageClass, ClassKeys> = {
  STANDARD: { volumeType: "Standard", infix: "" },
  STANDARD_IA: { volumeType: "Standard - Infrequent Access", infix: "SIA-" },
  ONEZONE_IA: { volumeType: "One Zone - Infrequent Access", infix: "ZIA-" },
  GLACIER_IR: { volumeType: "Glacier Instant Retrieval", infix: "GIR-" },
}

function classPrices(s3: Offer, region: string, storageClass: AwsStorageClass): AwsClassPrices {
  const { volumeType, infix } = CLASS_KEYS[storageClass]
  // `productFamily` is missing from some retrieval and request products, so only storage asks for it.
  const inRegion = (product: Product) => product.attributes.regionCode === region

  const requestPrice = (tier: "Tier1" | "Tier2") => {
    // The `group` alone also matches the requests of annotations. The
    // `usagetype` of the general requests has nothing but the prefix of the
    // region before `Requests`, and some regions have no prefix.
    const usagetype = new RegExp(`^(?:[A-Z0-9]+-)?Requests-${infix}${tier}$`)
    return priceOf(s3, `the ${tier} requests of ${storageClass}`, "Requests", (product) =>
      inRegion(product)
      && product.attributes.group === `S3-API-${infix}${tier}`
      && product.attributes.operation === ""
      && typeof product.attributes.usagetype === "string"
      && usagetype.test(product.attributes.usagetype))
  }

  return {
    storage: tiersOf(s3, `the storage of ${storageClass}`, "GB-Mo", (product) =>
      inRegion(product) && product.productFamily === "Storage" && product.attributes.volumeType === volumeType),
    retrievalUsd: storageClass === "STANDARD"
      ? 0
      : priceOf(s3, `the retrieval of ${storageClass}`, "GB", (product) =>
          inRegion(product) && product.attributes.group === `S3-API-${infix}Retrieval`),
    writeUsd: requestPrice("Tier1"),
    readUsd: requestPrice("Tier2"),
  }
}

/**
 * Reads the prices of one region out of the two parsed JSON files. Throws
 * `PriceListError` when anything is not as expected. `publishedAt` is the time
 * of the `AmazonS3` offer.
 */
export function parseAwsOffers(region: string, s3Offer: unknown, transferOffer: unknown): { prices: AwsRegionPrices, publishedAt: Date } {
  const s3 = readOffer(s3Offer, "AmazonS3")
  const transfer = readOffer(transferOffer, "AWSDataTransfer")
  return {
    prices: {
      classes: {
        STANDARD: classPrices(s3, region, "STANDARD"),
        STANDARD_IA: classPrices(s3, region, "STANDARD_IA"),
        ONEZONE_IA: classPrices(s3, region, "ONEZONE_IA"),
        GLACIER_IR: classPrices(s3, region, "GLACIER_IR"),
      },
      transferOut: tiersOf(transfer, `the transfer out of ${region}`, "GB", (product) =>
        product.attributes.transferType === "AWS Outbound"
        && product.attributes.fromRegionCode === region
        && product.attributes.toLocation === "External"),
    },
    publishedAt: new Date(s3.publicationDate),
  }
}

const usd = z.number().min(0)

const storedTiers = z.array(z.strictObject({ from: z.number().min(0), usd }))
  .min(1)
  .refine((tiers) => tiers.every((tier, i) => i === 0 ? tier.from === 0 : tier.from > (tiers[i - 1]?.from ?? Infinity)), "the steps must start at 0 and go up")

const storedClass = z.strictObject({ storage: storedTiers, retrievalUsd: usd, writeUsd: usd, readUsd: usd })

const storedPrices = z.strictObject({
  classes: z.strictObject({
    STANDARD: storedClass,
    STANDARD_IA: storedClass,
    ONEZONE_IA: storedClass,
    GLACIER_IR: storedClass,
  }),
  transferOut: storedTiers,
})

/**
 * Checks a value that was stored as JSON. Returns null when the shape is not
 * `AwsRegionPrices`.
 */
export function readStoredPrices(value: unknown): AwsRegionPrices | null {
  const parsed = storedPrices.safeParse(value)
  return parsed.success ? parsed.data : null
}

/**
 * The prices of ap-northeast-1 in the price list published 2026-12-14 (the
 * offer `AmazonS3`, and the offer `AWSDataTransfer` published 2026-12-16).
 * They are used when no price list was ever fetched.
 */
export const DEFAULT_AWS_PRICES: AwsRegionPrices = {
  classes: {
    STANDARD: {
      storage: [{ from: 0, usd: 0.025 }, { from: 51_200, usd: 0.024 }, { from: 512_000, usd: 0.023 }],
      retrievalUsd: 0,
      writeUsd: 0.0000047,
      readUsd: 0.00000037,
    },
    STANDARD_IA: {
      storage: [{ from: 0, usd: 0.0138 }],
      retrievalUsd: 0.01,
      writeUsd: 0.00001,
      readUsd: 0.000001,
    },
    ONEZONE_IA: {
      storage: [{ from: 0, usd: 0.011 }],
      retrievalUsd: 0.01,
      writeUsd: 0.00001,
      readUsd: 0.000001,
    },
    GLACIER_IR: {
      storage: [{ from: 0, usd: 0.005 }],
      retrievalUsd: 0.03,
      writeUsd: 0.00002,
      readUsd: 0.00001,
    },
  },
  transferOut: [{ from: 0, usd: 0.114 }, { from: 10_240, usd: 0.089 }, { from: 51_200, usd: 0.086 }, { from: 153_600, usd: 0.084 }],
}

export const DEFAULT_AWS_PRICES_PUBLISHED_AT = "2026-12-14T23:07:27Z"
