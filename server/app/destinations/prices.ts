/**
 * The prices of a destination as the screens show them: in yen, for one TiB.
 *
 * A destination has its prices in one of two ways. An administrator typed
 * them, in yen. Or they are worked out here from the price list of AWS, which
 * is in US dollars for one GiB, and the dollar-yen rate.
 *
 * The functions are pure. What they are given is read by
 * `prices/store.server.ts`.
 */

import { type AwsRegionPrices, type AwsStorageClass, isAwsStorageClass, MIN_STORAGE_DAYS, type Tier } from "~/prices/storage-classes"
import { tierAt } from "~/prices/cost"

import type { DestinationPlace, DestinationPrices } from "./names"

const GIB = 1024 ** 3
const GIB_PER_TIB = 1024

export interface UnitPrices {
  /** Yen for keeping one TiB for a month. */
  storageYenPerTibMonth: number
  /** Yen for taking one TiB out. */
  restoreYenPerTib: number
  /** The prices in US dollars for one GiB that the two were worked out from. Null for prices that were typed. */
  usd: { storagePerGibMonth: number, restorePerGib: number } | null
}

/** The storage class of a destination, when it is one that the price list is read for. */
export function awsClassOf(place: DestinationPlace): AwsStorageClass | null {
  return place.type === "s3" && place.storageClass !== null && isAwsStorageClass(place.storageClass) ? place.storageClass : null
}

/**
 * The two prices of a destination.
 *
 * **The price of storage is the one of the step that the destination is in
 * now**: the price list gets cheaper as the amount grows, and `usageBytes` is
 * all that the Zuke server knows to be at the destination. What the same AWS
 * account holds outside Zuke is not counted.
 *
 * **Taking data out is the retrieval and the transfer out of AWS**, at the
 * first step of the transfer: how much will be taken out in a month is not
 * known here.
 *
 * Null when the destination takes its prices from the price list and has no
 * storage class that the list is read for. The form does not let that be
 * registered.
 */
export function unitPrices(
  destination: { place: DestinationPlace, prices: DestinationPrices },
  usageBytes: number,
  yenPerUsd: number,
  aws: AwsRegionPrices | undefined,
): UnitPrices | null {
  const { prices } = destination
  if (prices.source === "manual") {
    return { storageYenPerTibMonth: prices.storageYenPerTibMonth, restoreYenPerTib: prices.restoreYenPerTib, usd: null }
  }
  const storageClass = awsClassOf(destination.place)
  if (storageClass === null || aws === undefined) return null
  const ofClass = aws.classes[storageClass]
  const storagePerGibMonth = tierAt(ofClass.storage, usageBytes / GIB).usd
  const restorePerGib = ofClass.retrievalUsd + tierAt(aws.transferOut, 0).usd
  return {
    storageYenPerTibMonth: storagePerGibMonth * GIB_PER_TIB * yenPerUsd,
    restoreYenPerTib: restorePerGib * GIB_PER_TIB * yenPerUsd,
    usd: { storagePerGibMonth, restorePerGib },
  }
}

/** One step of a price: the amounts that it is for, and the price in both currencies. */
export interface PriceStep {
  fromBytes: number
  /** Null for the last step, which has no end. */
  toBytes: number | null
  usdPerGib: number
  yenPerTib: number
}

export interface RequestPrice {
  usdPer1000: number
  yenPer1000: number
}

/** Everything that was read from the price list for one storage class, as the screen of a destination lists it. */
export interface AwsPriceTable {
  storage: PriceStep[]
  retrieval: { usdPerGib: number, yenPerTib: number }
  transferOut: PriceStep[]
  /** PUT, COPY, POST and LIST. */
  write: RequestPrice
  /** GET and every other request. */
  read: RequestPrice
  /** The days that an object is charged for at least. 0 for a class that has no such rule. */
  minStorageDays: number
}

function steps(tiers: Tier[], yenPerUsd: number): PriceStep[] {
  return tiers.map((tier, index) => {
    const next = tiers[index + 1]
    return {
      fromBytes: tier.from * GIB,
      toBytes: next === undefined ? null : next.from * GIB,
      usdPerGib: tier.usd,
      yenPerTib: tier.usd * GIB_PER_TIB * yenPerUsd,
    }
  })
}

export function awsPriceTable(aws: AwsRegionPrices, storageClass: AwsStorageClass, yenPerUsd: number): AwsPriceTable {
  const ofClass = aws.classes[storageClass]
  const request = (usd: number): RequestPrice => ({ usdPer1000: usd * 1000, yenPer1000: usd * 1000 * yenPerUsd })
  return {
    storage: steps(ofClass.storage, yenPerUsd),
    retrieval: { usdPerGib: ofClass.retrievalUsd, yenPerTib: ofClass.retrievalUsd * GIB_PER_TIB * yenPerUsd },
    transferOut: steps(aws.transferOut, yenPerUsd),
    write: request(ofClass.writeUsd),
    read: request(ofClass.readUsd),
    minStorageDays: MIN_STORAGE_DAYS[storageClass],
  }
}
