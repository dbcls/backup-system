import { date, doublePrecision, jsonb, pgTable, text } from "drizzle-orm/pg-core"

import { instant } from "./common"

/**
 * The unit prices that were read from the AWS price list of one region, as
 * one JSON value (`prices/aws.ts` has its shape). A fetch replaces the row.
 */
export const awsPriceList = pgTable("aws_price_list", {
  region: text().primaryKey(),
  prices: jsonb().$type<unknown>().notNull(),
  /** When AWS published the price list that the prices are from. */
  publishedAt: instant().notNull(),
})

/**
 * The yen for one US dollar on one day, from the Bank of Japan. The newest
 * day is the one that is used.
 */
export const exchangeRate = pgTable("exchange_rate", {
  date: date({ mode: "string" }).primaryKey(),
  yenPerUsd: doublePrecision().notNull(),
})

/**
 * The last fetch from one source: the exchange rate, or the price list of
 * one region.
 *
 * **Whoever writes `attemptedAt` is the one that fetches.** The update goes
 * through only when the fetch before is old enough, so several processes of
 * the Zuke server make one fetch between them.
 */
export const priceFetch = pgTable("price_fetch", {
  source: text().primaryKey(),
  attemptedAt: instant().notNull(),
  /** Null until a fetch succeeded. Older than `attemptedAt` when the last fetch failed or is going on. */
  succeededAt: instant(),
})
