/**
 * The values that both requests of `zuke` have: a text, a time, a count.
 *
 * Each is checked against what the database can store, so that a value it
 * cannot store is refused with 400 and is not found by a failed statement.
 * `zuke` sends a request again after a 5xx, and a request that can never be
 * stored would come back each time.
 */

import { z } from "zod"

/**
 * Whether Postgres stores a text as it is: no NUL character, which a text
 * column refuses, and no half of a surrogate pair, which is not UTF-8 and
 * which JSON can still bring as an escape.
 */
export function isStorableText(value: string): boolean {
  return !value.includes("\u0000") && value.isWellFormed()
}

const EARLIEST = Date.UTC(1970, 0, 1)
const LATEST = Date.UTC(9999, 0, 1)

/**
 * A time in RFC 3339, with `Z` or an offset. From 1970 to 9998: a host whose
 * clock was reset still reports, and a time that Postgres cannot store is
 * refused.
 */
export const instant = z.iso.datetime({ offset: true })
  .transform((value) => new Date(value))
  .refine((time) => time.getTime() >= EARLIEST && time.getTime() < LATEST, "must be a time from the year 1970 to the year 9998")

/** A count or a number of bytes. JSON has no integer type, so a fraction and a negative number are refused here. */
export const count = z.int().min(0)

/** A text of 1 to `max` UTF-16 code units that the database stores as it is. */
export const text = (max: number) =>
  z.string().min(1).max(max).refine(isStorableText, "must not have a NUL character or half of a surrogate pair")
