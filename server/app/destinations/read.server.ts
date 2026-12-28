/**
 * What the screens of the destinations read together: the destinations, how
 * much each one holds, and the prices that each one is shown with.
 */

import type { Executor } from "~/db/client.server"
import { type AwsPricesInUse, awsPricesInUse, rateInUse, type RateInUse } from "~/prices/store.server"

import type { DestinationRecord } from "./destinations.server"
import { type UnitPrices, unitPrices } from "./prices"
import type { PriceListView } from "./views"

/** The region whose price list the prices of a destination come from, or null when they were typed. */
export function priceRegionOf(one: Pick<DestinationRecord, "place" | "prices">): string | null {
  return one.prices.source === "aws" && one.place.type === "s3" ? one.place.region : null
}

export interface PricesRead {
  rate: RateInUse
  /** The price list of each region that one of the destinations takes its prices from. */
  aws: Map<string, AwsPricesInUse>
}

/** The rate and the price lists that the prices of the destinations are worked out from. */
export async function pricesFor(db: Executor, destinations: Pick<DestinationRecord, "place" | "prices">[]): Promise<PricesRead> {
  const regions = destinations.flatMap((one) => priceRegionOf(one) ?? [])
  const [rate, aws] = await Promise.all([rateInUse(db), awsPricesInUse(db, regions)])
  return { rate, aws }
}

/** The two unit prices of a destination that holds `usageBytes`. */
export function unitPricesOf(one: Pick<DestinationRecord, "place" | "prices">, usageBytes: number, read: PricesRead): UnitPrices | null {
  const region = priceRegionOf(one)
  return unitPrices(one, usageBytes, read.rate.yenPerUsd, region === null ? undefined : read.aws.get(region)?.prices)
}

/** The price lists that were used, as the note under the prices names them. */
export function priceListViews(read: PricesRead): PriceListView[] {
  return [...read.aws].map(([region, one]) => ({ region, publishedAt: one.publishedAt?.toISOString() ?? null })).sort((a, b) => a.region < b.region ? -1 : 1)
}
