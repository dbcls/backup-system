/**
 * What an administrator types into the form of a destination, and how it is
 * checked. The form and the server use the same limits, so this file has
 * nothing that only the server can load.
 *
 * **The values are written into the configuration files of the hosts**
 * (`docs/config.md`), so each one is held to what `zuke` accepts there, and to
 * characters that need no escaping in a path, a prefix or an argument.
 */

import type { DestinationType, PriceSource } from "~/db/schema"
import { AWS_STORAGE_CLASSES, isAwsRegion, isAwsStorageClass } from "~/prices/storage-classes"
import { cleanLabel, MAX_LABEL } from "~/services/names"

export const TIB = 1024 ** 4

export const MAX_DESTINATION_NAME = 64
export const MAX_DESCRIPTION = 4000
const MAX_PLACE = 255
const MAX_PATH = 1024

/**
 * The largest capacity, in TiB. A size is a JavaScript number, and whole
 * numbers of bytes are exact up to a little over 8,000 TiB.
 */
export const MAX_CAPACITY_TIB = 8000

/** The largest unit price, in yen for one TiB. */
const MAX_PRICE = 1_000_000_000

export type DestinationPlace =
  | { type: "s3", endpoint: string, bucket: string, prefix: string | null, region: string | null, storageClass: string | null }
  | { type: "remote", host: string, path: string }
  | { type: "local", path: string }

export type DestinationPrices =
  | { source: "manual", storageYenPerTibMonth: number, restoreYenPerTib: number }
  | { source: "aws" }

/** A destination as the form describes it. */
export interface DestinationInput {
  name: string
  label: string
  place: DestinationPlace
  /** Null is a destination with no limit. */
  capacityBytes: number | null
  prices: DestinationPrices
  description: string
}

/** The fields of the form, by the name that the form sends each one under. */
export const DESTINATION_FIELDS = [
  "name",
  "label",
  "type",
  "endpoint",
  "bucket",
  "prefix",
  "region",
  "storageClass",
  "host",
  "path",
  "capacity",
  "priceSource",
  "storagePrice",
  "restorePrice",
  "description",
] as const

export type DestinationField = typeof DESTINATION_FIELDS[number]

export type DestinationErrors = Partial<Record<DestinationField, string>>

export type ParsedDestination =
  | { ok: true, input: DestinationInput }
  | { ok: false, errors: DestinationErrors }

const NAME = /^[A-Za-z0-9._-]+$/

/**
 * The name of a destination, or why it cannot be one.
 *
 * It is the `destination.name` of a configuration file, so it has the
 * characters that `zuke` takes there. Three more kinds of name are refused
 * because the name is a part of an address of the Zuke server:
 * `/destinations/new` is the screen that registers one, an address that ends
 * in `.data` is a request for the data of a screen, and the data of the
 * address `/destinations/` is asked for as `/destinations/_.data`, which a
 * destination named `_` would be asked for as well.
 */
export function checkDestinationName(typed: string): { name: string } | { error: string } {
  const name = typed.trim()
  if (!isDestinationName(name)) {
    return { error: `名前は、英数字と「.」「_」「-」で、${MAX_DESTINATION_NAME} 文字までで入力してください。` }
  }
  if (name === "." || name === ".." || name === "_") return { error: "「.」と「..」と「_」は、名前に使えません。" }
  if (name.toLowerCase() === "new" || name.toLowerCase().endsWith(".data")) {
    return { error: "「new」と、「.data」で終わる名前は、使えません。" }
  }
  return { name }
}

/**
 * Whether a text has the characters and the length of a name. A text that
 * does not is the name of no destination, and is never sent to the database:
 * an address can have any byte in the place of the name.
 */
export function isDestinationName(text: string): boolean {
  return text.length <= MAX_DESTINATION_NAME && NAME.test(text)
}

/**
 * What an endpoint is typed as: a scheme, a host, a port or none, and one
 * slash or none. The host is a name of letters, digits, `.` and `-`, or an
 * IPv6 address in brackets. `new URL` alone takes far more as a host (`$`,
 * `;`, `(`), and drops a path such as `/a/..` without a word.
 */
const ENDPOINT = /^https?:\/\/(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|\[[0-9a-f:.]+\])(?::[0-9]{1,5})?\/?$/i

/** An origin (`https://host` or `https://host:port`) with nothing after it, as `zuke` takes an endpoint. */
function cleanEndpoint(typed: string): string | null {
  const text = typed.trim()
  if (text.length > MAX_PLACE || !ENDPOINT.test(text)) return null
  try {
    return new URL(text).origin
  } catch {
    return null
  }
}

/**
 * A prefix with no slash at either end. An empty text is no prefix. Null when
 * a part of it is empty, `.`, `..`, or has another character than a name has.
 */
function cleanPrefix(typed: string): string | null {
  const text = typed.trim().replace(/^\/+|\/+$/g, "")
  if (text === "") return ""
  if (text.length > MAX_PLACE) return null
  const parts = text.split("/")
  return parts.every((part) => NAME.test(part) && part !== "." && part !== "..") ? text : null
}

/**
 * An absolute path with no slash at its end, or null when it is the root, is
 * relative, or has a part that is empty, `.`, `..`, or has another character
 * than a name has. The id of a service is put under it, so it has to be one
 * directory and nothing that moves about, and it is written where a space or
 * a quote would need escaping.
 */
function cleanPath(typed: string): string | null {
  const text = typed.trim().replace(/\/+$/, "")
  if (text === "" || text.length > MAX_PATH || !text.startsWith("/")) return null
  const parts = text.slice(1).split("/")
  return parts.every((part) => NAME.test(part) && part !== "." && part !== "..") ? text : null
}

/**
 * A number as the form takes it: digits, and up to four of them after the
 * point. With more, what the form shows of a stored value would not be the
 * value, and a form that is sent back as it was shown would change it.
 */
const DECIMAL = /^[0-9]+(?:\.[0-9]{1,4})?$/

const PATH_REFUSED = "path は、「/」で始め、英数字と「.」「_」「-」を、「/」で区切って入力してください。「.」と「..」は使えません。"

function cleanNumber(typed: string, max: number): number | null {
  const text = typed.trim()
  if (!DECIMAL.test(text)) return null
  const value = Number(text)
  return Number.isFinite(value) && value <= max ? value : null
}

/** The text of several lines as it is stored: with `\n` between its lines and nothing after its last one. */
function cleanDescription(typed: string): string | null {
  const text = typed.replace(/\r\n?/g, "\n").trimEnd()
  if (text.length > MAX_DESCRIPTION) return null
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u0008\u000b-\u001f\u007f]/.test(text) ? null : text
}

/**
 * Checks what the form of a destination sent.
 *
 * `fixed` is the name and the type of a destination that exists: neither can
 * change, so whatever the form sent for them is not read.
 *
 * Only the fields of the type are read. A field of another type that the form
 * still sent is dropped, so the row never has a value that its type does not
 * use.
 */
export function parseDestinationForm(
  values: Partial<Record<DestinationField, string>>,
  fixed: { name: string, type: DestinationType } | null,
): ParsedDestination {
  const errors: DestinationErrors = {}
  const typed = (field: DestinationField): string => values[field] ?? ""

  let name = fixed?.name ?? ""
  if (fixed === null) {
    const checked = checkDestinationName(typed("name"))
    if ("error" in checked) errors.name = checked.error
    else name = checked.name
  }

  const label = cleanLabel(typed("label"))
  if (label === null) errors.label = `表示の名前は、1 文字から ${MAX_LABEL} 文字までで、改行を含めずに入力してください。`

  const type = fixed?.type ?? typed("type")
  let place: DestinationPlace | null = null
  if (type === "s3") {
    const endpoint = cleanEndpoint(typed("endpoint"))
    if (endpoint === null) errors.endpoint = "endpoint は、https://<host> か https://<host>:<port> の形で入力してください。"
    const bucket = typed("bucket").trim()
    const bucketOk = bucket.length <= MAX_PLACE && NAME.test(bucket) && bucket !== "." && bucket !== ".."
    if (!bucketOk) errors.bucket = "bucket は、英数字と「.」「_」「-」で入力してください。"
    const prefix = cleanPrefix(typed("prefix"))
    if (prefix === null) errors.prefix = "prefix は、英数字と「.」「_」「-」を、「/」で区切って入力してください。"
    const region = typed("region").trim()
    if (region !== "" && !/^[a-z0-9-]{1,64}$/.test(region)) errors.region = "region は、英小文字と数字と「-」で入力してください。"
    const storageClass = typed("storageClass").trim()
    if (storageClass !== "" && !/^[A-Z0-9_]{1,64}$/.test(storageClass)) errors.storageClass = "storage class は、英大文字と数字と「_」で入力してください。"
    if (endpoint !== null && bucketOk && prefix !== null) {
      place = { type, endpoint, bucket, prefix: prefix === "" ? null : prefix, region: region === "" ? null : region, storageClass: storageClass === "" ? null : storageClass }
    }
  } else if (type === "remote") {
    const host = typed("host").trim()
    const hostOk = host.length <= MAX_PLACE && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(host)
    if (!hostOk) errors.host = "host は、英数字で始め、英数字と「.」「_」「-」で入力してください。"
    const path = cleanPath(typed("path"))
    if (path === null) errors.path = PATH_REFUSED
    if (hostOk && path !== null) place = { type, host, path }
  } else if (type === "local") {
    const path = cleanPath(typed("path"))
    if (path === null) errors.path = PATH_REFUSED
    else place = { type, path }
  } else {
    errors.type = "種類を選んでください。"
  }

  let capacityBytes: number | null = null
  if (typed("capacity").trim() !== "") {
    const tib = cleanNumber(typed("capacity"), MAX_CAPACITY_TIB)
    // A capacity that is less than a byte would be stored as 0, which is no capacity.
    const bytes = tib === null ? 0 : Math.round(tib * TIB)
    if (bytes <= 0) errors.capacity = `容量は、0 より大きく、${MAX_CAPACITY_TIB.toLocaleString("ja-JP")} までの数を、小数は 4 桁までで入力してください。上限が無い保存先では、空にします。`
    else capacityBytes = bytes
  }

  let prices: DestinationPrices | null = null
  const source = typed("priceSource") as PriceSource | ""
  if (source === "aws") {
    if (type !== "s3") {
      errors.priceSource = "AWS の price list から取得できるのは、種類が s3 の保存先だけです。"
    } else {
      const region = typed("region").trim()
      const storageClass = typed("storageClass").trim()
      if (errors.region === undefined && !isAwsRegion(region)) errors.region = "AWS の price list から取得するときは、AWS の region (ap-northeast-1 など) を入力してください。"
      if (errors.storageClass === undefined && !isAwsStorageClass(storageClass)) {
        errors.storageClass = `AWS の price list から取得できる storage class は、${AWS_STORAGE_CLASSES.join("、")} です。他の storage class では、単価を入力してください。`
      }
      prices = { source }
    }
  } else if (source === "manual") {
    const storage = cleanNumber(typed("storagePrice"), MAX_PRICE)
    if (storage === null) errors.storagePrice = "保存の単価は、0 以上の数を、小数は 4 桁までで入力してください。費用がかからない保存先では、0 を入力します。"
    const restore = cleanNumber(typed("restorePrice"), MAX_PRICE)
    if (restore === null) errors.restorePrice = "戻すときの単価は、0 以上の数を、小数は 4 桁までで入力してください。費用がかからない保存先では、0 を入力します。"
    if (storage !== null && restore !== null) prices = { source, storageYenPerTibMonth: storage, restoreYenPerTib: restore }
  } else {
    errors.priceSource = "単価の決め方を選んでください。"
  }

  const description = cleanDescription(typed("description"))
  if (description === null) errors.description = `使い方の説明は、${MAX_DESCRIPTION.toLocaleString("ja-JP")} 文字までで入力してください。`

  if (Object.keys(errors).length > 0 || label === null || place === null || prices === null || description === null) {
    return { ok: false, errors }
  }
  return { ok: true, input: { name, label, place, capacityBytes, prices, description } }
}

/** Where the data of one service is at a destination, as a person reads it. `id` stands for the id of the service. */
export function placeOfService(place: DestinationPlace, id: string): string {
  if (place.type === "s3") return `s3://${place.bucket}/${place.prefix === null ? "" : `${place.prefix}/`}${id}/`
  if (place.type === "remote") return `${place.host}:${place.path}/${id}/`
  return `${place.path}/${id}/`
}

/** What each type is, in the words of `docs/`. */
export const TYPE_LABEL: Record<DestinationType, string> = {
  s3: "S3 互換のオブジェクトストレージ",
  remote: "ssh で届く別のホストのパス",
  local: "ホストに mount されたパス",
}

/** The columns of a destination whose change a record of the operations spells out, with the value before and after. */
export const RECORDED_COLUMNS = [
  "label",
  "endpoint",
  "bucket",
  "prefix",
  "region",
  "storageClass",
  "host",
  "path",
  "capacityBytes",
  "priceSource",
  "storageYenPerTibMonth",
  "restoreYenPerTib",
] as const

export type RecordedColumn = typeof RECORDED_COLUMNS[number]

export interface DestinationChange {
  before: string | number | null
  after: string | number | null
}

/** What the screens call each of the columns. */
export const COLUMN_LABEL: Record<RecordedColumn, string> = {
  label: "表示の名前",
  endpoint: "endpoint",
  bucket: "bucket",
  prefix: "prefix",
  region: "region",
  storageClass: "storage class",
  host: "host",
  path: "path",
  capacityBytes: "容量",
  priceSource: "単価の決め方",
  storageYenPerTibMonth: "保存の単価",
  restoreYenPerTib: "戻すときの単価",
}

/** What the screens call each way that the prices of a destination are decided. */
export const PRICE_SOURCE_LABEL: Record<PriceSource, string> = {
  manual: "管理者が入力",
  aws: "AWS の price list から取得",
}
