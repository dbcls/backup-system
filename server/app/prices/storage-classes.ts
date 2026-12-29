/**
 * The storage classes of AWS S3 that the Zuke server has prices for, and the
 * shape of the prices of one region.
 *
 * The form of a destination imports this module, so it has nothing but values
 * and checks: reading the price list is in `aws.ts`, which the browser never
 * loads.
 */

export const AWS_STORAGE_CLASSES = ["STANDARD", "STANDARD_IA", "ONEZONE_IA", "GLACIER_IR"] as const

export type AwsStorageClass = typeof AWS_STORAGE_CLASSES[number]

export function isAwsStorageClass(text: string): text is AwsStorageClass {
  return (AWS_STORAGE_CLASSES as readonly string[]).includes(text)
}

/**
 * One step of a price that gets lower as the amount grows. `from` is in GiB
 * (AWS "GB" is 2^30 bytes), inclusive. The step ends where the next one starts.
 * `usd` is USD per GiB (per month for storage).
 */
export interface Tier {
  from: number
  usd: number
}

export interface AwsClassPrices {
  /** USD per GiB-month, sorted by `from`, the first `from` is 0. */
  storage: Tier[]
  /** USD per GiB retrieved. 0 for STANDARD. */
  retrievalUsd: number
  /** USD per one PUT, COPY, POST or LIST request. */
  writeUsd: number
  /** USD per one GET (and other) request. */
  readUsd: number
}

export interface AwsRegionPrices {
  classes: Record<AwsStorageClass, AwsClassPrices>
  /** USD per GiB sent out of AWS to the internet, sorted by `from`, the first `from` is 0. */
  transferOut: Tier[]
}

/** The days an object is charged for at least. The price list has no field for it. */
export const MIN_STORAGE_DAYS: Record<AwsStorageClass, number> = {
  STANDARD: 0,
  STANDARD_IA: 30,
  ONEZONE_IA: 30,
  GLACIER_IR: 90,
}

/**
 * The size that an object is charged for at least, in bytes: a smaller object
 * is charged as one of this size. 0 for a class that has no such rule. The
 * price list has no field for it.
 */
export const MIN_OBJECT_BYTES: Record<AwsStorageClass, number> = {
  STANDARD: 0,
  STANDARD_IA: 128 * 1024,
  ONEZONE_IA: 128 * 1024,
  GLACIER_IR: 128 * 1024,
}

const REGION = /^(?:[a-z]{2}(?:-gov|-iso[a-z]?)?|eusc-de)-(?:north|south|east|west|central|northeast|northwest|southeast|southwest)-\d{1,2}$/

/** True for a text of the form of an AWS region code, such as `ap-northeast-1`, `us-east-1`, `us-gov-west-1`. */
export function isAwsRegion(text: string): boolean {
  return REGION.test(text)
}
