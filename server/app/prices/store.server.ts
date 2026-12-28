/**
 * The prices that the Zuke server fetches: the price list of AWS for each
 * region that a destination names, and the dollar-yen rate of the Bank of
 * Japan. Reading them for a screen, and fetching them.
 *
 * **A screen never waits for a fetch, and never fails for the lack of one.**
 * It reads what the last fetch stored. Before the first fetch it gets the
 * defaults that are in the source, and is told that they are defaults.
 *
 * **A fetch that fails changes nothing**: the values before stay, and the
 * failure goes to the log. A response that is not exactly what is expected is
 * a failure (`aws.ts`, `boj.ts`), so a changed API cannot become a wrong price.
 *
 * **One fetch among several processes.** Whoever moves `attemptedAt` of the
 * source forward makes the fetch, and the update goes through only when the
 * fetch before is old enough (`claim`).
 */

import { desc, eq, inArray, sql } from "drizzle-orm"

import type { Db, Executor } from "~/db/client.server"
import { awsPriceList, destination, exchangeRate, priceFetch } from "~/db/schema"
import { failureOf } from "~/failure.server"

import { type AwsRegionPrices, awsOfferUrls, DEFAULT_AWS_PRICES, isAwsRegion, parseAwsOffers, readStoredPrices } from "./aws"
import { bojRateUrl, DEFAULT_YEN_PER_USD, parseBojRate } from "./boj"

export interface RateInUse {
  yenPerUsd: number
  /** The day of the value, `YYYY-MM-DD`. Null for the default, which no fetch gave. */
  date: string | null
}

/** The rate that prices in US dollars are shown in yen with: the one of the newest day. */
export async function rateInUse(db: Executor): Promise<RateInUse> {
  const [newest] = await db.select().from(exchangeRate).orderBy(desc(exchangeRate.date)).limit(1)
  return newest === undefined ? { yenPerUsd: DEFAULT_YEN_PER_USD, date: null } : { yenPerUsd: newest.yenPerUsd, date: newest.date }
}

export interface AwsPricesInUse {
  prices: AwsRegionPrices
  /** When AWS published the price list. Null for the default, which no fetch gave. */
  publishedAt: Date | null
}

const DEFAULT_IN_USE: AwsPricesInUse = { prices: DEFAULT_AWS_PRICES, publishedAt: null }

/**
 * The prices of each of the regions. A region with no stored price list, or
 * with one that is not of the shape that this version reads, gets the default.
 */
export async function awsPricesInUse(db: Executor, regions: string[]): Promise<Map<string, AwsPricesInUse>> {
  const wanted = [...new Set(regions)]
  const rows = wanted.length === 0 ? [] : await db.select().from(awsPriceList).where(inArray(awsPriceList.region, wanted))
  const stored = new Map(rows.map((row) => [row.region, row]))
  return new Map(wanted.map((region) => {
    const row = stored.get(region)
    const prices = row === undefined ? null : readStoredPrices(row.prices)
    return [region, row === undefined || prices === null ? DEFAULT_IN_USE : { prices, publishedAt: row.publishedAt }]
  }))
}

/** How a response is got: the parsed JSON of an address. Throws `HttpError` for a status that is not 2xx. */
export type FetchJson = (url: string) => Promise<unknown>

export class HttpError extends Error {
  override name = "HttpError"

  constructor(readonly status: number) {
    super(`the response has the status ${status}`)
  }
}

/** How long a fetch of the daily timer waits for a response. */
const TIMEOUT_MS = 30_000

/** How long a fetch waits while an administrator waits for a form. */
const FORM_TIMEOUT_MS = 10_000

/** The price list of one region is a few megabytes. A response far larger is not one. */
const MAX_BYTES = 64 * 1024 * 1024

/**
 * The parsed JSON of a public address. The request ends after the timeout,
 * and a body larger than `MAX_BYTES` is given up: the fetch runs inside the
 * process that serves the screens, and must not hold it or fill its memory.
 */
function fetchJsonWithin(timeoutMs: number): FetchJson {
  return async (url) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "error", headers: { accept: "application/json" } })
    if (!response.ok) {
      await response.body?.cancel()
      throw new HttpError(response.status)
    }
    if (response.body === null) throw new Error("the response has no body")
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.byteLength
      if (size > MAX_BYTES) throw new Error("the response is too large")
      chunks.push(chunk)
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown
  }
}

export const fetchJson = fetchJsonWithin(TIMEOUT_MS)

export const fetchJsonForForm = fetchJsonWithin(FORM_TIMEOUT_MS)

/** The source of the exchange rate in `price_fetch`. */
export const RATE_SOURCE = "boj"

/** The source of the price list of a region in `price_fetch`. */
export function awsSource(region: string): string {
  return `aws:${region}`
}

/** How long after a fetch that succeeded the next one is made, and how long after one that did not. */
export const REFETCH_SECONDS = { afterSuccess: 24 * 60 * 60, afterFailure: 60 * 60 } as const

/**
 * Takes the turn to fetch from a source. True for the one caller that may
 * fetch now.
 *
 * A fetch that is going on looks like one that failed: `succeededAt` is older
 * than `attemptedAt`. So another process waits `afterFailure` before it tries,
 * which is far longer than a fetch takes.
 *
 * `force` takes the turn whatever the time: for a fetch that a person asked
 * for.
 */
export async function claim(db: Executor, source: string, force = false): Promise<boolean> {
  const answer = await db.execute(sql`
    insert into ${priceFetch} (source, attempted_at) values (${source}, now())
    on conflict (source) do update set attempted_at = now()
    where ${force}
      or case
        when ${priceFetch.succeededAt} is not null and ${priceFetch.succeededAt} >= ${priceFetch.attemptedAt}
          then ${priceFetch.succeededAt} < now() - make_interval(secs => ${REFETCH_SECONDS.afterSuccess})
        else ${priceFetch.attemptedAt} < now() - make_interval(secs => ${REFETCH_SECONDS.afterFailure})
      end
    returning source
  `)
  return answer.rows.length > 0
}

async function succeeded(db: Executor, source: string): Promise<void> {
  // Not before `attemptedAt`, whatever the clocks of the statements say, or the fetch would count as failed.
  await db.update(priceFetch).set({ succeededAt: sql`greatest(now(), ${priceFetch.attemptedAt})` }).where(eq(priceFetch.source, source))
}

export type FetchOutcome = "fetched" | "failed"

/** Fetches the exchange rate and stores it. A day that is stored already takes the value that came now. */
export async function refreshRate(db: Db, fetcher: FetchJson, now = new Date()): Promise<FetchOutcome> {
  try {
    const rate = parseBojRate(await fetcher(bojRateUrl(now)))
    await db.transaction(async (tx) => {
      await tx
        .insert(exchangeRate)
        .values({ date: rate.date, yenPerUsd: rate.yenPerUsd })
        .onConflictDoUpdate({ target: exchangeRate.date, set: { yenPerUsd: rate.yenPerUsd } })
      await succeeded(tx, RATE_SOURCE)
    })
    return "fetched"
  } catch (error) {
    console.error("could not fetch the dollar-yen rate of the Bank of Japan", failureOf(error))
    return "failed"
  }
}

/**
 * Fetches the price list of a region and stores its prices.
 *
 * `unknown-region` is the answer of AWS that it has no price list for the
 * region: a 403 or a 404 for the file. The form that registers a destination
 * tells the administrator, who most likely mistyped the region.
 */
export async function refreshAwsRegion(db: Db, region: string, fetcher: FetchJson): Promise<FetchOutcome | "unknown-region"> {
  try {
    const urls = awsOfferUrls(region)
    const [s3, transfer] = await Promise.all([fetcher(urls.s3), fetcher(urls.transfer)])
    const { prices, publishedAt } = parseAwsOffers(region, s3, transfer)
    await db.transaction(async (tx) => {
      await tx
        .insert(awsPriceList)
        .values({ region, prices, publishedAt })
        .onConflictDoUpdate({ target: awsPriceList.region, set: { prices, publishedAt } })
      await succeeded(tx, awsSource(region))
    })
    return "fetched"
  } catch (error) {
    console.error(`could not fetch the AWS price list of ${region}`, failureOf(error))
    return error instanceof HttpError && (error.status === 403 || error.status === 404) ? "unknown-region" : "failed"
  }
}

/** The regions whose price list is needed: the ones of the destinations that take their prices from it. */
export async function regionsInUse(db: Executor): Promise<string[]> {
  const rows = await db.selectDistinct({ region: destination.region }).from(destination).where(eq(destination.priceSource, "aws"))
  return rows.flatMap((row) => row.region !== null && isAwsRegion(row.region) ? [row.region] : []).sort()
}

/** Whether the price list that is stored for the region can be read. False also when none is stored. */
async function hasReadablePrices(db: Executor, region: string): Promise<boolean> {
  const [stored] = await db.select({ prices: awsPriceList.prices }).from(awsPriceList).where(eq(awsPriceList.region, region))
  return stored !== undefined && readStoredPrices(stored.prices) !== null
}

/**
 * Fetches from every source whose turn it is. With `force`, from every source
 * now. Returns what happened at each source that it fetched from.
 *
 * A region whose stored price list cannot be read is fetched whatever the
 * time of its last fetch: a version that reads another shape would otherwise
 * show the defaults until a day has passed.
 */
export async function refreshPrices(db: Db, fetcher: FetchJson, force = false): Promise<Record<string, FetchOutcome | "unknown-region">> {
  const outcomes: Record<string, FetchOutcome | "unknown-region"> = {}
  if (await claim(db, RATE_SOURCE, force)) outcomes[RATE_SOURCE] = await refreshRate(db, fetcher)
  for (const region of await regionsInUse(db)) {
    const now = force || !await hasReadablePrices(db, region)
    if (await claim(db, awsSource(region), now)) outcomes[awsSource(region)] = await refreshAwsRegion(db, region, fetcher)
  }
  return outcomes
}

/**
 * Fetches the price list of a region now, when none is stored for it: for a
 * destination that was just registered with a region that no other one has.
 * Its prices are then on the screen at once, and a region that AWS does not
 * have is found while the administrator is still at the form.
 */
export async function fetchNewRegion(db: Db, region: string, fetcher: FetchJson): Promise<FetchOutcome | "unknown-region" | "stored"> {
  if (await hasReadablePrices(db, region)) return "stored"
  await claim(db, awsSource(region), true)
  return refreshAwsRegion(db, region, fetcher)
}
