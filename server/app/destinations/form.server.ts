/**
 * What the two screens with the form of a destination do with what it sent:
 * the screen that registers one, and the screen that changes one.
 */

import type { DestinationType } from "~/db/schema"
import type { Db } from "~/db/client.server"
import { type FetchJson, fetchNewRegion } from "~/prices/store.server"

import type { DestinationFormValues } from "./form"
import type { DestinationRecord } from "./destinations.server"
import { DESTINATION_FIELDS, type DestinationErrors, type DestinationInput, parseDestinationForm, TIB } from "./names"

/** The fields that the form sent, as text. A field that is a file, or is not there, is left out. */
export function formValues(form: FormData): DestinationFormValues {
  const values: DestinationFormValues = {}
  for (const field of DESTINATION_FIELDS) {
    const value = form.get(field)
    if (typeof value === "string") values[field] = value
  }
  return values
}

/** What the boxes of the form start with for a destination that exists. */
export function valuesOf(record: DestinationRecord): DestinationFormValues {
  const { place, prices } = record
  return {
    name: record.name,
    label: record.label,
    type: place.type,
    ...(place.type === "s3"
      ? { endpoint: place.endpoint, bucket: place.bucket, prefix: place.prefix ?? "", region: place.region ?? "", storageClass: place.storageClass ?? "" }
      : place.type === "remote"
        ? { host: place.host, path: place.path }
        : { path: place.path }),
    // Four places after the point: what was typed comes back as it was typed, and not as the nearest binary fraction.
    capacity: record.capacityBytes === null ? "" : String(Number((record.capacityBytes / TIB).toFixed(4))),
    priceSource: prices.source,
    ...(prices.source === "manual" ? { storagePrice: String(prices.storageYenPerTibMonth), restorePrice: String(prices.restoreYenPerTib) } : {}),
    description: record.description,
  }
}

export type CheckedForm =
  | { ok: true, input: DestinationInput }
  | { ok: false, errors: DestinationErrors }

/**
 * Checks the form, and for a destination that takes its prices from the AWS
 * price list, that AWS has a price list for its region.
 *
 * **The region is asked of AWS before the destination is stored.** A region
 * that was mistyped has the form of one, and would otherwise be found only by
 * the prices never arriving. When AWS cannot be reached at all, the
 * destination is stored and its prices are the defaults until a fetch
 * succeeds.
 *
 * `fetcher` is null where the Zuke server must not fetch: AWS is then not
 * asked, and the destination is stored.
 */
export async function checkDestinationForm(
  db: Db,
  values: DestinationFormValues,
  fixed: { name: string, type: DestinationType } | null,
  fetcher: FetchJson | null,
): Promise<CheckedForm> {
  const parsed = parseDestinationForm(values, fixed)
  if (!parsed.ok) return parsed
  const { place, prices } = parsed.input
  if (fetcher !== null && prices.source === "aws" && place.type === "s3" && place.region !== null) {
    if (await fetchNewRegion(db, place.region, fetcher) === "unknown-region") {
      return { ok: false, errors: { region: `AWS の price list に、region「${place.region}」がありません。` } }
    }
  }
  return parsed
}
