import { readFileSync } from "node:fs"

import { asc, eq, sql } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { awsPriceList, destination, exchangeRate, priceFetch } from "~/db/schema"

import { awsOfferUrls, DEFAULT_AWS_PRICES, parseAwsOffers } from "./aws"
import { DEFAULT_YEN_PER_USD } from "./boj"
import {
  awsPricesInUse,
  awsSource,
  claim,
  type FetchJson,
  fetchNewRegion,
  HttpError,
  rateInUse,
  RATE_SOURCE,
  REFETCH_SECONDS,
  refreshAwsRegion,
  refreshPrices,
  refreshRate,
  regionsInUse,
} from "./store.server"

/** Reading the prices that were fetched, taking the turn to fetch, and what a fetch stores. */
const db = getDb()

const TOKYO = "ap-northeast-1"

function load(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./testdata/${name}.json`, import.meta.url), "utf8")) as unknown
}

const OFFERS = { s3: load(`s3-${TOKYO}`), transfer: load(`transfer-${TOKYO}`) }
const TOKYO_PRICES = parseAwsOffers(TOKYO, OFFERS.s3, OFFERS.transfer)

function rateBody(dates: number[], values: (number | null)[]): unknown {
  return { STATUS: 200, RESULTSET: [{ SERIES_CODE: "FXERD04", VALUES: { SURVEY_DATES: dates, VALUES: values } }] }
}

/** A fetcher that answers each address with what `answers` has for a part of it, and remembers what it was asked. */
function fetcherOf(answers: Record<string, unknown>): FetchJson & { asked: string[] } {
  const asked: string[] = []
  const fetcher = (url: string): Promise<unknown> => {
    asked.push(url)
    const key = Object.keys(answers).find((part) => url.includes(part))
    if (key === undefined) return Promise.reject(new Error(`no answer for ${url}`))
    const answer = answers[key]
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)
  }
  return Object.assign(fetcher, { asked })
}

const EVERYTHING = { "stat-search.boj.or.jp": rateBody([20261223, 20261224], [161.73, 161.92]), "/AmazonS3/": OFFERS.s3, "/AWSDataTransfer/": OFFERS.transfer }

async function awsDestination(name: string, region: string): Promise<void> {
  await db.insert(destination).values({ name, label: name, type: "s3", endpoint: "https://s3.example.jp", bucket: "b", region, storageClass: "STANDARD", priceSource: "aws" })
}

/** Moves the times of the last fetch of a source into the past. */
async function aged(source: string, seconds: { attempted: number, succeeded: number | null }): Promise<void> {
  await db.update(priceFetch).set({
    attemptedAt: sql`now() - make_interval(secs => ${seconds.attempted})`,
    succeededAt: seconds.succeeded === null ? null : sql`now() - make_interval(secs => ${seconds.succeeded})`,
  }).where(eq(priceFetch.source, source))
}

beforeEach(async () => {
  await emptyDatabase()
  // A fetch that fails says so in the log, and the tests of failures would fill the output.
  vi.spyOn(console, "error").mockImplementation(() => undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("rateInUse", () => {
  it("is the default, with no day, before any rate was fetched", async () => {
    expect(await rateInUse(db)).toStrictEqual({ yenPerUsd: DEFAULT_YEN_PER_USD, date: null })
  })

  it("is the rate of the newest day, whatever the order in which the days were stored", async () => {
    await db.insert(exchangeRate).values([{ date: "2026-12-24", yenPerUsd: 161.92 }, { date: "2026-12-22", yenPerUsd: 161.53 }, { date: "2026-12-23", yenPerUsd: 161.73 }])

    expect(await rateInUse(db)).toStrictEqual({ yenPerUsd: 161.92, date: "2026-12-24" })
  })

  it("orders the days across a year", async () => {
    await db.insert(exchangeRate).values([{ date: "2027-01-04", yenPerUsd: 160 }, { date: "2026-12-30", yenPerUsd: 162 }])

    expect((await rateInUse(db)).date).toBe("2027-01-04")
  })
})

describe("awsPricesInUse", () => {
  it("gives the default, with no time, for a region that has no stored price list", async () => {
    expect(await awsPricesInUse(db, [TOKYO])).toStrictEqual(new Map([[TOKYO, { prices: DEFAULT_AWS_PRICES, publishedAt: null }]]))
  })

  it("gives what was stored for a region, and the default for the others", async () => {
    const prices = { ...TOKYO_PRICES.prices, transferOut: [{ from: 0, usd: 0.5 }] }
    await db.insert(awsPriceList).values({ region: "us-east-1", prices, publishedAt: new Date("2026-12-01T00:00:00Z") })

    const found = await awsPricesInUse(db, ["us-east-1", TOKYO, "us-east-1"])

    expect([...found.keys()]).toStrictEqual(["us-east-1", TOKYO])
    expect(found.get("us-east-1")).toStrictEqual({ prices, publishedAt: new Date("2026-12-01T00:00:00Z") })
    expect(found.get(TOKYO)?.publishedAt).toBeNull()
  })

  it.each([
    ["an empty object", {}],
    ["a text", "prices"],
    ["prices with a class missing", { classes: { STANDARD: TOKYO_PRICES.prices.classes.STANDARD }, transferOut: TOKYO_PRICES.prices.transferOut }],
    ["prices with no steps of transfer", { ...TOKYO_PRICES.prices, transferOut: [] }],
  ])("gives the default when what is stored is %s", async (_what, prices) => {
    await db.insert(awsPriceList).values({ region: TOKYO, prices, publishedAt: new Date("2026-12-01T00:00:00Z") })

    expect((await awsPricesInUse(db, [TOKYO])).get(TOKYO)).toStrictEqual({ prices: DEFAULT_AWS_PRICES, publishedAt: null })
  })

  it("asks the database for nothing when no region is wanted", async () => {
    expect(await awsPricesInUse(db, [])).toStrictEqual(new Map())
  })
})

describe("claim", () => {
  it("gives the first caller the turn, and nobody else while the fetch may be going on", async () => {
    expect(await claim(db, "boj")).toBe(true)
    expect(await claim(db, "boj")).toBe(false)
    expect(await claim(db, "aws:ap-northeast-1")).toBe(true)
  })

  it("gives the turn to one of the callers that ask at the same moment", async () => {
    const turns = await Promise.all(Array.from({ length: 8 }, () => claim(db, "boj")))

    expect(turns.filter(Boolean)).toHaveLength(1)
  })

  it.each([
    ["a fetch that failed, just before the wait is over", { attempted: REFETCH_SECONDS.afterFailure - 60, succeeded: null }, false],
    ["a fetch that failed, when the wait is over", { attempted: REFETCH_SECONDS.afterFailure + 60, succeeded: null }, true],
    ["a fetch that succeeded, just before a day is over", { attempted: REFETCH_SECONDS.afterSuccess - 55, succeeded: REFETCH_SECONDS.afterSuccess - 60 }, false],
    ["a fetch that succeeded, when a day is over", { attempted: REFETCH_SECONDS.afterSuccess + 65, succeeded: REFETCH_SECONDS.afterSuccess + 60 }, true],
    ["a fetch that failed after one that succeeded, just before the wait is over", { attempted: REFETCH_SECONDS.afterFailure - 60, succeeded: REFETCH_SECONDS.afterSuccess * 3 }, false],
    ["a fetch that failed after one that succeeded, when the wait is over", { attempted: REFETCH_SECONDS.afterFailure + 60, succeeded: REFETCH_SECONDS.afterSuccess * 3 }, true],
    // The success is a day old, and the newest fetch after it failed a moment ago.
    ["a fetch that failed a moment ago, a day after one that succeeded", { attempted: 60, succeeded: REFETCH_SECONDS.afterSuccess + 60 }, false],
  ])("after %s, answers %s", async (_what, ages, turn) => {
    await claim(db, "boj")
    await aged("boj", ages)

    expect(await claim(db, "boj")).toBe(turn)
  })

  it("moves the time of the attempt only when it gives the turn", async () => {
    await claim(db, "boj")
    await aged("boj", { attempted: 120, succeeded: null })
    const [before] = await db.select().from(priceFetch)

    expect(await claim(db, "boj")).toBe(false)

    expect(await db.select().from(priceFetch)).toStrictEqual([before])
  })

  it("gives the turn at once to a caller that forces it", async () => {
    await claim(db, "boj")

    expect(await claim(db, "boj", true)).toBe(true)
  })
})

describe("refreshRate", () => {
  it("stores the newest value of the response under its day", async () => {
    await claim(db, RATE_SOURCE)
    const fetcher = fetcherOf({ "stat-search.boj.or.jp": rateBody([20261222, 20261223, 20261224, 20261225], [161.53, 161.73, 161.92, null]) })

    expect(await refreshRate(db, fetcher, new Date("2026-12-28T06:00:00Z"))).toBe("fetched")

    expect(await db.select().from(exchangeRate)).toStrictEqual([{ date: "2026-12-24", yenPerUsd: 161.92 }])
    expect(fetcher.asked).toStrictEqual(["https://www.stat-search.boj.or.jp/api/v1/getDataCode?format=json&db=FM08&code=FXERD04&startDate=202611"])
  })

  it("marks the fetch as one that succeeded", async () => {
    await claim(db, RATE_SOURCE)

    await refreshRate(db, fetcherOf(EVERYTHING))

    const [row] = await db.select().from(priceFetch)
    expect(row?.succeededAt?.getTime()).toBeGreaterThanOrEqual(row?.attemptedAt.getTime() ?? Infinity)
    expect(await claim(db, RATE_SOURCE)).toBe(false)
  })

  it("replaces the value of a day that is stored already, and keeps the other days", async () => {
    await db.insert(exchangeRate).values([{ date: "2026-12-24", yenPerUsd: 1 }, { date: "2026-12-23", yenPerUsd: 161.73 }])

    await refreshRate(db, fetcherOf(EVERYTHING))

    expect(await db.select().from(exchangeRate).orderBy(asc(exchangeRate.date))).toStrictEqual([
      { date: "2026-12-23", yenPerUsd: 161.73 },
      { date: "2026-12-24", yenPerUsd: 161.92 },
    ])
  })

  it.each([
    ["the request fails", new Error("connect ETIMEDOUT")],
    ["the response is an error of HTTP", new HttpError(500)],
    ["the response has no value", rateBody([20261226, 20261227], [null, null])],
    ["the response has a value that cannot be a rate", rateBody([20261224], [16192])],
    ["the response is of another shape", { STATUS: 400 }],
  ])("keeps the rate before and says that it failed when %s", async (_what, answer) => {
    await claim(db, RATE_SOURCE)
    await db.insert(exchangeRate).values({ date: "2026-12-23", yenPerUsd: 161.73 })

    expect(await refreshRate(db, fetcherOf({ "stat-search.boj.or.jp": answer }))).toBe("failed")

    expect(await rateInUse(db)).toStrictEqual({ yenPerUsd: 161.73, date: "2026-12-23" })
    expect((await db.select().from(priceFetch))[0]?.succeededAt).toBeNull()
    expect(console.error).toHaveBeenCalledOnce()
  })
})

describe("refreshAwsRegion", () => {
  it("stores the prices that the two files of the region have", async () => {
    await claim(db, awsSource(TOKYO))
    const fetcher = fetcherOf(EVERYTHING)

    expect(await refreshAwsRegion(db, TOKYO, fetcher)).toBe("fetched")

    expect([...fetcher.asked].sort()).toStrictEqual(Object.values(awsOfferUrls(TOKYO)).sort())
    expect(await awsPricesInUse(db, [TOKYO])).toStrictEqual(new Map([[TOKYO, TOKYO_PRICES]]))
    expect((await db.select().from(priceFetch))[0]?.succeededAt).not.toBeNull()
  })

  it("replaces the prices that were stored for the region", async () => {
    await db.insert(awsPriceList).values({ region: TOKYO, prices: { old: true }, publishedAt: new Date("2020-01-01T00:00:00Z") })

    await refreshAwsRegion(db, TOKYO, fetcherOf(EVERYTHING))

    expect((await awsPricesInUse(db, [TOKYO])).get(TOKYO)).toStrictEqual(TOKYO_PRICES)
  })

  it.each([403, 404])("says that AWS has no price list for the region when a file answers %d", async (status) => {
    const fetcher = fetcherOf({ "/AmazonS3/": new HttpError(status), "/AWSDataTransfer/": OFFERS.transfer })

    expect(await refreshAwsRegion(db, "ap-northeast-9", fetcher)).toBe("unknown-region")

    expect(await db.select().from(awsPriceList)).toStrictEqual([])
  })

  it.each([
    ["a file answers with an error of the server", { "/AmazonS3/": new HttpError(503), "/AWSDataTransfer/": OFFERS.transfer }],
    ["the request fails", { "/AmazonS3/": OFFERS.s3, "/AWSDataTransfer/": new Error("getaddrinfo ENOTFOUND") }],
    ["a file is not a price list", { "/AmazonS3/": { products: {} }, "/AWSDataTransfer/": OFFERS.transfer }],
    ["the two files are in each other's place", { "/AmazonS3/": OFFERS.transfer, "/AWSDataTransfer/": OFFERS.s3 }],
  ])("keeps the prices before and says that it failed when %s", async (_what, answers) => {
    await claim(db, awsSource(TOKYO))
    const before = { region: TOKYO, prices: TOKYO_PRICES.prices, publishedAt: new Date("2026-11-01T00:00:00Z") }
    await db.insert(awsPriceList).values(before)

    expect(await refreshAwsRegion(db, TOKYO, fetcherOf(answers))).toBe("failed")

    expect(await db.select().from(awsPriceList)).toStrictEqual([before])
    expect((await db.select().from(priceFetch))[0]?.succeededAt).toBeNull()
  })

  it("fails for the files of another region, and stores nothing", async () => {
    expect(await refreshAwsRegion(db, "us-east-1", fetcherOf(EVERYTHING))).toBe("failed")

    expect(await db.select().from(awsPriceList)).toStrictEqual([])
  })

  it("does not ask for a text that is no region", async () => {
    const fetcher = fetcherOf(EVERYTHING)

    expect(await refreshAwsRegion(db, "../../etc", fetcher)).toBe("failed")

    expect(fetcher.asked).toStrictEqual([])
  })
})

describe("regionsInUse", () => {
  it("gives each region of the destinations that take their prices from the price list, once", async () => {
    await awsDestination("a", TOKYO)
    await awsDestination("b", "us-east-1")
    await awsDestination("c", TOKYO)
    await db.insert(destination).values({ name: "typed", label: "typed", type: "s3", endpoint: "https://s3.example.jp", bucket: "b", region: "eu-west-1", priceSource: "manual", storageYenPerTibMonth: 0, restoreYenPerTib: 0 })

    expect(await regionsInUse(db)).toStrictEqual([TOKYO, "us-east-1"])
  })
})

describe("refreshPrices", () => {
  it("fetches the rate, and the price list of each region that a destination uses", async () => {
    await awsDestination("a", TOKYO)
    const fetcher = fetcherOf(EVERYTHING)

    expect(await refreshPrices(db, fetcher)).toStrictEqual({ "boj": "fetched", "aws:ap-northeast-1": "fetched" })

    expect(fetcher.asked).toHaveLength(3)
    expect((await rateInUse(db)).date).toBe("2026-12-24")
    expect((await awsPricesInUse(db, [TOKYO])).get(TOKYO)?.publishedAt).toStrictEqual(TOKYO_PRICES.publishedAt)
  })

  it("fetches only the rate when no destination takes its prices from the price list", async () => {
    const fetcher = fetcherOf(EVERYTHING)

    expect(await refreshPrices(db, fetcher)).toStrictEqual({ boj: "fetched" })
    expect(fetcher.asked).toHaveLength(1)
  })

  it("fetches nothing again until a day is over, and everything again when forced", async () => {
    await awsDestination("a", TOKYO)
    await refreshPrices(db, fetcherOf(EVERYTHING))
    const again = fetcherOf(EVERYTHING)

    expect(await refreshPrices(db, again)).toStrictEqual({})
    expect(again.asked).toStrictEqual([])

    expect(await refreshPrices(db, again, true)).toStrictEqual({ "boj": "fetched", "aws:ap-northeast-1": "fetched" })
    expect(again.asked).toHaveLength(3)
  })

  it("fetches a region again before a day is over when what is stored for it cannot be read", async () => {
    await awsDestination("a", TOKYO)
    await refreshPrices(db, fetcherOf(EVERYTHING))
    await db.update(awsPriceList).set({ prices: { shape: "of another version" } }).where(eq(awsPriceList.region, TOKYO))

    expect(await refreshPrices(db, fetcherOf(EVERYTHING))).toStrictEqual({ "aws:ap-northeast-1": "fetched" })

    expect((await awsPricesInUse(db, [TOKYO])).get(TOKYO)).toStrictEqual(TOKYO_PRICES)
  })

  it("goes on to the other sources when one fails, and tries the failed one again after the wait", async () => {
    await awsDestination("a", TOKYO)
    const broken = fetcherOf({ ...EVERYTHING, "stat-search.boj.or.jp": new Error("connect ETIMEDOUT") })

    expect(await refreshPrices(db, broken)).toStrictEqual({ "boj": "failed", "aws:ap-northeast-1": "fetched" })
    expect(await refreshPrices(db, fetcherOf(EVERYTHING))).toStrictEqual({})

    await aged(RATE_SOURCE, { attempted: REFETCH_SECONDS.afterFailure + 60, succeeded: null })
    expect(await refreshPrices(db, fetcherOf(EVERYTHING))).toStrictEqual({ boj: "fetched" })
  })
})

describe("fetchNewRegion", () => {
  it("fetches the price list of a region that has none stored, whatever the time of the fetch before", async () => {
    await claim(db, awsSource(TOKYO))

    expect(await fetchNewRegion(db, TOKYO, fetcherOf(EVERYTHING))).toBe("fetched")

    expect((await awsPricesInUse(db, [TOKYO])).get(TOKYO)).toStrictEqual(TOKYO_PRICES)
  })

  it("asks for nothing when a price list is stored for the region", async () => {
    await refreshAwsRegion(db, TOKYO, fetcherOf(EVERYTHING))
    const fetcher = fetcherOf(EVERYTHING)

    expect(await fetchNewRegion(db, TOKYO, fetcher)).toBe("stored")

    expect(fetcher.asked).toStrictEqual([])
  })

  it("fetches when what is stored for the region cannot be read", async () => {
    await db.insert(awsPriceList).values({ region: TOKYO, prices: { shape: "of another version" }, publishedAt: new Date("2020-01-01T00:00:00Z") })

    expect(await fetchNewRegion(db, TOKYO, fetcherOf(EVERYTHING))).toBe("fetched")

    expect((await awsPricesInUse(db, [TOKYO])).get(TOKYO)).toStrictEqual(TOKYO_PRICES)
  })

  it("says that AWS has no price list for the region", async () => {
    expect(await fetchNewRegion(db, "ap-northeast-9", fetcherOf({ amazonaws: new HttpError(404) }))).toBe("unknown-region")
  })
})
