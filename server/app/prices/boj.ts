/**
 * The dollar-yen rate of the Bank of Japan: the series FXERD04 of the database
 * FM08, the spot rate of the Tokyo market at 17:00.
 *
 * This module does not fetch and reads no database.
 */

import { z } from "zod"

const SERIES = "FXERD04"
const JST_OFFSET_MS = 9 * 60 * 60 * 1000

/**
 * The request for the rate. It starts in the month before `now` in Japan time:
 * at the start of a month the API has no value of that month yet and answers
 * that it has no data.
 */
export function bojRateUrl(now: Date): string {
  const japan = new Date(now.getTime() + JST_OFFSET_MS)
  // Day 1, so that the step back never overflows a short month.
  const before = new Date(Date.UTC(japan.getUTCFullYear(), japan.getUTCMonth() - 1, 1))
  const month = `${before.getUTCFullYear()}${String(before.getUTCMonth() + 1).padStart(2, "0")}`
  return `https://www.stat-search.boj.or.jp/api/v1/getDataCode?format=json&db=FM08&code=${SERIES}&startDate=${month}`
}

export class RateError extends Error {
  override name = "RateError"
}

const response = z.object({
  STATUS: z.literal(200),
  RESULTSET: z.tuple([z.object({
    SERIES_CODE: z.literal(SERIES),
    VALUES: z.object({
      SURVEY_DATES: z.array(z.number().nullable()),
      // A value of another type is refused: to skip it would give an older rate as the newest one.
      VALUES: z.array(z.number().nullable()),
    }),
  })], z.unknown()),
})

/** `20261224` as `2026-12-24`, or null when it is no date. */
function isoDate(value: number): string | null {
  const parts = /^(\d{4})(\d{2})(\d{2})$/.exec(String(value))
  if (parts === null) return null
  const text = `${parts[1]}-${parts[2]}-${parts[3]}`
  const time = new Date(`${text}T00:00:00Z`)
  // `Date` moves a day such as 02-30 into the next month.
  return !Number.isNaN(time.getTime()) && time.toISOString().startsWith(text) ? text : null
}

/**
 * The newest value of the series, with its date. A value outside 10 to 1000 is
 * a broken response and must not become a price.
 */
export function parseBojRate(body: unknown): { date: string, yenPerUsd: number } {
  const parsed = response.safeParse(body)
  if (!parsed.success) throw new RateError(`unexpected response of the Bank of Japan: ${z.prettifyError(parsed.error)}`)
  const { SURVEY_DATES: dates, VALUES: values } = parsed.data.RESULTSET[0].VALUES
  if (dates.length !== values.length) throw new RateError(`${dates.length} dates for ${values.length} values`)

  const last = values.findLastIndex((value) => value !== null)
  const yenPerUsd = values[last]
  if (typeof yenPerUsd !== "number") throw new RateError("the response has no value")
  const day = dates[last]
  const date = typeof day === "number" ? isoDate(day) : null
  if (date === null) throw new RateError(`the newest value has no real date: ${String(day)}`)
  if (!(yenPerUsd >= 10 && yenPerUsd <= 1000)) throw new RateError(`the value ${yenPerUsd} is out of range`)
  return { date, yenPerUsd }
}

/** Used when no rate was ever fetched. */
export const DEFAULT_YEN_PER_USD = 160
