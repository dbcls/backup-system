import { sql } from "drizzle-orm"
import { bigint, check, doublePrecision, pgTable, text } from "drizzle-orm/pg-core"

import { createdAt, instant, primaryId } from "./common"

export const DESTINATION_TYPES = ["s3", "remote", "local"] as const

export type DestinationType = typeof DESTINATION_TYPES[number]

/** Where the unit prices of a destination come from: an administrator types them, or the AWS price list has them. */
export const PRICE_SOURCES = ["manual", "aws"] as const

export type PriceSource = typeof PRICE_SOURCES[number]

/**
 * One destination that an administrator registered.
 *
 * **The name never changes, and neither does the type.** The name is the
 * `destination.name` of the configuration files on the hosts, and a run is
 * tied to its destination by that name alone (`run.destination`, which has no
 * foreign key: a host may send a name that nobody registered).
 *
 * The columns of the place are the fields of `destination` in a configuration
 * file, and only the ones of the type have a value. The place of one service
 * is its id under `prefix` or `path`.
 *
 * **No key of a destination is stored.**
 *
 * The two prices are in yen for one TiB, and have a value only when an
 * administrator types them. A destination that takes its prices from the AWS
 * price list has none here: they are worked out from the price list and the
 * exchange rate whenever they are shown.
 *
 * **How much a destination holds is not stored.** It is the sum of the newest
 * runs that copied to it.
 */
export const destination = pgTable("destination", {
  name: text().primaryKey(),
  /** What the screens call the destination. */
  label: text().notNull(),
  type: text().$type<DestinationType>().notNull(),
  endpoint: text(),
  bucket: text(),
  prefix: text(),
  region: text(),
  storageClass: text(),
  host: text(),
  path: text(),
  /** Null is a destination with no limit. */
  capacityBytes: bigint({ mode: "number" }),
  priceSource: text().$type<PriceSource>().notNull(),
  /** Yen for keeping one TiB for a month. */
  storageYenPerTibMonth: doublePrecision(),
  /** Yen for taking one TiB out. */
  restoreYenPerTib: doublePrecision(),
  /** How to use the destination, such as whom to ask for a key. Plain text of several lines. */
  description: text().notNull().default(""),
  /** When an administrator stopped owners from choosing the destination for a policy. The runs that copy to it go on. */
  closedAt: instant(),
  createdAt: createdAt(),
  updatedAt: createdAt(),
}, (t) => [
  check("destination_type", sql`${t.type} in ('s3', 'remote', 'local')`),
  check("destination_price_source", sql`${t.priceSource} in ('manual', 'aws')`),
  check("destination_place", sql`
    (${t.type} = 's3' and ${t.endpoint} is not null and ${t.bucket} is not null and ${t.host} is null and ${t.path} is null)
    or (${t.type} = 'remote' and ${t.host} is not null and ${t.path} is not null
        and ${t.endpoint} is null and ${t.bucket} is null and ${t.prefix} is null and ${t.region} is null and ${t.storageClass} is null)
    or (${t.type} = 'local' and ${t.path} is not null and ${t.host} is null
        and ${t.endpoint} is null and ${t.bucket} is null and ${t.prefix} is null and ${t.region} is null and ${t.storageClass} is null)
  `),
  check("destination_prices", sql`
    (${t.priceSource} = 'manual' and ${t.storageYenPerTibMonth} is not null and ${t.restoreYenPerTib} is not null)
    or (${t.priceSource} = 'aws' and ${t.type} = 's3' and ${t.region} is not null and ${t.storageClass} is not null
        and ${t.storageYenPerTibMonth} is null and ${t.restoreYenPerTib} is null)
  `),
])

export const NOTIFICATION_TARGET_TYPES = ["slack"] as const

export type NotificationTargetType = typeof NOTIFICATION_TARGET_TYPES[number]

/**
 * One place that the Zuke server sends its notifications to.
 *
 * **The address is stored as it is**: the Zuke server sends to it. Whoever
 * knows the address of a Slack webhook can write to its channel, so only an
 * administrator reads this table through a screen.
 */
export const notificationTarget = pgTable("notification_target", {
  id: primaryId(),
  type: text().$type<NotificationTargetType>().notNull(),
  label: text().notNull(),
  url: text().notNull().unique(),
  createdAt: createdAt(),
}, (t) => [
  check("notification_target_type", sql`${t.type} in ('slack')`),
])
